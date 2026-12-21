import { readFile } from "node:fs/promises";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { Desktop } from "./desktop.ts";
import type { DesktopHistory } from "./desktop-history.ts";
import { AppServerCodex } from "./app-server-codex.ts";
import { collaborationCapability, scopedWritesCapability, wholeAgentCapability } from "../shared/collaboration.ts";
import { codexAttention, codexThreadRunning as active } from "../shared/codex-attention.ts";
import type { DesktopApprovals } from "./desktop-approvals.ts";
import { codexApprovalCapability } from "../shared/codex-approval.ts";
import { db, dataDir, getSetting, setSetting, problem, uuid } from "./store.ts";
import {
  attachmentPrompt,
  messageAttachments,
  outputs,
  previewableEditPath,
} from "./files.ts";
import { notify } from "./notify.ts";
import { summarizeEdits } from "./turn-changes.ts";
import { activityLabels, activitySignal, currentActivity } from "./activity.ts";
import { turnErrorKind } from "../bridge/turn-error.ts";
import { desktopModels, modelOverrides } from "./models.ts";
import { liveTurn } from "./live-tool.ts";
import type { Detail, Item, PlanUsage, RecordedEdit, Turn } from "../src/api.ts";
import { normalizeUsage } from "./usage.ts";

type Row = Record<string, any>;
type HistoryPage = Pick<Detail, "goal" | "goalError" | "desktopQuestions" | "questions"> & { thread: Row; turns: Turn[]; nextCursor: string | null; incremental?: boolean; historyUnavailable?: boolean };
type ItemPage = { items: Row[]; nextItemCursor?: string };
const local = { hostId: "local", source: "codex" };
const clean = (s: unknown, max: number) =>
  typeof s === "string" ? s.trim().slice(0, max) : "";
const digestText = (s: string) => createHash("sha256").update(s).digest("hex");
const byId = (a: Row[], id: string) => a.find((t) => t.id === id);
export function projectFor(t: Row, projects: Row[]) {
  if (t.projectId) return t.projectId;
  if (!t.cwd) return null;
  return (
    projects
      .flatMap(p => Array.isArray(p.roots) ? p.roots.map((root: string) => ({ projectId: p.projectId, path: root })) : [p])
      .filter((p) => {
        if (!p.path) return false;
        const paths = t.cwd.startsWith("/") ? path.posix : path.win32;
        const rel = paths.relative(p.path, t.cwd);
        return (
          !rel ||
          (!paths.isAbsolute(rel) &&
            rel !== ".." &&
            !rel.startsWith(".." + paths.sep))
        );
      })
      .sort((a, b) => b.path.length - a.path.length)[0]?.projectId || null
  );
}
function changedFile(change: Row, cwd: string) {
  const file = change.kind?.move_path || change.path;
  if (typeof file !== "string" || !file) return [];
  const relative =
    cwd && path.win32.isAbsolute(file) ? path.win32.relative(cwd, file) : file;
  const name = relative.replaceAll("\\", "/");
  const patch =
    typeof change.diff === "string" ? change.diff : change.diff?.text;
  if (typeof patch !== "string" || change.diff?.truncated)
    return [{ path: name }];
  const lines = patch.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  if (change.kind?.type === "add")
    return [{ path: name, added: lines.length, removed: 0 }];
  if (change.kind?.type === "delete")
    return [{ path: name, added: 0, removed: lines.length }];
  const hunk = lines.findIndex((line) => line.startsWith("@@"));
  if (hunk < 0) return [{ path: name }];
  return [
    {
      path: name,
      added: lines.slice(hunk + 1).filter((line) => line.startsWith("+"))
        .length,
      removed: lines.slice(hunk + 1).filter((line) => line.startsWith("-"))
        .length,
    },
  ];
}
function itemText(i: Row, thread: string, cwd: string) {
  if (i.type === "plan" && typeof i.text === "string" && i.text.trim())
    return { role: "assistant", text: i.text, proposedPlan: true };
  if (i.type === "agentMessage")
    return {
      role: i.phase === "commentary" ? "progress" : "assistant",
      text: i.text || "",
    };
  if (i.type === "userMessage") {
    const content = i.content || [];
    const text = content
      .filter((x: Row) => x.type === "text")
      .map((x: Row) => x.text || "")
      .join("\n");
    return {
      role: "user",
      text,
      ...messageAttachments(thread, text, content),
    };
  }
  if (
    i.type === "functionCallOutput" &&
    i.namespace === "codex_app" &&
    ["send_message_to_thread", "create_thread"].includes(i.name)
  ) {
    const text = i.output?.text?.match(/<input>([\s\S]*)<\/input>/)?.[1];
    if (text)
      return { role: "user", text, ...messageAttachments(thread, text, []) };
  }
  if (!Object.hasOwn(activityLabels, i.type)) return null;
  const completedEdit = i.type === "fileChange" && i.status === "completed";
  return {
    role: "tool",
    text: activityLabels[i.type] + (i.status === "failed" ? "失败" : ""),
    ...(completedEdit && Array.isArray(i.changes)
      ? { changes: i.changes.flatMap((c: Row) => changedFile(c, cwd)) }
      : {}),
    ...(i.type === "commandExecution" && typeof i.command === "string"
      ? { detail: i.command }
      : {}),
  };
}
export class Hub extends EventEmitter {
  desktopApprovals?: DesktopApprovals;
  async currentDesktopTurn(thread: string, turn: string) {
    if (!this.online || thread === this.desktop.caller) return false;
    const row = this.threads.find(t => t.id === thread);
    if (row && (row.hostId !== "local" || row.archived || row.historyOnly)) return false;
    const result = await this.desktop.call("read_thread", {
      threadId: thread, hostId: "local", turnLimit: 1, includeOutputs: false, maxOutputCharsPerItem: 1000,
    });
    const head = result.turns?.[0];
    return (!!row || result.thread?.id === thread) && !result.thread?.archived &&
      (!result.thread?.id || result.thread.id === thread) && head?.id === turn && head.status === "inProgress";
  }

