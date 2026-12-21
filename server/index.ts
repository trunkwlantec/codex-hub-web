import Fastify, { type FastifyReply } from "fastify";
import { randomBytes } from "node:crypto";
import { startSharedServer } from "../bridge/shared-server.ts";
import { AppServerCodex } from "./app-server-codex.ts";
import { DesktopApprovals } from "./desktop-approvals.ts";
import { DesktopHistory } from "./desktop-history.ts";
import multipart from "@fastify/multipart";
import serve from "@fastify/static";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, appendFileSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { connectDevice, codexTool } from "./connector.ts";
import { Hub } from "./hub.ts";
import { ClientUpdater, switchBusiness } from "./client-updater.ts";
import { createAuthorizer } from "./auth.ts";
import {
  upload,
  download,
  fileLimit,
  cleanUploads,
  imagePreview,
} from "./files.ts";
import { notifications, pushKey, subscribe, deliver } from "./notify.ts";
import { db, dataDir, problem, uuid } from "./store.ts";
import { projectPattern, wholeAgentScope } from "../shared/collaboration.ts";
import { sharedHistory } from "./share-history.ts";

if (process.platform !== "win32") throw Error("Codex 接入端仅支持 Windows。");
const packaged = process.env.CODEX_WEB_CONNECTOR === "1";
const codexEnabled = process.env.AIHUB_CODEX_ENABLED !== "0";
const port = packaged ? 0 : Number(process.env.PORT || 4317),
  publicOrigin = process.env.PUBLIC_ORIGIN || "";
const app = Fastify({ bodyLimit: 180000, logger: false });
const authorize = createAuthorizer(
  port,
  process.env.ALLOWED_LOGIN || "",
  publicOrigin,
);
async function launchShared() {
  const secret = process.env.CODEX_HUB_DESKTOP_KEY;
  delete process.env.CODEX_HUB_DESKTOP_KEY;
  if (!packaged || !codexEnabled || !secret || !process.env.CODEX_BIN ||
      new URL(JSON.parse(readFileSync(resolve(dataDir, "device.json"), "utf8").replace(/^\uFEFF/, "")).origin).protocol !== "https:")
    throw Error("共享模式需要 Windows 接入端和 HTTPS 绑定。");
  const server = await startSharedServer(process.env.CODEX_BIN, secret, () => {
    console.error("共享 App Server 意外退出，请重新连接。");
    process.exit(1);
  });
  process.stdout.write("@hub-desktop-port=" + server.port + "\n");
  return server;
}
const shared = process.env.CODEX_WEB_BACKEND === "shared" ? await launchShared() : undefined;
const appServer = shared || process.env.CODEX_WEB_BACKEND === "app-server"
  ? new AppServerCodex(shared) : undefined;
const history = !appServer && codexEnabled && process.env.CODEX_BIN
  ? new DesktopHistory() : undefined;
