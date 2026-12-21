import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import type { SharedServer } from "../bridge/shared-server.ts";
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
// App Server keeps project records after their folders are removed. Avoid probing
// network shares on every sync and keep inaccessible paths on transient errors.
async function projectRoot(directory: string) {
  if (directory.startsWith("\\\\") || directory.startsWith("//")) return directory;
  try {
    return (await stat(directory)).isDirectory() ? directory : null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? null : directory;
  }
}
// During desktop migration some thread metadata still has a null projectId.
// Join only local assignments to this profile's registered App Server projects.
// Never change the real cwd or use these UI hints for scoped write permissions.
function desktopAssignments(projects: Map<string, string>) {
  const result = new Map<string, string>();
  const home = path.resolve(process.env.CODEX_HOME || path.join(homedir(), ".codex"));
  let state: DatabaseSync | undefined;
  try {
    state = new DatabaseSync(path.join(home, ".codex-global-state.sqlite"), { readOnly: true });
    const values = new Map(state.prepare(
      "SELECT key,value FROM settings WHERE scope='global' AND key IN ('thread-project-assignments','app-server-project-id-by-legacy-project-id-by-host')",
    ).all().map(row => [row.key, JSON.parse(String(row.value))]));
    const local = values.get("app-server-project-id-by-legacy-project-id-by-host")?.["local:" + home];
    if (!local) return result;
    for (const [thread, assignment] of Object.entries<Row>(values.get("thread-project-assignments") ?? {})) {
      const project = local[assignment?.projectId];
      if (assignment?.projectKind === "local" && projects.has(project)) result.set(thread, project);
    }
  } catch {
    // Older desktop versions and unavailable settings fall back to the working directory.
  } finally {
    state?.close();
  }
  return result;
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
  private local: AppServer;
  private shared?: SharedServer;
  constructor(shared?: SharedServer) {
    this.shared = shared;
    this.local = new AppServer(undefined, false, true, shared);
  }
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
  get sharesDesktop() { return !!this.shared; }
  pendingInputs(threadId: string) { return this.local.questions(threadId); }
  async controls(threadId: string) {
    const mode = getSetting("mode:" + threadId) === "plan" ? "plan" : "default";
    if (!this.modes.goals) return { mode };
    try {
      const { goal } = await this.request("thread/goal/get", { threadId });
      return { mode, goal: goal ?? null };
    } catch {
      return { mode, goalError: "暂时无法读取会话目标" };
    }
  }
  private async activateGoal(engine: AppServer, context: Row, args: Row, resume = false) {
    const threadId = context.thread.id;
    const current = await engine.call("thread/goal/get", { threadId });
    if (resume) {
      if (!current.goal || current.goal.status === "complete")
        throw problem("会话目标已变化，请刷新后查看", 409);
    } else if (current.goal) throw problem("这个会话已有目标，请刷新后查看", 409);

    // A goal set in Plan mode is persisted as active but never gets a turn.
    // Use the native mode returned on resume, even if Hub's cached mode differs.
    const mode = context.collaborationMode?.mode;
    const wasPlan = mode === "plan" || (!mode && getSetting("mode:" + threadId) === "plan");
    const busy = context.thread.status?.type === "active";
    if (busy && (!resume || current.goal.status !== "paused" || wasPlan))
      throw problem("请等当前任务完成后再设置目标", 409);
    if (wasPlan) {
      const model = context.model ?? context.collaborationMode?.settings?.model;
      if (!model) throw problem("无法退出计划模式，请先在桌面切回默认模式", 409);
      try {
        await engine.call("thread/settings/update", { threadId, collaborationMode: {
          mode: "default", settings: { model, reasoning_effort: args.thinking ?? context.reasoningEffort ?? null,
            developer_instructions: null },
        } });
      } catch {
        throw problem("无法退出计划模式，请先在桌面切回默认模式", 409);
      }
    }
    setSetting("mode:" + threadId, "default");
    // The goal schedules its own turn. Never also send turn/start. The next
    // read_thread snapshot verifies execution independently of this write receipt.
    await engine.call("thread/goal/set", {
      threadId, origin: "user", status: "active",
      ...(!resume ? { objective: args.objective } : {}),
      ...(args.tokenBudget != null ? { tokenBudget: args.tokenBudget } : {}),
    });
  }
  async updateControl(action: string, args: Row) {
    const { threadId } = args;
    if (action === "answer") {
      await this.local.answer(threadId, args.token, args.answers);
      return;
    }
    if (!this.modes.goals) throw problem("当前接入端不支持会话目标", 501);
    if (action === "goalStart" || action === "goalResume") {
      const context = await this.request("thread/resume", { threadId, excludeTurns: true });
      return this.activateGoal(this.local, context, args, action === "goalResume");
    }
    if (action === "goalClear") {
      await this.request("thread/goal/clear", { threadId, origin: "user" });
      return;
    }
    if (action !== "goalPause" || !(await this.request("thread/goal/get", { threadId })).goal)
      throw problem("会话目标已被清除", 409);
    await this.request("thread/goal/set", { threadId, origin: "user", status: "paused" });
  }
  private projects = new Map<string, string>();
  private assignments = new Map<string, string>();
  private nativeProjects?: Map<string, string>;
  private async desktopProjects() {
    const rows: Row[] = [];
    const next = new Map<string, string>();
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.request("project/list", { cursor, limit: 100 });
      const projects = await Promise.all(page.data.map(async (p: Row) => {
        const paths: string[] = p.roots.map((r: Row) => r.path)
          .filter((s: unknown) => typeof s === "string" && path.isAbsolute(s));
        const roots = (await Promise.all(paths.map(projectRoot))).filter((s): s is string => s !== null);
        return { p, roots };
      }));
      for (const { p, roots } of projects) {
        if (!roots.length || next.has(p.id)) continue;
        next.set(p.id, roots[0]);
        rows.push({ projectId: p.id, label: p.name || path.basename(roots[0]), path: roots[0],
          roots, projectKind: "local", hostId: "local" });
      }
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw problem("项目分页无效", 503);
      if (cursor) seen.add(cursor);
    } while (cursor);
    this.assignments = this.supportsCollaborationWrites ? new Map() : desktopAssignments(next);
    this.nativeProjects = next;
    return { projects: rows };
  }

  // A pinned thread may be older than every thread on the first page.
  private async desktopPins(filters: Row) {
    const sections = await this.request("threadSection/list", { limit: 100 });
    const pinned = sections.data.find((s: Row) => /^(pinned|置顶)$/i.test(s.name));
    if (!pinned) return [];
    const rows: Row[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.request("thread/list", { ...filters, sectionId: pinned.id, sortKey: "section_position",
        sortDirection: "asc", useStateDbOnly: true, cursor, limit: 100 });
      rows.push(...page.data.filter((t: Row) => t.section?.id === pinned.id).map((t: Row) => this.listed(t, page)));
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw problem("置顶分页无效", 503);
      if (cursor) seen.add(cursor);
    } while (cursor);
    return rows;
  }
  private listed(t: Row, page: Row) {
    return { ...this.thread(t), readState: readState(page.readStates?.[t.id]) };
  }
  private workspace = process.env.CODEX_WEB_WORKSPACE || path.join(homedir(), "CodexProjects");
  private collaborationRoot?: string;
  private launching = new Set<string>();
  private scoped = new Map<string, { engine: AppServer; timer: ReturnType<typeof setInterval> }>();
  get supportsCollaborationWrites() { return !!this.collaborationRoot && path.isAbsolute(this.collaborationRoot); }
  async collaborationDirectory(project: string) {
    if (!this.supportsCollaborationWrites) return;
    const source = (this.nativeProjects ?? this.projects).get(project);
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
  private workspaceId = this.project(this.workspace);
  get defaultProjectId() { return this.nativeProjects ? null : this.workspaceId; }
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
    return { id: raw.id, cwd: raw.cwd, projectId: this.nativeProjects
        ? raw.projectId ?? this.assignments.get(raw.id) ?? null : raw.cwd ? this.project(raw.cwd) : null,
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
        if (this.shared) {
          try { return await this.desktopProjects(); }
          catch (e) {
            if (!/unknown variant|method not found|not supported/i.test((e as Error).message)) throw e;
          }
        }
        return { projects: [...this.projects].map(([projectId, cwd]) => ({
          projectId, label: path.basename(cwd) || cwd, path: cwd, projectKind: "local", hostId: "local",
        })) };
      case "list_threads":
      case "list_archived_threads": {
        const archived = name === "list_archived_threads";
        const filters = { archived, sourceKinds: ["cli", "vscode", "exec", "appServer"],
          ...(this.shared ? { modelProviders: [], currentAccountOnly: true, sortKey: "updated_at" } : {}) };
        const [page, pinnedThreads] = await Promise.all([
          this.request("thread/list", { ...filters, cursor: args.cursor, limit: args.limit ?? 50 }),
          this.shared && !archived && args.mode !== "history" && !args.cursor
            ? this.desktopPins(filters).catch(() => undefined) : undefined,
        ]);
        if (this.shared && !archived) {
          for (const t of page.data) void this.local.joinActive(t);
        }
        const threads = page.data.map((t: Row) => this.listed(t, page));
        return { threads, nextCursor: page.nextCursor, ...(pinnedThreads ? { pinnedThreads } : {}) };
      }
      case "read_thread": {
        const engine = this.engineFor(args.threadId);
        const [meta, page] = await Promise.all([
          engine.call("thread/read", { threadId: args.threadId }),
          this.history(engine, args),
        ]);
        if (this.shared && engine === this.local) await engine.joinActive(meta.thread);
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
    const startingGoal = mode === "goal";
    if (startingGoal && !this.modes.goals) throw problem("当前接入端不支持会话目标", 409);
    if (!startingGoal && mode && !this.modes.plan) throw problem("当前 Codex 未提供计划模式", 409);
    if (startingGoal && args.thinking) guarded.config = { model_reasoning_effort: args.thinking };
    if (name === "create_thread") {
      const projectId = args.target?.projectId;
      const cwd = projectId ? (this.nativeProjects ?? this.projects).get(projectId) : this.workspace;
      if (!cwd) throw problem("项目不存在");
      if (args.collaboration?.signal.aborted) throw problem("共享权限已撤销", 409);
      context = await request("thread/start", { cwd, model, ...guarded,
        ...(projectId && this.nativeProjects?.has(projectId) ? { projectId } : {}) });
      threadId = context.thread.id;
    } else context = await request("thread/resume", { threadId, excludeTurns: !args.collaboration,
      ...(startingGoal && model ? { model } : {}), ...guarded });
    if (startingGoal) {
      await args.onGoalThread?.(threadId);
      await this.activateGoal(engine, context, args);
      return { threadId };
    }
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