  approvalChanged(thread: string, turn: string, added: boolean) {
    const row = this.threads.find(t => t.id === thread);
    if (row) row.attention = this.desktopApprovals?.approvals(thread).length ? "approval" : codexAttention({status: row.status});
    if (added) notify(thread, turn, "等待审批");
    this.broadcast();
  }
  questionCounts = new Map<string, number>();
  // Desktop's async questions live in the rollout even when Desktop and Hub
  // share an App Server. Native RPC prompts take priority over that fallback.
  private get readsDesktopQuestions() {
    return this.desktop instanceof Desktop ||
      (this.desktop instanceof AppServerCodex && this.desktop.sharesDesktop);
  }
  desktop: Pick<Desktop, "caller" | "tools" | "modelFields" | "ready" | "call">;
  private desktopHistory?: DesktopHistory;
  constructor(desktop: Hub["desktop"] = new Desktop(), desktopHistory?: DesktopHistory) {
    super();
    this.desktop = desktop;
    this.desktopHistory = desktopHistory;
  }
  models() {
    if (this.desktop instanceof AppServerCodex) return this.desktop.models().catch(() => desktopModels());
    return desktopModels();
  }
  projects: Row[] = [];
  threads: Row[] = [];
  private archivedThreads = new Map<string, Row>();
  private archiveSnapshot?: { rows: Row[]; expires: number };
  private archiveJob?: Promise<Row[]>;
  online = false;
  lastSync = 0;
  error = "正在连接桌面";
  revision = 0;
  watched = new Map<string, number>();
  lastDetail = new Map<string, string>();
  private lastFull = 0;
  private job?: Promise<void>;
  private locks = new Set<string>();
  private observed = new Map<string, string>();
  private baseline = Number(getSetting("last-observed") || Date.now());
  private recentIds = new Set<string>();
  private history = new Map<
    string,
    { turn: Turn; bytes: number; expires: number }
  >();
  private historyBytes = 0;
  private usageSnapshot?: PlanUsage;
  private usageJob?: Promise<PlanUsage>;
  private usageRefreshAt = 0;
  async usage(): Promise<PlanUsage> {
    if (!this.online) throw problem("桌面未连接", 503);
    if (!this.desktop.tools.has("get_usage_limits"))
      throw problem("当前桌面版本未提供套餐用量", 501);
    if (Date.now() < this.usageRefreshAt) {
      if (this.usageSnapshot) return this.usageSnapshot;
      throw problem("暂时无法读取套餐用量", 503);
    }
    return (this.usageJob ??= this.desktop
      .call("get_usage_limits", {})
      .then((raw) => {
        const data = normalizeUsage(raw);
        const nextReset = data.buckets
          .flatMap((b) => b.windows.map((w) => (w.resetsAt ?? 0) * 1000))
          .filter((time) => time > data.updatedAt);
        this.usageSnapshot = data;
        this.usageRefreshAt = Math.min(data.updatedAt + 60_000, ...nextReset);
        return data;
      })
      .catch(() => {
        this.usageSnapshot = undefined;
        this.usageRefreshAt = Date.now() + 10_000;
        throw problem("暂时无法读取套餐用量", 503);
      })
      .finally(() => {
        this.usageJob = undefined;
      }));
  }
  status() {
    return {
      online: this.online,
      lastSync: this.lastSync,
      error: this.error,
      revision: this.revision,
      tools: ["web_codex_shares", collaborationCapability, wholeAgentCapability, ...this.desktop.tools.keys(),
        ...(this.desktopApprovals?.active ? [codexApprovalCapability] : []),
        ...(this.desktop.tools.has("send_message_to_thread") ? ["web_send_while_running"] : []),
        ...(this.desktop instanceof AppServerCodex
        ? [codexApprovalCapability, ...(this.desktop.supportsCollaborationWrites ? [scopedWritesCapability] : []),
          ...(this.desktop.modes.plan ? ["web_plan_mode"] : []), ...(this.desktop.modes.goals ? ["web_thread_goal", "web_goal_mode"] : [])]
        : [])],
    };
  }
  broadcast() {
    this.revision++;
    this.emit("change", this.status());
  }
  private async nativeHistory(archived: boolean) {
    const all: Row[] = [],
      seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const r = await this.desktop.call(
        archived ? "list_archived_threads" : "list_threads",
        {
          ...local,
          ...(!archived ? { mode: "history" } : {}),
          limit: this.desktop instanceof AppServerCodex ? 100 : 50,
          ...(cursor ? { cursor } : {}),
        },
      );
      if (!Array.isArray(r.threads)) throw problem("桌面列表格式已变化", 503);
      all.push(...r.threads.map((t: Row) => ({ ...t, archived })));
      cursor = r.nextCursor;
      if (cursor && seen.has(cursor)) throw problem("桌面返回了重复分页", 503);
      if (cursor) seen.add(cursor);
    } while (cursor);
    return all;
  }
  private summary(t: Row, archived: boolean, projects: Row[], pinned: number) {
    const { id, title, cwd, status, updatedAt, createdAt, kind, hostId } = t;
    return { id, title, cwd, status, updatedAt, createdAt, archived, kind, hostId, attention: archived ? null : codexAttention(t),
      ...(!archived && this.desktop instanceof AppServerCodex && t.readState ? { readState: t.readState } : {}),
      projectId: projectFor(t, projects), pinned, ...(t.historyOnly ? { historyOnly: true } : {}) };
  }
  private async listHistory(archived: boolean) {
    const [extra, native] = await Promise.all([
      this.desktopHistory?.list(archived, this.desktop.caller) ?? [],
      this.nativeHistory(archived),
    ]);
    return [...new Map([...extra, ...native].map(t => [t.id, t] as const)).values()];
  }
  async archivePage(limit: number, cursor?: string) {
    if (this.desktopHistory) {
      if (!this.archiveSnapshot || (!cursor && this.archiveSnapshot.expires <= Date.now())) {
        const nativeActive = new Set(this.threads.filter(t => !t.historyOnly).map(t => t.id));
        const pending = this.archiveJob ??= this.listHistory(true).then(rows => rows
          .filter(t => t.id !== this.desktop.caller && t.kind === "codex" &&
            t.hostId === "local" && !nativeActive.has(t.id))
          .map(t => this.summary(t, true, this.projects, -1))
          .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)));
        try {
          const rows = await pending;
          this.archiveSnapshot = { rows, expires: Date.now() + 15000 };
          this.archivedThreads.clear();
        } finally {
          if (this.archiveJob === pending) this.archiveJob = undefined;
        }
      }
      const { rows } = this.archiveSnapshot;
      const start = cursor ? rows.findIndex(t => t.id === cursor) + 1 : 0;
      if (cursor && !start) throw problem("归档列表已更新，请重新打开", 409);
      const threads = rows.slice(start, start + limit);
      for (const t of threads) this.archivedThreads.set(t.id, t);
      return { threads, nextCursor: start + limit < rows.length ? threads.at(-1)?.id : null };
    }
    const page = await this.desktop.call("list_archived_threads", {
      ...local, limit: Math.min(limit, this.desktop instanceof AppServerCodex ? 100 : 50),
      ...(cursor ? { cursor } : {}),
    });
    if (!Array.isArray(page.threads) || (cursor && cursor === page.nextCursor))
      throw problem("归档列表分页无效", 503);
    const threads: Row[] = [];
    for (const t of page.threads) {
      if (t.kind !== "codex" || t.hostId !== "local" || t.id === this.desktop.caller) continue;
      const row = this.summary(t, true, this.projects, -1);
      this.archivedThreads.set(t.id, row);
      threads.push(row);
    }
    return { threads, nextCursor: page.nextCursor || null };
  }
  // Only explicit archived targets (bookmarks and operation receipts) need this lookup.
  private async findArchived(id: string) {
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.archivePage(100, cursor);
      const found = byId(page.threads, id);
      if (found) return found;
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw problem("归档列表分页无效", 503);
      if (cursor) seen.add(cursor);
    } while (cursor);
    this.archivedThreads.delete(id);
  }
  get updatingSafe() {
    return !this.job && !this.usageJob && !this.archiveJob && !this.locks.size;
  }
  sync(force = false): Promise<void> {
    if (this.job)
      return force ? this.job.then(() => this.sync(true)) : this.job;
    this.job = this.refresh(force).finally(() => {
      this.job = undefined;
    });
    return this.job;
  }
  private async refresh(force: boolean) {
    try {
      const now = Date.now();
      // Resolve the project catalog before mapping older threads without projectId.
      const [catalog, recent] = this.desktop instanceof AppServerCodex
        ? [await this.desktop.call("list_projects"), await this.desktop.call("list_threads", { limit: 50 })]
        : await Promise.all([
        this.desktop.call("list_projects"),
        this.desktop.call("list_threads", { limit: 50 }),
      ]);
      const projects = catalog.projects.filter(
        (p: Row) => p.hostId === "local" && p.projectKind === "local",
      );
      const pins: Row[] = recent.pinnedThreads || [],
        live: Row[] = [...pins, ...(recent.threads || [])].filter(
          (t) => t.kind === "codex" && t.hostId === "local",
        );
      const ids = new Set<string>(live.map((t) => t.id));
      const full =
        force ||
        now - this.lastFull >= 60000 ||
        [...this.recentIds].some((id) => !ids.has(id));
      const base = full
        ? await this.listHistory(false)
        : this.threads;
      const map = new Map<string, Row>();
      const pending = new Map(this.threads.filter(t => t.attention).map(t => [t.id, t.attention]));
      const combined: Row[] = [
        ...base,
        ...live.map((t) => ({ ...t, archived: false })),
      ];
      for (const t of combined) {
        if (
          t.id === this.desktop.caller ||
          t.kind !== "codex" ||
          t.hostId !== "local"
        )
          continue;
        this.archivedThreads.delete(t.id);
        const summary = this.summary(t, false, projects, pins.findIndex((p) => p.id === t.id));
        if (!summary.attention && active(t) && !summary.historyOnly) summary.attention = pending.get(t.id) ?? null;
        map.set(t.id, summary);
      }
      if (this.desktopHistory) {
        const states = await this.desktopHistory.readStates([...map.keys()], full);
        for (const [id, row] of map) {
          const state = states.get(id);
          if (state) row.readState = state;
        }
      }
      const threads = [...map.values()].sort(
        (a, b) => b.updatedAt - a.updatedAt || String(a.id).localeCompare(b.id),
      );
      let changed =
        !this.online ||
        JSON.stringify([projects, threads]) !==
          JSON.stringify([this.projects, this.threads]);
      this.projects = projects;
      this.threads = threads;
      this.recentIds = ids;
      if (full) this.lastFull = now;
      this.online = true;
      this.error = "";
      this.lastSync = now;
      if (changed) {
        this.broadcast();
        changed = false;
      }
      for (const t of threads) {
        const stamp = JSON.stringify([t.updatedAt, t.status, t.archived]);
        const prior = this.observed.get(t.id);
        const watch = (this.watched.get(t.id) || 0) > now;
        if (
          !t.archived && !t.historyOnly &&
          (watch ||
            active(t) ||
            (stamp !== prior &&
              (prior !== undefined ||
                Number(t.updatedAt) * 1000 >= this.baseline - 1000)))
        ) {
          const d = await this.desktop
            .call("read_thread", {
              threadId: t.id,
              hostId: "local",
              turnLimit: 3,
              includeOutputs: false,
              maxOutputCharsPerItem: 1000,
            })
            .catch((error) => {
              if (!this.desktop.ready) throw error;
              return null;
            });
          if (!d) continue;
          const inProgress = d.turns?.[0]?.status === "inProgress" ? d.turns[0] : undefined;
          const live = inProgress && (watch || this.readsDesktopQuestions)
            ? await liveTurn(t.id, inProgress.id) : undefined;
          const native = d.thread?.status !== undefined || d.thread?.activeFlags !== undefined ? codexAttention(d.thread) : codexAttention(t);
          const rpc = this.desktop instanceof AppServerCodex ? this.desktop.pendingInputs(t.id) : [];
          const count = rpc.reduce((sum, q) => sum + q.questions.length, 0) ||
            (this.readsDesktopQuestions ? live?.questions.length ?? 0 : 0);
          const attention = this.desktopApprovals?.approvals(t.id).length ? "approval" : native ?? (count ? "input" : null);
          if (count && attention === "input") this.questionCounts.set(t.id, count);
          else this.questionCounts.delete(t.id);
          if (t.attention !== attention) {
            t.attention = attention;
            changed = true;
          }
          const fingerprint = createHash("sha256")
            .update(JSON.stringify([d.turns, live, attention]))
            .digest("hex");
          if (watch && this.lastDetail.get(t.id) !== fingerprint)
            changed = true;
          this.lastDetail.set(t.id, fingerprint);
          for (const turn of d.turns || []) {
            const ts = Number(turn.completedAt || turn.startedAt || 0) * 1000;
            const needs = turn.id === d.turns[0]?.id && attention !== null;
            const state =
              needs && attention === "approval"
                ? "等待审批"
                : needs && attention === "input"
                  ? "等待输入"
                  : turn.status === "completed"
                    ? "任务完成"
                    : ["failed", "interrupted"].includes(turn.status)
                      ? "任务未完成"
                      : "";
            if (state && (ts >= this.baseline - 1000 || needs))
              changed = notify(t.id, turn.id, state) || changed;
          }
        }
        this.observed.set(t.id, stamp);
      }
      this.online = true;
      this.error = "";
      this.lastSync = Date.now();
      setSetting("last-observed", String(now));
      if (changed) this.broadcast();
    } catch (e) {
      const message = (e as Error).message;
      const changed = this.online || this.error !== message;
      this.online = false;
      this.error = message;
      if (changed) this.broadcast();
    }
  }
  async markRead(id: string, revision: unknown) {
    const backend = this.desktop instanceof AppServerCodex ? this.desktop : this.desktopHistory;
    const row = byId(this.threads, id);
    if (!uuid(id) || !row || row.archived || !backend) throw problem("会话不可用", 404);
    if (typeof revision !== "string" || !row.readState?.unread || revision !== row.readState.revision)
      throw problem("会话已更新，请重新查看", 409);
    const state = await backend.markRead(id, revision);
    const current = byId(this.threads, id);
    if (current?.readState?.revision === revision) {
      current.readState = state;
      this.broadcast();
    }
    return state;
  }
  async target(id: string) {
    if (!uuid(id) || id === getSetting("controller"))
      throw problem("无效会话", 404);
    let t = byId(this.threads, id) || this.archivedThreads.get(id);
    if (!t && !this.lastFull) {
      await this.sync();
      if (!this.online) throw problem(this.error, 503);
      t = byId(this.threads, id);
    }
    if (!t) t = await this.findArchived(id);
    if (!t) throw problem("会话不存在，请刷新列表", 404);
    return t;
  }
  // A review is read on demand so polling the conversation never transfers patch bodies.
  async turnChanges(id: string, turnId: string) {
    const thread = await this.target(id);
    const paths = path;
    if (!uuid(turnId)) throw problem("无效轮次", 400);
    const read = (page: Row) =>
      thread.historyOnly && this.desktopHistory ? this.desktopHistory.read(id, page) :
      this.desktop.call("read_thread", {
        hostId: "local",
        threadId: id,
        includeOutputs: true,
        maxOutputCharsPerItem: 20000,
        ...page,
      });
    let cursor: string | undefined;
    let turn: Row | undefined;
    const seen = new Set<string>();
    do {
      const page = await read({ cursor, turnLimit: 10, itemLimit: 1 });
      turn = (page.turns || []).find((t: Row) => t.id === turnId);
      cursor = page.page?.nextCursor;
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
    } while (!turn);
    if (!turn) throw problem("找不到这轮对话", 404);
    if (!["completed", "failed", "interrupted"].includes(turn.status))
      throw problem("本轮结束后可查看变更", 409);
    const editsOnly = (items: Row[]) =>
      items.filter(
        (i) =>
          i.type === "fileChange" &&
          i.status === "completed" &&
          Array.isArray(i.changes),
      );
    const pages = [editsOnly(turn.items || [])];
    seen.clear();
    let next = turn.nextItemCursor;
    while (next) {
      if (seen.has(next)) throw problem("变更记录分页未完成，请重试", 502);
      seen.add(next);
      const page = await read({ itemCursor: next, itemLimit: 64 });
      if (!Array.isArray(page.items))
        throw problem("无法读取变更记录，请重试", 502);
      pages.push(editsOnly(page.items));
      next = page.nextItemCursor;
    }
    const items = new Map(
      pages
        .reverse()
        .flat()
        .map((i) => [i.id, i]),
    );
    const edits: RecordedEdit[] = [];
    for (const item of items.values()) {
      for (const c of item.changes) {
        if (typeof c.path !== "string") continue;
        const file =
          typeof c.kind?.move_path === "string" ? c.kind.move_path : c.path;
        const name = (
          thread.cwd && paths.isAbsolute(file)
            ? paths.relative(thread.cwd, file)
            : file
        ).replaceAll("\\", "/");
        const entry: RecordedEdit = {
          path: name,
          kind:
            c.kind?.type === "add" || c.kind?.type === "delete"
              ? c.kind.type
              : "update",
        };
        const patch = typeof c.diff === "string" ? c.diff : c.diff?.text;
        if (
          typeof patch === "string" &&
          previewableEditPath(thread.cwd, c.path) &&
          previewableEditPath(thread.cwd, file)
        ) {
          entry.text = patch;
          entry.truncated = !!c.diff?.truncated;
        }
        edits.push(entry);
      }
    }
    return { edits };
  }
  async detail(id: string, cursor?: string, itemCursor?: undefined, latest?: string, recent?: boolean): Promise<HistoryPage>;
  async detail(id: string, cursor: string | undefined, itemCursor: string, latest?: string, recent?: boolean): Promise<ItemPage>;
  async detail(id: string, cursor?: string, itemCursor?: string, latest?: string, recent?: boolean): Promise<HistoryPage | ItemPage>;
  async detail(id: string, cursor?: string, itemCursor?: string, latest?: string, recent = false): Promise<HistoryPage | ItemPage> {
    const thread = await this.target(id);
    this.watched.set(id, Date.now() + 30000);
    const historical = thread.historyOnly ? this.desktopHistory : undefined;
    const read = (page: { cursor?: string; itemCursor?: string; turnLimit?: number }): Promise<Row> =>
      historical ? historical.read(id, page).catch(error => {
        if (page.cursor || itemCursor || error.statusCode !== 404) throw error;
        return { turns: [], historyUnavailable: true };
      }) :
      this.desktop.call("read_thread", {
        threadId: id,
        hostId: "local",
        turnLimit: 8,
        itemLimit: page.itemCursor ? 64 : recent ? 16 : 32,
        includeOutputs: true,
        maxOutputCharsPerItem: 20000,
        ...page,
      });
    const checkLatest = !!latest && !cursor && !itemCursor;
    const firstTurnOnly = !historical && (checkLatest || recent) && !cursor && !itemCursor;
    let [response, controls] = await Promise.all([
      read(firstTurnOnly ? { turnLimit: 1 } : { cursor, itemCursor }),
      cursor || itemCursor ? {} : this.desktop instanceof AppServerCodex ? this.desktop.controls(id)
        : !thread.archived && this.desktopHistory ? this.desktopHistory.goal(id) : {},
    ]);
    const incremental = checkLatest && response.turns?.[0]?.id === latest;
    if (checkLatest && !incremental) response = await read({});
    const items = async (list: Row[]) => {
      const rows = await Promise.all(
        list.map(async (i) => {
          const m = itemText(i, id, thread.cwd);
          if (!m) return null;
          const files =
            m.role === "assistant" ? await outputs(id, thread.cwd, m.text) : [];
          return { id: i.id, ...m, files };
        }),
      );
      return rows.filter((row) => row !== null);
    };
    if (itemCursor)
      return {
        items: await items(response.items || []),
        nextItemCursor: response.nextItemCursor,
      };
    const head = !cursor && !historical && !thread.archived ? response.turns?.[0] : undefined;
    const running = head?.status === "inProgress";
    const finished = this.readsDesktopQuestions && head?.status === "completed";
    const live = running || finished ? await liveTurn(id, head.id, finished) : undefined;
    // read_thread can subscribe to an active thread and replay its RPC while
    // controls() is already in flight. Take the final snapshot after the read.
    const questions = !cursor && this.desktop instanceof AppServerCodex ? this.desktop.pendingInputs(id) : undefined;
    const desktopQuestions = !questions?.length && this.readsDesktopQuestions && live?.questions.length ? live.questions : undefined;
    const completeTurn = async (t: Row): Promise<Turn> => {
      const issue = t.status === "inProgress" ? t.issue : t.status === "failed" ? {
        kind: t.error ? turnErrorKind(t.error) : t.issue?.kind ?? "other", retrying: false,
      } : undefined;
      const cacheKey = JSON.stringify([
        id,
        t.id,
        t.status,
        t.completedAt,
        t.nextItemCursor,
        t.items?.at(-1)?.id,
        issue,
      ]);
      const cacheable =
        !!t.nextItemCursor &&
        ["completed", "failed", "interrupted"].includes(t.status);
      const saved = cacheable && this.history.get(cacheKey);
      if (saved && saved.expires > Date.now()) return saved.turn;
      if (saved) {
        this.history.delete(cacheKey);
        this.historyBytes -= saved.bytes;
      }
      const prepare = async (list: Row[]) => ({
        messages: (await items(list)) as Item[],
        activity:
          t.status === "inProgress"
            ? list.map(activitySignal).filter((s) => s !== undefined)
            : [],
        edits: list
          .filter((i) => i.type === "fileChange" && i.status === "completed")
          .map((i) => [i.id, i.changes || []] as const),
      });
      const pages = [await prepare(t.items || [])];
      const seen = new Set<string>();
      let next = t.nextItemCursor;
      while (!recent && next && !seen.has(next) && !(incremental && t.status === "inProgress")) {
        seen.add(next);
        try {
          const page = await read({ itemCursor: next });
          if (!Array.isArray(page.items)) break;
          pages.push(await prepare(page.items));
          next = page.nextItemCursor;
        } catch {
          break;
        } // Keep the remaining cursor available for retry.
      }
      pages.reverse();
      const ordered = new Map(
        pages.flatMap((p) => p.messages.map((i) => [i.id, i] as const)),
      );
      const edits = new Map(pages.flatMap((p) => p.edits));
      const turn: Turn = {
        id: t.id,
        status: t.status,
        issue,
        currentActivity:
          t.status === "inProgress"
            ? ((t === head ? live?.tool : undefined) ??
              currentActivity(pages.flatMap((p) => p.activity)))
            : undefined,
        startedAt: t.startedAt,
        durationMs:
          t.durationMs ??
          (t.completedAt && t.startedAt
            ? (t.completedAt - t.startedAt) * 1000
            : null),
        nextItemCursor: next,
        items: [...ordered.values()],
        fileSummary: next
          ? undefined
          : summarizeEdits([...edits.values()].flat(), thread.cwd),
      };
      if (cacheable && !next && !this.history.has(cacheKey)) {
        const bytes = Buffer.byteLength(JSON.stringify(turn));
        if (bytes <= 2_000_000) {
          this.history.set(cacheKey, {
            turn,
            bytes,
            expires: Date.now() + 60_000,
          });
          this.historyBytes += bytes;
          while (this.historyBytes > 12_000_000 || this.history.size > 64) {
            const first = this.history.keys().next().value!;
            this.historyBytes -= this.history.get(first)!.bytes;
            this.history.delete(first);
          }
        }
      }
      return turn;
    };
    const nativeAttention = response.thread?.status !== undefined || response.thread?.activeFlags !== undefined
      ? codexAttention(response.thread) : codexAttention(thread);
    return {
      incremental: incremental || undefined,
      questions,
      desktopQuestions,
      historyUnavailable: response.historyUnavailable,
      ...controls,
      thread: { ...thread, ...response.thread, projectId: thread.projectId, readState: thread.readState,
        attention: this.desktopApprovals?.approvals(id).length ? "approval" :
          questions?.length ? "input" :
          nativeAttention ?? (running && desktopQuestions ? "input" : null) },
      turns: await Promise.all((response.turns || []).map(completeTurn)),
      nextCursor: response.page?.nextCursor || null,
    };
  }
  // Releases 1.1.x mirrored accepted submissions on the device before calling Codex.
  private async importReceipt(id: string) {
    if (!uuid(id) || db.prepare("SELECT 1 FROM requests WHERE id=?").get(id)) return;
    let raw: string;
    try {
      raw = await readFile(path.join(dataDir, "receipts", id + ".json"), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
    const row = JSON.parse(raw);
    if (!/^[0-9a-f]{64}$/.test(row.digest) || !["pending", "confirmed", "rejected"].includes(row.status)
        || typeof row.result !== "string") throw problem("旧版操作回执格式无效", 409);
    db.prepare("INSERT OR IGNORE INTO requests VALUES(?,?,?,?)").run(id, row.digest, row.status, row.result);
  }
  async write(body: Row, collaboration?: { scope: string; project?: string; signal: AbortSignal }) {
    if (!body || typeof body !== "object") throw problem("请求格式无效");
    const { id, threadId, projectId } = body;
    const execute = body.action === "executePlan";
    const action = execute ? "send" : body.action;
    const startingGoal = !execute && (action === "send" || action === "create") && body.mode === "goal";
    const control = ["answer", "goalStart", "goalPause", "goalResume", "goalClear"].includes(action);
    if (!uuid(id)) throw problem("请求缺少唯一标识");
    const hash = createHash("sha256")
      .update(JSON.stringify(body))
      .digest("hex");
    await this.importReceipt(id);
    const saved = db.prepare("SELECT * FROM requests WHERE id=?").get(id);
    if (saved) {
      if (saved.digest !== hash) throw problem("请求标识已使用", 409);
      return this.receipt(id, collaboration?.scope);
    }
    if (!this.online) throw problem(this.error || "桌面离线", 503);
    const modelCatalog =
      (action === "send" || action === "create") &&
      (body.model !== undefined || body.thinking !== undefined)
        ? await this.models()
        : [];
    const target = action === "create" ? undefined : await this.target(threadId);
    const scopeProject = collaboration?.project || target?.projectId;
    const scopedDirectory = collaboration && this.desktop instanceof AppServerCodex &&
      await this.desktop.collaborationDirectory(scopeProject);
    if (collaboration && (!scopedDirectory || (target && target.projectId !== scopeProject)))
      throw problem("本机未开放此项目的协作写入", 403);
    const forkHistory = action === "forkHistory" && target?.historyOnly && this.desktopHistory;
    if ((target?.historyOnly || action === "forkHistory") && !forkHistory)
      throw problem("这条会话只提供历史查看，可以在新会话中继续。", 409);
    if (
      (action === "move" || action === "create") &&
      projectId != null &&
      !this.projects.some((p) => p.projectId === projectId)
    )
      throw problem("项目不存在");
    const args: Row = target ? { hostId: "local", threadId } : {};
    if (this.desktop instanceof AppServerCodex && this.desktop.supportsCollaborationWrites)
      args.workProject = target?.projectId;
    const lock = target?.id || id;
    if (this.locks.has(lock)) throw problem("此会话有操作正在处理", 409);
    let tool = "";
    switch (action) {
      case "forkHistory":
        break;
      case "create":
      case "send": {
        const prompt = execute ? "请按刚才确认的计划执行。" : clean(body.prompt, 64001);
        if (!prompt || prompt.length > 64000)
          throw problem("请输入 1 至 64000 个字符");
        if (target?.archived) throw problem("会话已归档", 409);
        if (execute && target && active(target)) throw problem("请等当前任务完成后再执行计划", 409);
        const readable: string[] = [];
        args.prompt = attachmentPrompt(body.attachments, id, prompt, collaboration?.scope, readable);
        if (collaboration) args.collaboration = { cwd: scopedDirectory, signal: collaboration.signal, readable,
          created: (thread: string) => {
            db.prepare("UPDATE requests SET result=? WHERE id=?").run(JSON.stringify({
              threadId: thread, message: "等待 Codex 确认", expect,
            }), id);
          } };
        if (startingGoal) {
          if (collaboration || !(this.desktop instanceof AppServerCodex) || !this.desktop.modes.goals)
            throw problem("当前接入端不支持会话目标", 409);
          if (target && active(target)) throw problem("请等当前任务完成后再设置目标", 409);
          if (args.prompt.length > 4000) throw problem("目标和附件信息合计不能超过 4000 字");
          args.objective = args.prompt;
          args.mode = "goal";
        } else if (execute || body.mode !== undefined) {
          if (!(this.desktop instanceof AppServerCodex) || !this.desktop.modes.plan)
            throw problem("当前接入端不支持计划模式", 409);
          args.mode = execute ? "default" : body.mode;
          if (!["plan", "default"].includes(args.mode)) throw problem("无效会话模式");
          if (execute && (!uuid(body.planTurn) || id !== body.planTurn)) throw problem("计划轮次无效");
        }
        if (action === "create")
          args.target = projectId
            ? { type: "project", projectId, environment: { type: "local" } }
            : { type: "projectless" };
        tool = action === "create" ? "create_thread" : "send_message_to_thread";
        Object.assign(
          args,
          modelOverrides(body, modelCatalog, this.desktop.modelFields[tool]),
        );
        break;
      }
      case "answer":
      case "goalStart":
      case "goalPause":
      case "goalResume":
      case "goalClear":
        if (!(this.desktop instanceof AppServerCodex) || target?.archived)
          throw problem("当前会话不支持此操作", 409);
        if (action === "answer") {
          if (!uuid(body.token) || !body.answers || typeof body.answers !== "object") throw problem("回答格式无效");
          Object.assign(args, { token: body.token, answers: body.answers });
        } else {
          if (!this.desktop.modes.goals) throw problem("当前接入端不支持会话目标", 409);
          if (action === "goalStart") {
            args.objective = clean(body.objective, 4001);
            if (!args.objective || args.objective.length > 4000) throw problem("请输入 1 至 4000 字的目标");
          }
          if (action === "goalStart" || action === "goalResume") {
            if (body.tokenBudget != null && (!Number.isSafeInteger(body.tokenBudget) || body.tokenBudget <= 0))
              throw problem("Token 预算必须为正整数");
            args.tokenBudget = body.tokenBudget;
          }
        }
        break;
      case "rename":
        tool = "set_thread_title";
        delete args.hostId;
        args.title = clean(body.title, 160);
        if (!args.title) throw problem("标题不能为空");
        break;
      case "pin":
        if (typeof body.value !== "boolean") throw problem("无效置顶状态");
        tool = "move_thread_to_sidebar_section";
        args.source = "codex";
        args.sectionId = body.value ? "pinned" : null;
        break;
      case "move":
        tool = "move_thread_to_project";
        args.source = "codex";
        args.projectId = projectId ?? null;
        break;
      case "archive":
        if (typeof body.value !== "boolean") throw problem("无效归档状态");
        tool = "set_thread_archived";
        args.archived = body.value;
        break;
      case "delete":
        if (body.confirmTitle !== target?.title)
          throw problem("请核对要删除的会话标题");
        tool = "delete_thread";
        args.source = "codex";
        break;
      default:
        throw problem("未知操作");
    }
    if (!control && !forkHistory && !this.desktop.tools.has(tool))
      throw problem("当前桌面版本缺少 " + tool, 501);
    this.locks.add(lock);
    const expect: Row = {
      action: startingGoal ? "goalStart" : action,
      projectId: projectId ?? (this.desktop instanceof AppServerCodex && action === "create" ? this.desktop.defaultProjectId : null),
      value: body.value,
      title: args.title,
      promptHash: args.prompt ? digestText(args.prompt) : undefined,
      objectiveHash: args.objective ? digestText(args.objective) : undefined,
      started: Math.floor(Date.now() / 1000),
    };
    const save = async (state: string, data: Row) => {
      db.prepare("UPDATE requests SET status=?,result=? WHERE id=?").run(
        state,
        JSON.stringify({ ...data, expect }),
        id,
      );
      return { state, ...data };
    };
    try {
      if (action === "send") {
        const before = await this.desktop.call("read_thread", {
          threadId,
          hostId: "local",
          turnLimit: 1,
          itemLimit: 64,
          includeOutputs: false,
          maxOutputCharsPerItem: 0,
        });
        const recent = before.turns?.[0];
        expect.previous = recent?.id;
        if (recent?.status === "inProgress" && !execute) {
          if (startingGoal) throw problem("请等当前任务完成后再设置目标", 409);
          if (collaboration) throw problem("此会话有任务正在处理，请稍后发送", 409);
          expect.activeTurn = recent.id;
          expect.seenItems = (recent.items || []).map((item: Row) => item.id);
          if (this.desktop instanceof AppServerCodex) args.activeTurn = recent.id;
          delete args.model;
          delete args.thinking;
          delete args.mode;
        }
        if (execute && (expect.previous !== body.planTurn || before.turns[0].status !== "completed" ||
            !before.turns[0].items?.some((i: Row) => i.type === "plan")))
          throw problem("当前计划已变化，请刷新后再执行", 409);
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("INSERT INTO requests VALUES (?,?,?,?)").run(
          id,
          hash,
          "pending",
          JSON.stringify({ threadId, message: "桌面操作结果待核对", expect }),
        );
        if (collaboration) db.prepare("INSERT INTO collaboration_requests VALUES (?,?)").run(id, collaboration.scope);
        for (const fid of body.attachments || []) {
          if (
            !db
              .prepare("UPDATE uploads SET used=? WHERE id=? AND used IS NULL")
              .run(id, fid).changes
          )
            throw problem("附件已被使用");
        }
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      if (control && this.desktop instanceof AppServerCodex) {
        await this.desktop.updateControl(action, args);
        this.broadcast();
        return await save("confirmed", { threadId, message: "已同步" });
      }
      if (forkHistory) {
        const key = await forkHistory.fork(threadId);
        const confirmed = await save("confirmed", { threadId: key, message: "已创建新会话" });
        await this.sync(true);
        return confirmed;
      }
      if (startingGoal && action === "create") {
        args.onGoalThread = (key: string) => save("pending", { threadId: key, message: "等待桌面回读" });
      }
      const reply = await this.desktop.call(tool, args);
      if (startingGoal) {
        const result = await save("confirmed", { threadId: reply.threadId, message: "已同步" });
        this.broadcast();
        return result;
      }
      if (collaboration && reply?.turnId) {
        if (action === "create")
          db.prepare("INSERT OR IGNORE INTO collaboration_threads VALUES (?,?)").run(reply.threadId, scopeProject);
        return await save("confirmed", { threadId: reply.threadId, message: "已发送" });
      }
      if (expect.activeTurn) {
        const confirmed = await save("confirmed", { threadId, message: "已同步" });
        this.broadcast();
        return confirmed;
      }
      if (action === "archive" || action === "delete" || action === "rename") {
        this.archiveSnapshot = undefined;
        this.archivedThreads.delete(threadId);
      }
      const key = reply?.threadId || threadId;
      await save("pending", { threadId: key, message: "等待桌面回读" });
      await this.sync(true);
      return await this.receipt(id, collaboration?.scope);
    } catch (e) {
      if (!db.prepare("SELECT id FROM requests WHERE id=?").get(id)) throw e;
      const message = (e as Error).message;
      if (
        (collaboration && (e as any).statusCode === 409) ||
        ((control || startingGoal) && [400, 409, 501].includes((e as any).statusCode)) ||
        (expect.activeTurn && (e as any).statusCode === 409) ||
        (forkHistory && (e as any).statusCode === 409) ||
        ((e as any).statusCode === 409 &&
          /model|reasoning|thinking|模型|推理/i.test(message)) ||
        /cancelled|canceled|declined|denied|invalid arguments|取消|拒绝/i.test(
          message,
        )
      ) {
        if (expect.activeTurn || collaboration || startingGoal) db.prepare("UPDATE uploads SET used=NULL WHERE used=?").run(id);
        return save("rejected", { threadId, message });
      }
      const recorded = db.prepare("SELECT result FROM requests WHERE id=?").get(id);
      return save("pending", {
        threadId: JSON.parse(String(recorded?.result || "{}")).threadId || threadId,
        message: "请核对桌面结果：" + message,
      });
    } finally {
      this.locks.delete(lock);
    }
  }
  async receipt(id: string, scope?: string) {
    if (scope && !db.prepare("SELECT 1 FROM collaboration_requests WHERE id=? AND scope=?").get(id, scope))
      throw problem("未找到提交记录", 404);
    await this.importReceipt(id);
    const row = db
      .prepare("SELECT status,result FROM requests WHERE id=?")
      .get(id);
    if (!row) throw problem("未找到提交记录", 404);
    const data = JSON.parse(String(row.result)),
      { expect, ...visible } = data;
    if (row.status !== "pending" || !this.online || !expect)
      return { state: row.status, ...visible };
    let key = data.threadId,
      found = byId(this.threads, key);
    if (!found && uuid(key) && ["archive", "delete", "rename", "pin", "move"].includes(expect.action))
      found = await this.findArchived(key);
    const matches = async (t: Row) => {
      const history = expect.activeTurn ? await this.detail(t.id, undefined, undefined, expect.activeTurn, true) : await this.detail(t.id);
      return history.turns?.some(
        (turn) =>
          (turn.id === expect.activeTurn ||
            (turn.id !== expect.previous && Number(turn.startedAt) >= expect.started - 1)) &&
          turn.items.some(
            (i: Row) =>
              i.role === "user" && digestText(i.text) === expect.promptHash &&
              (turn.id !== expect.activeTurn || !expect.seenItems.includes(i.id)),
          ),
      );
    };
    let confirmed = false;
    switch (expect.action) {
      case "goalStart":
      case "goalPause":
      case "goalResume":
      case "goalClear": {
        if (!key || !(this.desktop instanceof AppServerCodex)) break;
        const state = await this.desktop.controls(key);
        if (!("goal" in state)) break;
        confirmed = expect.action === "goalClear" ? state.goal === null :
          expect.action === "goalStart" ? !!state.goal && digestText(state.goal.objective) === expect.objectiveHash :
          state.goal?.status === (expect.action === "goalPause" ? "paused" : "active");
        break;
      }
      case "create":
        if (!key && !scope) {
          const candidates = this.threads.filter(
            (t) =>
              Number(t.createdAt) >= expect.started - 1 &&
              t.projectId === expect.projectId,
          );
          const hits = [];
          for (const t of candidates) if (await matches(t)) hits.push(t);
          if (hits.length === 1) {
            found = hits[0];
            key = found.id;
          }
        }
        confirmed = !!found && (!scope || !!(await matches(found)));
        break;
      case "send":
        confirmed = !!found && !!(await matches(found));
        break;
      case "delete":
        confirmed = !found && this.lastFull >= expect.started * 1000;
        break;
      case "archive":
        confirmed = found?.archived === expect.value;
        break;
      case "pin":
        confirmed = !!found && found.pinned >= 0 === expect.value;
        break;
      case "rename":
        confirmed = found?.title === expect.title;
        break;
      case "move":
        confirmed = !!found && found.projectId === expect.projectId;
        break;
    }
    if (!confirmed) return { state: "pending", ...visible };
    if (scope && expect.action === "create" && found?.projectId === expect.projectId)
      db.prepare("INSERT OR IGNORE INTO collaboration_threads VALUES (?,?)").run(key, expect.projectId);
    const result = { threadId: key, message: "已同步" };
    db.prepare(
      "UPDATE requests SET status='confirmed',result=? WHERE id=?",
    ).run(JSON.stringify(result), id);
    return { state: "confirmed", ...result };
  }
}