const hub = new Hub(appServer, history);
const localSecret = packaged ? randomBytes(32).toString("hex") : undefined;
let pendingChange: NodeJS.Timeout | undefined;
if (appServer) appServer.onChange(() => {
  if (!pendingChange) pendingChange = setTimeout(() => {
    pendingChange = undefined;
    void hub.sync();
  }, 350);
});
let healthLog = "";
let reportedOnline: boolean | undefined;
hub.on("change", ({ online, error }) => {
  if (packaged && reportedOnline !== online) {
    reportedOnline = online;
    console.log(online ? "本机 Codex 已就绪。" : "本机 Codex 暂未就绪，正在等待连接。");
  }
  const line = online ? "Desktop connected" : "Desktop unavailable: " + error;
  if (line === healthLog) return;
  healthLog = line;
  try {
    appendFileSync(
      resolve(dataDir, "desktop.log"),
      new Date().toISOString() + " " + line + "\n",
    );
  } catch {
    /* Keep serving if diagnostics cannot be written. */
  }
});
hub.setMaxListeners(100);
app.addHook("onRequest", async (req, reply) => {
  if (localSecret ? req.headers["x-local-connector"] !== localSecret : !(await authorize(req.raw))) {
    return reply.code(403).send({ error: "当前来源或账号未获准访问" });
  }
  reply
    .header("Referrer-Policy", "no-referrer")
    .header("X-Content-Type-Options", "nosniff")
    .header("X-Frame-Options", "DENY");
  reply.header(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
  );
  if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
});
app.setErrorHandler((e: any, _req, reply) =>
  reply.code(e.statusCode || 500).send({ error: e.message || "请求失败" }),
);
await app.register(multipart, {
  limits: { files: 1, parts: 1, fileSize: fileLimit },
});
app.get("/api/status", () => hub.status());
app.get("/api/usage", () => hub.usage());
app.get("/api/projects", () => ({ projects: hub.projects }));
app.get("/api/models", async () => ({
  models: await hub.models(),
  fields: hub.desktop.modelFields,
}));
app.get<{
  Querystring: { cursor?: string; archived?: string; limit?: string };
}>("/api/threads", async (req) => {
  const archived = req.query.archived === "true";
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(req.query.limit)) || 50));
  if (archived) return hub.archivePage(limit, req.query.cursor);
  const list = hub.threads;
  const cursor = req.query.cursor;
  const start = cursor ? list.findIndex((t) => t.id === cursor) + 1 : 0;
  if (cursor && !start) throw problem("列表已更新，请从首页重新读取", 409);
  const threads = list.slice(start, start + limit);
  return {
    threads,
    nextCursor: start + limit < list.length ? threads.at(-1)?.id : null,
  };
});
app.get<{
  Params: { id: string };
  Querystring: { cursor?: string; itemCursor?: string; latest?: string; view?: string };
}>("/api/threads/:id", (req) =>
  hub.detail(req.params.id, req.query.cursor, req.query.itemCursor, req.query.latest, req.query.view === "recent"),
);
app.post("/api/actions", (req) => hub.write(req.body as any));
app.post<{ Params: { id: string }; Body: { revision?: string } }>("/api/read-state/:id", { bodyLimit: 1024 },
  req => hub.markRead(req.params.id, req.body?.revision));
