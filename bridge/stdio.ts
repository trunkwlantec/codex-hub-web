import { clientVersion } from "../shared/client-packages.ts";
import type { SharedServer } from "./shared-server.ts";
import type { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import type { InputRequest, TurnIssue } from "../src/api.ts";
import type { ApprovalDecision, CodexApproval } from "../shared/codex-approval.ts";
import { approvalDetails, approvalItemPreview } from "./approval.ts";
import { turnErrorKind } from "./turn-error.ts";
type Row = Record<string, any>;
type Child = EventEmitter & { stdin: Writable; stdout: Readable; kill(): void };
const problem = (message: string, statusCode: number) =>
  Object.assign(new Error(message), { statusCode });
export class AppServer {
  private env?: NodeJS.ProcessEnv;
  private historyOnly: boolean;
  private interactiveApprovals: boolean;
  private shared?: SharedServer;
  private joining = new Map<string, Promise<void>>();
  // App Server replays pending requests to late subscribers. Join only a
  // thread the shared process reports active, never load idle history here.
  async joinActive(thread: Row) {
    if (!this.shared || thread?.status?.type !== "active" || !thread.id) return;
    const threadId = thread.id;
    if (this.questions(threadId).length || this.approvalsFor(threadId).length) return;
    let job = this.joining.get(threadId);
    if (!job) {
      job = this.call("thread/resume", { threadId, excludeTurns: true })
        .then(() => {}, () => { if (this.joining.get(threadId) === job) this.joining.delete(threadId); });
      this.joining.set(threadId, job);
    }
    await job;
  }
  constructor(env?: NodeJS.ProcessEnv, historyOnly = false, interactiveApprovals = false, shared?: SharedServer) {
    this.shared = shared;
    this.env = env;
    this.historyOnly = historyOnly;
    this.interactiveApprovals = interactiveApprovals;
  }
  onChange?: () => void;
  modes = { plan: false, goals: false };
  private inputs = new Map<string, { rpcId: number | string; input: InputRequest }>();
  private approvals = new Map<number | string, { threadId: string; turnId: string; itemId: string; view: CodexApproval }>();
  private previews = new Map<string, { threadId: string; turnId: string; data: NonNullable<ReturnType<typeof approvalItemPreview>> }>();
  private turnIssues = new Map<string, { turnId: string; issue: TurnIssue }>();
  turnIssue(threadId: string, turnId: string) {
    const entry = this.turnIssues.get(threadId);
    return entry?.turnId === turnId ? entry.issue : undefined;
  }
  private updateTurnIssue(method: string, params: Row) {
    const { threadId } = params;
    const turnId = params.turnId ?? params.turn?.id;
    if (typeof threadId !== "string" || typeof turnId !== "string") return false;
    const entry = this.turnIssues.get(threadId);
    let issue: TurnIssue;
    if (method === "error" && typeof params.willRetry === "boolean") {
      issue = { kind: turnErrorKind(params.error), retrying: params.willRetry };
    } else if (method === "turn/completed" && params.turn?.status === "failed") {
      const prior = entry?.turnId === turnId ? entry.issue.kind : "other";
      issue = { kind: params.turn.error ? turnErrorKind(params.turn.error) : prior, retrying: false };
    } else {
      if (entry?.turnId !== turnId) return false;
      const progress = ["item/agentMessage/delta", "item/plan/delta", "item/reasoning/summaryTextDelta"].includes(method) ||
        (["item/started", "item/completed"].includes(method) && params.item?.type && params.item.type !== "userMessage");
      return method === "turn/completed" || (entry.issue.retrying && progress) ? this.turnIssues.delete(threadId) : false;
    }
    this.turnIssues.delete(threadId);
    this.turnIssues.set(threadId, { turnId, issue });
    if (this.turnIssues.size > 128) this.turnIssues.delete(this.turnIssues.keys().next().value!);
    return true;
  }
  questions(threadId: string) {
    return [...this.inputs.values()].map(v => v.input).filter(q => q.threadId === threadId);
  }
  approvalsFor(threadId: string) {
    return [...this.approvals.values()].filter(entry => entry.threadId === threadId).map(entry => entry.view);
  }
  async decideApproval(threadId: string, token: string, decision: ApprovalDecision) {
    const match = [...this.approvals].find(([, entry]) => entry.threadId === threadId && entry.view.token === token);
    const child = this.child;
    if (!child || this.closed || !match || match[1].view.submitted) throw problem("该审批已提交或失效，请刷新会话", 409);
    const [rpcId, entry] = match;
    if ((decision !== "accept" || !entry.view.canAllow) && (decision !== "decline" || !entry.view.canDeny) &&
        (decision !== "cancel" || !entry.view.canCancel))
      throw problem("该审批不支持此选项", 400);
    entry.view.submitted = true;
    this.onChange?.();
    await new Promise<void>((resolve, reject) => child.stdin.write(
      JSON.stringify({ id: rpcId, result: { decision } }) + "\n", error => error ? reject(error) : resolve()));
  }
  private approvalEvent(method: string, params: Row) {
    if (!this.interactiveApprovals) return;
    const { threadId, item } = params;
    const turnId = params.turnId ?? params.turn?.id;
    const itemKey = JSON.stringify([threadId, turnId, item?.id]);
    if (method === "item/started") {
      const preview = approvalItemPreview(item);
      if (!preview || typeof threadId !== "string" || typeof turnId !== "string") return;
      this.previews.set(itemKey, { threadId, turnId, data: preview });
      if (this.previews.size > 128) this.previews.delete(this.previews.keys().next().value!);
      return;
    }
    if (method === "item/completed") this.previews.delete(itemKey);
    if (method === "turn/completed") for (const [key, preview] of this.previews)
      if (preview.threadId === threadId && preview.turnId === turnId) this.previews.delete(key);
    if (!["item/completed", "turn/completed", "serverRequest/resolved"].includes(method)) return;
    for (const [rpcId, entry] of this.approvals) {
      if (entry.threadId !== threadId) continue;
      if (method === "serverRequest/resolved" ? rpcId === params.requestId :
        entry.turnId === turnId && (method === "turn/completed" || entry.itemId === item?.id)) this.approvals.delete(rpcId);
    }
  }
  private queueApproval(rpcId: number | string, method: string, params: Row) {
    if (!this.interactiveApprovals || this.historyOnly) return false;
    const { threadId, turnId, itemId } = params;
    if ([threadId, turnId, itemId].some(id => typeof id !== "string" || !id || id.length > 128)) return false;
    const details = approvalDetails(method, params, this.previews.get(JSON.stringify([threadId, turnId, itemId]))?.data);
    if (!details) return false;
    const previous = this.approvals.get(rpcId);
    if (previous?.view.submitted || (previous && this.shared)) return true;
    if (!previous && this.approvals.size >= 64) return false;
    this.approvals.set(rpcId, { threadId, turnId, itemId, view: { ...details, token: randomUUID(), submitted: false } });
    this.onChange?.();
    return true;
  }
  async answer(threadId: string, token: string, values: Record<string, string>) {
    const entry = this.inputs.get(token);
    const child = this.child;
    if (!child || !entry || entry.input.threadId !== threadId) throw problem("提问已经结束，请刷新会话", 409);
    const answers = Object.create(null);
    for (const q of entry.input.questions) {
      const value = values && Object.hasOwn(values, q.id) && values[q.id];
      if (typeof value !== "string" || !value.trim() || value.length > 8000 ||
          (q.options?.length && !q.isOther && !q.options.some(o => o.label === value)))
        throw problem("请完成所有问题并检查选项", 400);
      answers[q.id] = { answers: [value] };
    }
    this.inputs.delete(token);
    await new Promise<void>((resolve, reject) => child.stdin.write(
      JSON.stringify({ id: entry.rpcId, result: { answers } }) + "\n", e => e ? reject(e) : resolve()));
    this.onChange?.();
  }
  ready = false;
  private closed = false;
  async call(method: string, params: Row) {
    if (this.closed) throw problem("Codex 接入端已停止", 503);
    if (this.historyOnly && !["thread/list", "thread/turns/list", "thread/fork", "thread/goal/get", "thread/readState/update"].includes(method))
      throw problem("历史接口不支持此操作", 501);
    if (!this.ready)
      await (this.connecting ??= this.open().finally(() => {
        this.connecting = undefined;
      }));
    return this.request(method, params);
  }
  private child?: Child;
  private connecting?: Promise<void>;
  private next = 0;
  private pending = new Map<
    number,
    { finish: (error: Error | null, value?: Row) => void }
  >();
  close() {
    this.closed = true;
    const child = this.child;
    if (!child) return;
    child.stdin.end();
    child.stdout.destroy();
    const timer = setTimeout(() => child.kill(), 2000);
    timer.unref();
    child.once("exit", () => clearTimeout(timer));
  }
  private request(method: string, params: Row): Promise<Row> {
    const id = ++this.next;
    const child = this.child;
    if (!child) return Promise.reject(problem("Codex CLI 未连接", 503));
    return new Promise((resolve, reject) => {
      const finish = (error: Error | null, value?: Row) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(value || {});
      };
      const timer = setTimeout(
        () => finish(problem("Codex CLI 响应超时", 503)),
        30000,
      );
      this.pending.set(id, { finish });
      child.stdin.write(
        JSON.stringify({ id, method, params }) + "\n",
        (error) => {
          if (error) finish(error);
        },
      );
    });
  }
  private async open() {
    const child: Child = this.shared ? await this.shared.open() : spawn(
      process.env.CODEX_BIN ||
        (process.platform === "win32" ? "codex.exe" : "codex"),
      ["app-server", "--listen", "stdio://"],
      {
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
        env: this.env,
      },
    );
    if (this.closed) { child.kill(); throw problem("Codex 接入端已停止", 503); }
    this.child = child;
    const failed = () => {
      if (this.child !== child) return;
      this.child = undefined;
      this.ready = false;
      this.joining.clear();
      this.inputs.clear();
      const hadApprovals = this.approvals.size > 0;
      this.approvals.clear();
      this.previews.clear();
      this.turnIssues.clear();
      this.modes = { plan: false, goals: false };
      for (const call of this.pending.values())
        call.finish(problem("Codex CLI 已退出，请检查本机安装", 503));
      if (hadApprovals) this.onChange?.();
    };
    child.once("error", failed);
    child.once("exit", failed);
    child.stdin.on("error", failed);
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
      if (this.child !== child) return;
      let msg: Row;
      try {
        msg = JSON.parse(line);
      } catch {
        child.kill();
        return;
      }
      if (msg.id === undefined) {
        if (this.shared && msg.params?.threadId) {
          if (msg.method === "turn/started") this.joining.set(msg.params.threadId, Promise.resolve());
          if (msg.method === "turn/completed" || msg.method === "thread/closed" ||
              (msg.method === "thread/status/changed" && msg.params.status?.type !== "active"))
            this.joining.delete(msg.params.threadId);
        }
        const issueChanged = this.updateTurnIssue(msg.method, msg.params ?? {});
        this.approvalEvent(msg.method, msg.params ?? {});
        if (msg.method === "serverRequest/resolved" || msg.method === "turn/completed") {
          for (const [key, entry] of this.inputs)
            if (entry.input.threadId === msg.params?.threadId &&
                (msg.method === "serverRequest/resolved" ? entry.rpcId === msg.params.requestId :
                  entry.input.turnId === msg.params.turn?.id)) this.inputs.delete(key);
        }
        if (
          issueChanged || [
            "turn/started",
            "turn/completed",
            "thread/status/changed",
            "item/completed",
            "item/agentMessage/delta",
            "serverRequest/resolved",
            "thread/goal/updated",
            "thread/goal/cleared",
          ].includes(msg.method)
        )
          this.onChange?.();
        return;
      }
      if (msg.method) {
        if (this.queueApproval(msg.id, msg.method, msg.params ?? {})) return;
        if (msg.method === "item/tool/requestUserInput" && Array.isArray(msg.params?.questions) && msg.params.questions.length) {
          if ([...this.inputs.values()].some(x => x.rpcId === msg.id)) return;
          const token = randomUUID();
          const { threadId, turnId, questions } = msg.params;
          this.inputs.set(token, { rpcId: msg.id, input: { token, threadId, turnId, questions } });
          this.onChange?.();
          return;
        }
        // An unsupported RPC may belong to Desktop. Do not race its response.
        if (this.shared?.attached) return;
        // Workers without an approval surface preserve their restrictive behavior.
        const decline = [
          "item/commandExecution/requestApproval",
          "item/fileChange/requestApproval",
        ].includes(msg.method);
        const answer = decline
          ? { result: { decision: "decline" } }
          : {
              error: {
                code: -32601,
                message:
                  "Interactive approval is unavailable in the web client",
              },
            };
        child.stdin.write(JSON.stringify({ id: msg.id, ...answer }) + "\n");
      } else {
        this.pending
          .get(msg.id)
          ?.finish(
            msg.error ? problem(String(msg.error.message), 409) : null,
            msg.result,
          );
      }
    });
    try {
      await this.request("initialize", {
        clientInfo: { name: "codex_web", title: "Codex Hub", version: clientVersion },
        capabilities: { experimentalApi: true },
      });
      child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
      if (this.historyOnly) {
        this.ready = true;
        return;
      }
      const [presets, goals] = await Promise.all([
        this.request("collaborationMode/list", {}).catch(() => ({} as Row)),
        this.goalFeatureEnabled().catch(() => false),
      ]);
      if (this.child !== child) throw problem("Codex 连接已断开", 503);
      this.modes = { plan: presets.data?.some((p: Row) => p.mode === "plan") === true, goals };
      this.ready = true;
    } catch (error) {
      child.kill();
      throw error;
    }
  }
  private async goalFeatureEnabled() {
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const page = await this.request("experimentalFeature/list", { limit: 100, cursor });
      const flag = page.data?.find((f: Row) => f.name === "goals");
      if (flag) return flag.enabled === true;
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) break;
      if (cursor) seen.add(cursor);
    } while (cursor);
    return false;
  }
}
