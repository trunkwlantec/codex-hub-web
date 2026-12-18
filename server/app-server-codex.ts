import { createHash } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import { AppServer } from "../bridge/stdio.ts";
import { markThreadRead, readState } from "./read-state.ts";
import { dataDir, db, getSetting, setSetting, problem } from "./store.ts";
import type { ModelOption } from "../src/api.ts";
import type { ApprovalDecision } from "../shared/codex-approval.ts";

type Row = Record<string, any>;
function within(root: string, directory: string) {
  const relative = path.relative(root, directory);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}
const overlaps = (a: string, b: string) => within(a, b) || within(b, a);
export class AppServerCodex {
  caller = "";
  ready = false;
  tools = new Map(["list_projects", "list_threads", "list_archived_threads", "read_thread",
    "get_usage_limits", "create_thread", "send_message_to_thread", "set_thread_title", "set_thread_archived"]
    .map(name => [name, "codex"] as const));
  modelFields: Record<string, string[]> = {
    create_thread: ["model", "thinking"], send_message_to_thread: ["model", "thinking"],
  };
  private local = new AppServer(undefined, false, true);
  markRead(id: string, revision: string) {
    return markThreadRead(this.local, id, revision);
  }
  approvals(threadId: string) {
    return this.scoped.has(threadId) ? [] : this.local.approvalsFor(threadId);
  }
  decideApproval(threadId: string, token: string, decision: ApprovalDecision) {
    if (this.scoped.has(threadId)) throw problem("当前会话未开放网页审批", 403);
    return this.local.decideApproval(threadId, token, decision);
  }
  get modes() { return this.local.modes; }
  async controls(threadId: string) {
    const questions = this.local.questions(threadId);
    const mode = getSetting("mode:" + threadId) === "plan" ? "plan" : "default";
    if (!this.modes.goals) return { questions, mode };
    try {
      const { goal } = await this.request("thread/goal/get", { threadId });
      return { questions, mode, goal: goal ?? null };
    } catch {
      return { questions, mode, goalError: "暂时无法读取会话目标" };
    }
  }
  async updateControl(action: string, args: Row) {
    const { threadId } = args;
    if (action === "answer") {
      await this.local.answer(threadId, args.token, args.answers);
      return;
    }
    if (!this.modes.goals) throw problem("当前接入端不支持会话目标", 501);
    const current = (await this.request("thread/goal/get", { threadId })).goal;
    if (action === "goalStart" && current) throw problem("这个会话已有目标，请刷新后查看", 409);
    if (action !== "goalStart" && action !== "goalClear" && !current) throw problem("会话目标已被清除", 409);
    if (action === "goalClear") {
      await this.request("thread/goal/clear", { threadId, origin: "user" });
      return;
    }
    if (action === "goalStart" || action === "goalResume")
      await this.request("thread/resume", { threadId, excludeTurns: true });
    await this.request("thread/goal/set", {
      threadId, origin: "user", status: action === "goalPause" ? "paused" : "active",
      ...(action === "goalStart" ? { objective: args.objective } : {}),
      ...(args.tokenBudget != null ? { tokenBudget: args.tokenBudget } : {}),
    });
  }
  private projects = new Map<string, string>();
  private workspace = process.env.CODEX_WEB_WORKSPACE || path.join(homedir(), "CodexProjects");
  private collaborationRoot?: string;
  private launching = new Set<string>();
  private scoped = new Map<string, { engine: AppServer; timer: ReturnType<typeof setInterval> }>();
  get supportsCollaborationWrites() { return !!this.collaborationRoot && path.isAbsolute(this.collaborationRoot); }
  async collaborationDirectory(project: string) {
    if (!this.supportsCollaborationWrites) return;
    const source = this.projects.get(project);
    if (!source) return;
    const root = await realpath(this.collaborationRoot!).catch(() => undefined);
    const directory = await realpath(source).catch(() => undefined);
    if (!root || !directory || !within(root, directory) || path.parse(directory).root === directory) return;
    const state = await realpath(dataDir);
    const profile = path.resolve(process.env.CODEX_HOME || path.join(homedir(), ".codex"));
    const codexHome = await realpath(profile).catch(() => profile);
    if (overlaps(directory, state) || overlaps(directory, codexHome)) return;
    if ((await stat(directory)).isDirectory()) return directory;
  }
  private async withManagedDirectory<T>(directory: string, start: () => Promise<T>) {
    if ([...this.launching].some(dir => overlaps(dir, directory))) throw problem("此工作区有任务正在处理", 409);
    this.launching.add(directory);
    try {
      for (const row of db.prepare("SELECT * FROM collaboration_turns").all()) {
        if (!overlaps(String(row.directory), directory)) continue;
        if (await this.turnActive(String(row.thread))) throw problem("此工作区有任务正在处理", 409);
        this.releaseScoped(String(row.thread), String(row.directory));
      }
      return await start();
    } finally { this.launching.delete(directory); }
  }
  private engineFor(thread: string) {
    return this.scoped.get(thread)?.engine ?? this.local;
  }
  private async turnActive(threadId: string) {
    const { thread } = await this.engineFor(threadId).call("thread/read", { threadId });
    return thread.status?.type === "active";
  }
  private releaseScoped(thread: string, directory: string) {
    const worker = this.scoped.get(thread);
    if (worker) { clearInterval(worker.timer); worker.engine.close(); this.scoped.delete(thread); }
    db.prepare("DELETE FROM collaboration_turns WHERE directory=? AND thread=?").run(directory, thread);
  }
  private openScopedWorker() { return new AppServer(); }
  private async runScoped(name: string, args: Row, directory: string) {
    const engine = this.openScopedWorker();
    engine.onChange = () => this.local.onChange?.();
    let tracked: string | undefined;
    try {
      return await this.send(name, args, directory, engine, thread => { tracked = thread; });
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 409) tracked = undefined;
      throw error;
    } finally {
      if (!tracked) engine.close();
      else {
        const thread = tracked;
        const timer = setInterval(() => {
          void this.turnActive(thread).then(active => {
            if (!active && this.scoped.get(thread)?.engine === engine) this.releaseScoped(thread, directory);
          }).catch(() => {});
        }, 8000);
        timer.unref();
        this.scoped.set(thread, { engine, timer });
      }
    }
  }
  private defaultModel = process.env.CODEX_WEB_DEFAULT_MODEL?.trim() || undefined;
  defaultProjectId = this.project(this.workspace);
  private catalog?: { until: number; models: ModelOption[] };
  async models(): Promise<ModelOption[]> {
    if (this.catalog && this.catalog.until > Date.now()) return this.catalog.models;
    const models: ModelOption[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.call("model/list", { cursor, limit: 100 });
      for (const model of page.data) {
        if (!model.hidden) models.push({ id: model.model, name: model.displayName,
          efforts: model.supportedReasoningEfforts.map((e: Row) => e.reasoningEffort),
          defaultEffort: model.defaultReasoningEffort });
      }
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw problem("模型目录分页无效", 503);
      if (cursor) seen.add(cursor);
    } while (cursor);
    this.catalog = { models, until: Date.now() + 60000 };
    return models;
  }
  private project(cwd: string) {
    const id = createHash("sha256").update(cwd).digest("hex");
    this.projects.set(id, cwd);
    return id;
  }
  onChange(listener: () => void) { this.local.onChange = listener; }
  close() {
    for (const { engine, timer } of this.scoped.values()) { clearInterval(timer); engine.close(); }
    this.scoped.clear();
    this.local.close();
  }
  private request(method: string, params: Row) {
    return this.local.call(method, params);
  }
  private thread(raw: Row) {
    return { id: raw.id, cwd: raw.cwd, projectId: raw.cwd ? this.project(raw.cwd) : null,
      title: raw.name || raw.preview?.slice(0, 100) || "新会话", hostId: "local", kind: "codex",
      createdAt: raw.createdAt, updatedAt: raw.updatedAt, status: raw.status };
  }
  private async history(engine: AppServer, { threadId, cursor, turnLimit }: Row) {
    const limit = turnLimit || 8;
    const args = { threadId, cursor, limit, sortDirection: "desc" };
    try {
      return await engine.call("thread/turns/list", { ...args, itemsView: "full" });
    } catch (e) {
      const message = (e as Error).message;
      if (/list_turns is not supported/i.test(message)) {
        const { thread } = await engine.call("thread/read", { threadId, includeTurns: true });
        const turns: Row[] = (thread.turns ?? []).slice().reverse();
        const offset = cursor ? turns.findIndex(turn => turn.id === cursor) + 1 : 0;
        if (cursor && !offset) throw problem("历史分页已更新，请刷新会话", 409);
        const data = turns.slice(offset, offset + limit);
        return { data, nextCursor: offset + limit < turns.length ? data.at(-1)?.id : null };
      }
      if (!/full.+(?:items|paginated)|thread\/items\/list/i.test(message)) throw e;
      const page = await engine.call("thread/turns/list", { ...args, itemsView: "notLoaded" });
      const data = await Promise.all((page.data as Row[]).map(async turn => {
        const items: Row[] = [];
        let cursor: string | undefined;
        const seen = new Set<string>();
        do {
          const part = await engine.call("thread/items/list", { threadId, turnId: turn.id, cursor, limit: 100 });
          items.push(...part.data.map((row: Row) => row.item));
          cursor = part.nextCursor;
          if (cursor && seen.has(cursor)) throw problem("历史分页无效", 503);
          if (cursor) seen.add(cursor);
        } while (cursor);
        return { ...turn, items };
      }));
      return { ...page, data };
    }
  }
  async call(name: string, args: Row = {}): Promise<any> {
    this.ready = true;
    switch (name) {
      case "get_usage_limits": return this.request("account/rateLimits/read", {});
      case "model/list":
        return this.request(name, args);
      case "list_projects":
        return { projects: [...this.projects].map(([projectId, cwd]) => ({
          projectId, label: path.basename(cwd) || cwd, path: cwd, projectKind: "local", hostId: "local",
        })) };
      case "list_threads":
      case "list_archived_threads": {
        const page = await this.request("thread/list", { archived: name === "list_archived_threads",
          cursor: args.cursor, limit: args.limit ?? 50, sourceKinds: ["cli", "vscode", "exec", "appServer"] });
        return { threads: page.data.map((t: Row) => ({
          ...this.thread(t), readState: readState(page.readStates?.[t.id]),
        })), nextCursor: page.nextCursor };
      }
      case "read_thread": {
        const engine = this.engineFor(args.threadId);
        const [meta, page] = await Promise.all([
          engine.call("thread/read", { threadId: args.threadId }),
          this.history(engine, args),
        ]);
        const turns = page.data.map((turn: Row) => ({ ...turn, issue: engine.turnIssue(args.threadId, turn.id) }));
        return { thread: this.thread(meta.thread), turns, page: { nextCursor: page.nextCursor } };
      }
      case "create_thread":
      case "send_message_to_thread": {
        const project = name === "create_thread" ? args.target?.projectId || this.defaultProjectId : args.workProject;
        const directory = await this.collaborationDirectory(project);
        if (args.collaboration && directory !== args.collaboration.cwd)
          throw problem("工作目录已变更，请检查协作配置", 409);
        const run = () => args.collaboration && directory ? this.runScoped(name, args, directory) : this.send(name, args, directory);
        return directory ? this.withManagedDirectory(directory, run) : run();
      }
      case "set_thread_title":
        return this.request("thread/name/set", { threadId: args.threadId, name: args.title });
      case "set_thread_archived":
        return this.request(args.archived ? "thread/archive" : "thread/unarchive", { threadId: args.threadId });
      default: throw problem("Codex App Server 不支持此操作", 501);
    }
  }
  private async send(name: string, args: Row, directory?: string, engine = this.local, track?: (thread: string) => void) {
    const request = (method: string, params: Row) => engine.call(method, params);
    let threadId = args.threadId;
    const input = [{ type: "text", text: args.prompt, text_elements: [] }];
    if (name === "send_message_to_thread" && args.activeTurn) {
      const result = await request("turn/steer", {
        threadId, input, expectedTurnId: args.activeTurn,
      }).catch(error => {
        if (error.statusCode === 409)
          throw problem("Codex 未接收这次追加消息，请刷新会话后重试", 409);
        throw error;
      });
      if (result.turnId !== args.activeTurn) throw problem("无法确认追加消息的轮次", 503);
      return { threadId };
    }
    const model = args.model ?? this.defaultModel;
    let context: Row;
    let profile: string | undefined;
    let guarded: Row = {};
    if (args.collaboration && directory) {
      const filesystem = { ":root": "deny", ":minimal": "read", ":tmpdir": "deny", ":slash_tmp": "deny", [directory]: "write",
        ...Object.fromEntries(args.collaboration.readable.map((file: string) => [file, "read"])),
      };
      profile = "aihub-collab-" + createHash("sha256").update(JSON.stringify(filesystem)).digest("hex").slice(0, 24);
      guarded = { cwd: directory, approvalPolicy: "never", approvalsReviewer: "user", config: {
        default_permissions: profile, permissions: { [profile]: { extends: ":workspace", filesystem, network: { enabled: false } } },
        web_search: "disabled", features: { codex_apps: false, plugins: false, multi_agent: false, memories: false },
      } };
      if (threadId && await this.turnActive(threadId)) throw problem("此会话有任务正在处理", 409);
      const tools = await request("mcpServerStatus/list", { limit: 1 });
      if (!Array.isArray(tools.data) || tools.data.length || tools.nextCursor)
        throw problem("请在专用协作接入端停用外部 MCP 工具", 409);
    }
    const mode = args.collaboration ? (this.modes.plan ? "default" : undefined)
      : args.mode ?? (threadId && this.modes.plan ? getSetting("mode:" + threadId) : undefined);
    if (mode && !this.modes.plan) throw problem("当前 Codex 未提供计划模式", 409);
    if (name === "create_thread") {
      const cwd = args.target?.projectId ? this.projects.get(args.target.projectId) : this.workspace;
      if (!cwd) throw problem("项目不存在");
      if (args.collaboration?.signal.aborted) throw problem("共享权限已撤销", 409);
      context = await request("thread/start", { cwd, model, ...guarded });
      threadId = context.thread.id;
    } else context = await request("thread/resume", { threadId, excludeTurns: !args.collaboration, ...guarded });
    if (args.collaboration) {
      const cwd = await realpath(context.thread.cwd).catch(() => undefined);
      if (!directory || cwd !== directory || args.collaboration.signal.aborted)
        throw problem("工作目录或共享权限已变更", 409);
      if (context.activePermissionProfile?.id !== profile || context.approvalPolicy !== "never")
        throw problem("Codex 未确认隔离权限，无法发送协作消息", 409);
      const roots = await Promise.all((context.runtimeWorkspaceRoots || []).map((root: string) =>
        realpath(root).catch(() => undefined)));
      if (!roots.length || roots.some(root => !root || !within(directory, root)))
        throw problem("Codex 返回了共享目录之外的工作区", 409);
      if (name === "create_thread") args.collaboration.created(threadId);
      else {
        if (engine.modes.goals && (await request("thread/goal/get", { threadId })).goal?.status === "active")
          throw problem("请先由所有者暂停此会话的目标", 409);
        if (context.thread.status?.type === "active") throw problem("此会话有任务正在处理", 409);
      }
      if (args.collaboration.signal.aborted) throw problem("共享权限已撤销", 409);
    }
    if (directory) db.prepare("INSERT OR REPLACE INTO collaboration_turns VALUES (?,?)").run(directory, threadId);
    track?.(threadId);
    const { turn } = await request("turn/start", { threadId, model, effort: args.thinking,
      ...(args.collaboration ? { cwd: directory, approvalPolicy: "never" } : {}),
      ...(mode ? { collaborationMode: { mode, settings: {
        model: model ?? context.model, reasoning_effort: args.thinking ?? context.reasoningEffort ?? null,
        developer_instructions: null,
      } } } : {}),
      input }).catch(error => {
        if (directory && error.statusCode === 409)
          db.prepare("DELETE FROM collaboration_turns WHERE directory=? AND thread=?").run(directory, threadId);
        throw error;
      });
    if (mode) setSetting("mode:" + threadId, mode);
    return { threadId, turnId: turn?.id };
  }
}