app.get<{ Params: { thread: string } }>("/api/approvals/:thread", req => {
  const { thread } = req.params;
  const approvals = appServer ?? hub.desktopApprovals;
  if (!approvals || !codexEnabled || !uuid(thread)) throw problem("网页审批不可用", 404);
  return { approvals: approvals.approvals(thread) };
});
app.post<{ Params: { thread: string }; Body: { token?: unknown; decision?: unknown } }>("/api/approvals/:thread", { bodyLimit: 4096 }, async req => {
  const { thread } = req.params;
  const approvals = appServer ?? hub.desktopApprovals;
  if (!approvals || !codexEnabled || !uuid(thread)) throw problem("网页审批不可用", 404);
  const { token, decision } = req.body ?? {};
  if (!uuid(token) || (decision !== "accept" && decision !== "decline" && decision !== "cancel")) throw problem("审批请求无效");
  await approvals.decideApproval(thread, token, decision);
  return { ok: true };
});
app.get<{ Params: { id: string; turn: string } }>(
  "/api/threads/:id/turns/:turn/changes",
  (req) => hub.turnChanges(req.params.id, req.params.turn),
);
app.get<{ Params: { id: string } }>("/api/actions/:id", (req) =>
  hub.receipt(req.params.id),
);
app.post("/api/uploads", async (req) => {
  const part = await req.file();
  if (!part) throw problem("请先选择文件");
  return upload(part.filename, await part.toBuffer());
});
async function sendDownload(reply: FastifyReply, id: string, thread?: string) {
  const { name, stream } = await download(id, thread);
  return reply
    .type("application/octet-stream")
    .header(
      "Content-Disposition",
      "attachment; filename*=UTF-8''" + encodeURIComponent(name),
    )
    .send(stream);
}
async function sendPreview(reply: FastifyReply, id: string, thread?: string) {
  const { mime, stream } = await imagePreview(id, thread);
  return reply.type(mime).send(stream);
}
app.get<{ Params: { id: string } }>("/api/files/:id", (req, reply) => sendDownload(reply, req.params.id));
app.get<{ Params: { id: string } }>("/api/previews/:id", (req, reply) => sendPreview(reply, req.params.id));
app.get<{ Params: { id: string } }>("/api/threads/:id/share", async req => {
  const thread = await hub.target(req.params.id);
  return { title: thread.title || "未命名会话", canSend: !thread.archived && !thread.historyOnly };
});
app.get<{ Params: { id: string }; Querystring: { cursor?: string; itemCursor?: string; latest?: string } }>(
  "/api/threads/:id/share/history", req => sharedHistory(hub, req.params.id, req.query),
);
app.get<{ Params: { thread: string; kind: string; id: string } }>("/api/threads/:thread/share/:kind/:id", async (req, reply) => {
  const { thread, kind, id } = req.params;
  if (!/^[a-f0-9]{64}$/.test(id) || !["files", "previews"].includes(kind)) throw problem("文件不存在", 404);
  await hub.target(thread);
  return kind === "files" ? sendDownload(reply, id, thread) : sendPreview(reply, id, thread);
});
if (packaged) await app.register(async routes => {
  function project(id: string) {
    const value = projectPattern.test(id) && hub.projects.find(row => row.projectId === id);
    if (!value) throw problem("项目不存在", 404);
    return value;
  }
  function scope(grant: string, target: string) {
    if (!uuid(grant) || !(target === "new" || uuid(target))) throw problem("共享范围无效", 404);
    return grant + ":" + target;
  }
  const published = db.prepare("SELECT 1 FROM collaboration_threads WHERE project=? AND thread=?");
  async function sharedThread(projectId: string, threadId: string) {
    if (projectId === wholeAgentScope) return hub.target(threadId);
    if (!published.get(projectId, threadId)) throw problem("该会话没有对项目成员开放", 404);
    const row = await hub.target(threadId);
    if (row.projectId !== projectId || row.archived) throw problem("该会话不在共享项目内", 404);
    return row;
  }
  routes.get("/api/collab/projects", async () => ({ projects: await Promise.all(hub.projects
    .filter(row => projectPattern.test(row.projectId))
    .map(async row => ({ id: row.projectId, label: row.label || "未命名项目",
      canOperate: !!(await appServer?.collaborationDirectory(row.projectId)) }))) }));
  routes.get<{ Params: { thread: string } }>("/api/collab/thread/:thread", async req => {
    const row = await hub.target(req.params.thread);
    return { canOperate: !row.historyOnly && !row.archived && !!(await appServer?.collaborationDirectory(row.projectId)) };
  });
  routes.get<{ Params: { project: string; view: string }; Querystring: { archived?: string; cursor?: string } }>("/api/collab/projects/:project/:view", async req => {
    const { project: id, view } = req.params;
    if (id === wholeAgentScope && view === "threads") {
      const { archived, cursor } = req.query;
      if (archived === "1") {
        if (cursor !== undefined && (typeof cursor !== "string" || cursor.length > 2048)) throw problem("无效的归档分页参数");
        const page = await hub.archivePage(60, cursor);
        return { threads: page.threads.map(row => ({ id: row.id, title: row.title || "未命名会话" })), nextCursor: page.nextCursor };
      }
      return { threads: hub.threads.filter(row => !row.archived)
        .map(row => ({ id: row.id, title: row.title || "未命名会话" })) };
    }
    project(id);
    const threads = hub.threads.filter(row => row.projectId === id && !row.archived)
      .map(row => ({ id: row.id, title: row.title || "未命名会话", shared: !!published.get(id, row.id) }));
    if (view === "catalog") return { threads };
    if (view === "threads") return { threads: threads.filter(row => row.shared) };
    throw problem("项目不存在", 404);
  });
  routes.post<{ Body: { project: string; thread: string; visible: boolean } }>("/api/collab/visibility", async req => {
    const { project: id, thread, visible } = req.body;
    project(id);
    const row = await hub.target(thread);
    if (row.projectId !== id || row.archived || typeof visible !== "boolean") throw problem("该会话不在共享项目内", 404);
    if (visible) db.prepare("INSERT INTO collaboration_threads VALUES (?,?) ON CONFLICT(thread) DO UPDATE SET project=excluded.project").run(thread, id);
    else db.prepare("DELETE FROM collaboration_threads WHERE thread=? AND project=?").run(thread, id);
    return { ok: true };
  });
  routes.get<{ Params: { project: string; thread: string; "*": string }; Querystring: { cursor?: string; itemCursor?: string; latest?: string } }>(
    "/api/collab/projects/:project/thread/:thread/*", async (req, reply) => {
      const { project: id, thread } = req.params;
      await sharedThread(id, thread);
      const part = req.params["*"];
      if (part === "history") return sharedHistory(hub, thread, req.query);
      const file = /^(files|previews)\/([a-f0-9]{64})$/.exec(part);
      if (!file) throw problem("文件不存在", 404);
      return file[1] === "files" ? sendDownload(reply, file[2], thread) : sendPreview(reply, file[2], thread);
    });
  routes.post<{ Body: { id: string; grant: string; thread?: string; project?: string; prompt: string; attachments?: string[] } }>(
    "/api/collab/write", async (req, reply) => {
      const { id, grant, thread, project: requestedProject, prompt, attachments } = req.body;
      const projectId = requestedProject === wholeAgentScope && thread ? undefined : requestedProject;
      const key = scope(grant, thread || "new");
      if (!thread && !projectId) throw problem("请先选择共享项目");
      if (!thread && projectId) project(projectId);
      const life = new AbortController();
      const stop = () => life.abort();
      reply.raw.once("close", stop);
      try {
        if (thread && requestedProject) {
          const target = await sharedThread(requestedProject, thread);
          if (target.archived) throw problem("已归档会话只能查看", 403);
        }
        if (reply.raw.destroyed || life.signal.aborted) throw problem("共享请求已取消", 409);
        return await hub.write({ id, action: thread ? "send" : "create", threadId: thread,
          ...(thread ? {} : { projectId }), prompt, attachments }, { scope: key, project: projectId, signal: life.signal });
      } finally { reply.raw.off("close", stop); }
    });
  routes.get<{ Params: { grant: string; target: string; id: string } }>("/api/collab/receipt/:grant/:target/:id", req => {
    const { grant, target, id } = req.params;
    return hub.receipt(id, scope(grant, target));
  });
  routes.post<{ Params: { grant: string; target: string } }>("/api/collab/uploads/:grant/:target", async req => {
    if (!appServer?.supportsCollaborationWrites) throw problem("接入端未开放协作写入", 403);
    const key = scope(req.params.grant, req.params.target);
    const part = await req.file();
    if (!part) throw problem("请先选择文件");
    return upload(part.filename, await part.toBuffer(), key);
  });
});
app.get("/api/notifications", () => {
  const threads = new Map(hub.threads.map(t => [t.id, t]));
  return {
    events: notifications().map(event => {
      const t = threads.get(event.thread);
      return { ...event, title: t?.title?.slice(0, 72),
        count: event.state === "等待输入" ? hub.questionCounts.get(String(event.thread)) : undefined };
    }),
    publicKey: pushKey,
  };
});
app.post("/api/subscriptions", async (req) => {
  subscribe(req.body);
  return { ok: true };
});
app.get("/api/events", async (_req, reply) => {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = () =>
    res.write("data: " + JSON.stringify(hub.status()) + "\n\n");
  send();
  const timer = setInterval(() => res.write(": ping\n\n"), 15000);
  hub.on("change", send);
  res.once("close", () => {
    clearInterval(timer);
    hub.off("change", send);
  });
});
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
if (!packaged && existsSync(resolve(dist, "index.html")))
  await app.register(serve, { root: dist });
const host = "127.0.0.1";
await app.listen({ port, host });
if (!packaged) console.log("Codex Hub listening on " + host + ":" + port);
const binding = resolve(dataDir, "device.json");
let connector: ReturnType<typeof connectDevice> | undefined;
let updater: ClientUpdater | undefined;
const localPort = (app.server.address() as import("node:net").AddressInfo).port;
const tools = {
  codex: codexTool(localPort, () => hub.status(), localSecret),
};
if (existsSync(binding)) {
  try {
    const config = JSON.parse(
      readFileSync(binding, "utf8").replace(/^\uFEFF/, ""),
    );
    const trustFile = new URL("../update-trust.json", import.meta.url);
    if (appServer && localSecret && existsSync(trustFile) && config.origin.startsWith("https://")) {
      const trust = JSON.parse(readFileSync(trustFile,"utf8"));
      if (trust.origin === config.origin) {
        updater = new ClientUpdater(trust, config, dataDir,
          () => !!connector?.idle() && hub.updatingSafe,
          candidate => switchBusiness(candidate, hub, appServer, tools, localPort, localSecret),
          version => connector?.reportVersion(version));
        await updater.restore();
      }
    }
    connector = connectDevice(config, tools, packaged ? console.log : undefined, updater?.version,
      () => void updater?.check());
    if (updater) {
      updater.start();
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", chunk => {
        if (String(chunk).trim() === "check-update") void updater?.check();
      });
    }
    if (packaged && codexEnabled && !appServer && new URL(config.origin).protocol === "https:") {
      hub.desktopApprovals = new DesktopApprovals({
        root: resolve(dataDir, "web-approval"), device: config.id, origin: config.origin,
        connected: () => hub.online && !!connector?.connectionStatus().connected,
        current: (thread, turn) => hub.currentDesktopTurn(thread, turn),
        changed: (thread, turn, added) => hub.approvalChanged(thread, turn, added),
      });
    }
  } catch {
    if (packaged) throw Error("Codex 绑定配置无效，请重新运行接入程序。");
    console.error("Codex 绑定配置无效，请重新运行客户端接入程序。");
  }
}
if (connector) hub.on("change", connector.announce);
function writeClientStatus() {
  if (!packaged) return;
  const file = resolve(dataDir, "client-status.json");
  const temp = file + "." + process.pid + ".tmp";
  try {
    const localIssue = tools.codex.status().error || "";
    writeFileSync(temp, JSON.stringify({ ...connector?.connectionStatus(), codex: hub.online, desktopAttached: shared?.attached,
      businessVersion: updater?.version, updateState: updater?.status, latestVersion: updater?.latest, localIssue, pid: process.pid }));
    renameSync(temp, file);
  } catch { /* The next heartbeat retries if a reader temporarily locks the file. */ }
}
writeClientStatus();
const statusTimer = packaged ? setInterval(writeClientStatus, 2000) : undefined;
if (codexEnabled) void hub.sync();
const poll = setInterval(() => {
  if (codexEnabled) void hub.sync();
}, 5000);
const push = setInterval(() => void deliver().catch(console.error), 30000);
const cleanup = setInterval(
  () => void cleanUploads().catch(()=>{}),
  3600000,
);
async function close() {
  clearTimeout(pendingChange);
  hub.desktopApprovals?.close();
  updater?.stop();
  process.stdin.pause();
  connector?.close();
  appServer?.close();
  shared?.close();
  history?.close();
  clearInterval(poll);
  clearInterval(statusTimer);
  clearInterval(cleanup);
  clearInterval(push);
  await app.close();
  db.close();
}
process.on("SIGINT", () => void close());
process.on("SIGTERM", () => void close());

if (process.send) process.once("disconnect", () => void close());
