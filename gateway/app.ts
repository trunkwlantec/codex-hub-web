import Fastify from "fastify";
import type { FastifyReply, FastifyRequest } from "fastify";
import serve from "@fastify/static";
import { existsSync, createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { unzipSync, zipSync } from "fflate";
import { windowsPackage, clientVersion } from "../shared/client-packages.ts";
import { lt } from "semver";
import { fileURLToPath } from "node:url";
import { isLanAddress, isLoopback } from "../shared/portal-origin.ts";
import { Relay } from "./relay.ts";
import { sharedCommand, threadControls } from "./thread-controls.ts";
import { Store, sessionAge, fault, type SessionWriteMode } from "./store.ts";
import { gatewayOrigin, idPattern } from "../shared/link.ts";
import { isToolId, toolLabels, type ToolId } from "../shared/tools.ts";
import type { Detail } from "../src/api.ts";
import { codexAttention } from "../shared/codex-attention.ts";
import { codexApprovalCapability } from "../shared/codex-approval.ts";
import { collaborationCapability, fullAgentScope, projectPattern, scopedWritesCapability,
  sharedThreadId, wholeAgentCapability, wholeAgentScope, type ShareRole } from "../shared/collaboration.ts";

import { PortalPush, type PushTransport } from "./push.ts";

export async function portal(options: { directory: string; origin: string; pushTransport?: PushTransport }) {
  const origin = gatewayOrigin(options.origin),
    secure = origin.startsWith("https:");
  const store = new Store(options.directory);
  const app = Fastify({
    logger: false,
    bodyLimit: 8192,
    exposeHeadRoutes: false,
  });
  const target = new URL(origin);
  const lanOnly = !secure && process.env.PORTAL_ALLOW_PUBLIC_HTTP !== "1";
  // Apply the same boundary before HTTP authentication and WebSocket upgrades.
  const acceptsPeer = (address?: string) => {
    if (!lanOnly) return true;
    const ip = (address || "").replace(/^::ffff:/i, "");
    return isLoopback(ip) || (isLanAddress(target.hostname) && isLanAddress(ip));
  };
  const relay = new Relay(app, store, options.directory, acceptsPeer);
  const push = new PortalPush(store, relay, origin, options.pushTransport);
  const cookieName = secure ? "__Host-portal" : "portal";
  const token = (req: FastifyRequest) =>
    (req.headers.cookie || "")
      .split(/;\s*/)
      .find((c) => c.startsWith(cookieName + "="))
      ?.slice(cookieName.length + 1) || "";
  const user = (req: FastifyRequest) => {
    const account = store.user(token(req));
    if (!account) throw fault(401, "请先登录");
    return account;
  };
  const cookie = (value: string, age: number) =>
    cookieName +
    "=" +
    value +
    "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
    age +
    (secure ? "; Secure" : "");
  const member = (req: FastifyRequest) => {
    const account = user(req);
    if (account.admin) throw fault(403, "请使用普通用户账号访问 Codex");
    return account;
  };
  const admin = (req: FastifyRequest) => {
    if (!user(req).admin) throw fault(403, "需要管理员权限");
  };
  const sharedRequests = new Set<{ allowed: () => boolean; stop: AbortController }>();
  function cancelRevokedShares() {
    for (const entry of sharedRequests) if (!entry.allowed()) entry.stop.abort();
  }
  async function tracked<T>(req: FastifyRequest, reply: FastifyReply, recipient: string,
    allowed: () => boolean, run: (signal: AbortSignal) => Promise<T>) {
    const session = token(req);
    const stop = new AbortController();
    const request = { allowed: () => store.user(session)?.id === recipient && allowed(), stop };
    if (!request.allowed()) throw fault(404, "共享已取消或不存在");
    sharedRequests.add(request);
    const disconnect = () => stop.abort();
    reply.raw.once("close", disconnect);
    try { return await run(stop.signal); }
    finally { reply.raw.off("close", disconnect); sharedRequests.delete(request); }
  }
  function sharePeer(device: string) {
    const peer = relay.peers.get(device);
    if (!peer) throw fault(503, "智能体离线");
    if (!peer.tools.codex?.tools.includes("web_codex_shares"))
      throw fault(503, "请在原主机更新 Codex 接入端");
    return peer;
  }
  function collaborationPeer(device: string, write = false, tool: ToolId = "codex") {
    const peer = sharePeer(device);
    if (!peer.tools.codex?.tools.includes(collaborationCapability)) throw fault(503, "请在原主机更新 Codex 接入端");
    if (write && !peer.tools.codex.tools.includes(scopedWritesCapability)) throw fault(403, "这台智能体未开启隔离的协作写入");
    return peer;
  }
  function wholeAgentPeer(device: string, write: boolean, tool: ToolId) {
    const peer = collaborationPeer(device, write, tool);
    if (!peer.tools[tool]?.tools.includes(wholeAgentCapability))
      throw fault(503, "请在原主机更新 " + toolLabels[tool] + " 接入端以共享整个 Codex 工作台");
    return peer;
  }
  function roleOf(value: unknown): ShareRole {
    if (value === undefined || value === "read") return "read";
    if (value === "operate") return value;
    throw fault(400, "共享权限无效");
  }
  const rates = new Map<string, { until: number; count: number }>();
  function throttle(key: string, limit: number) {
    const now = Date.now(),
      prev = rates.get(key);
    if (prev && prev.until > now) {
      if (++prev.count > limit) throw fault(429, "尝试次数过多，请稍后再试");
    } else rates.set(key, { until: now + 600_000, count: 1 });
  }
  const cleanup = setInterval(() => {
    for (const [k, v] of rates) if (v.until <= Date.now()) rates.delete(k);
  }, 600_000);
  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("X-Frame-Options", "DENY")
      .header("Referrer-Policy", "no-referrer")
      .header(
        "Content-Security-Policy",
        "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'" +
          "; frame-src https:" + (secure ? "" : " http:"),
      );
    if (req.url !== "/healthz" && !acceptsPeer(req.raw.socket.remoteAddress))
      throw fault(403, "HTTP 仅允许本机或局域网访问");
    if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    if (
      req.method !== "GET" &&
      req.url.startsWith("/api/") &&
      req.url !== "/api/enroll" &&
      (req.headers["x-codex-web"] !== "1" ||
        (req.headers.origin !== undefined && req.headers.origin !== origin))
    )
      throw fault(403, "请求来源无效");
  });
  app.setErrorHandler((err: any, _req, reply) =>
    reply.code(err.statusCode || 500).send({
      error:
        (err.statusCode && err.statusCode < 500) || err.statusCode === 503
          ? err.message
          : "服务暂时不可用",
    }),
  );
  app.get("/healthz", () => ({ ok: true }));
  app.get("/api/session", (req) => user(req));
  app.get("/api/push", req => { member(req); return push.info(token(req)); });
  app.post("/api/push", req => {
    throttle("push:" + member(req).id, 120);
    return push.save(token(req), req.body);
  });
  app.post("/api/push/test", req => {
    throttle("push-test:" + member(req).id, 8);
    return push.test(token(req));
  });
  app.post("/api/push/focus", req => {
    member(req);
    return push.focus(token(req), req.body);
  });
  app.post<{ Body: { name: string; password: string } }>(
    "/api/login",
    async (req, reply) => {
      const name = req.body?.name;
      throttle("login:" + String(name).toLowerCase(), 30);
      throttle("peer:" + req.ip, 300);
      const result = await store.login(name, req.body?.password);
      reply.header("Set-Cookie", cookie(result.token, sessionAge / 1000));
      return result.user;
    },
  );
  app.post("/api/logout", (req, reply) => {
    store.logout(token(req));
    cancelRevokedShares();
    return reply.header("Set-Cookie", cookie("", 0)).send({ ok: true });
  });
  app.post<{ Body: { currentPassword: string; newPassword: string } }>("/api/account/password", async req => {
    const account = user(req);
    throttle("change-password:" + account.id, 30);
    await store.changePassword(account.id, token(req), req.body?.currentPassword, req.body?.newPassword);
    cancelRevokedShares();
    return { ok: true };
  });
  app.get("/api/users", (req) => {
    admin(req);
    const onlineDeviceIds: string[] = [];
    for (const [id, peer] of relay.peers) {
      if (!peer.upgradeRequired && peer.ws.readyState === peer.ws.OPEN &&
          Object.values(peer.tools).some(tool => tool.online))
        onlineDeviceIds.push(id);
    }
    return { users: store.listUsers(onlineDeviceIds) };
  });
  app.post<{ Body: { name: string; password: string } }>(
    "/api/users",
    async (req) => {
      admin(req);
      return store.createUser(req.body?.name, req.body?.password);
    },
  );
  app.post<{Params:{id:string}; Body:{password:string}}>("/api/users/:id/reset-password",async req=>{
    admin(req);
    await store.resetPassword(req.params.id,req.body?.password);
    cancelRevokedShares();
    return {ok:true};
  });
  app.post<{Params:{id:string}}>("/api/users/:id/delete",async req=>{
    admin(req);
    const ids=store.deleteUser(req.params.id);
    cancelRevokedShares();
    await Promise.all(ids.map(id=>relay.forget(id)));
    return {ok:true};
  });
  app.post("/api/codes", (req) => {
    const u = member(req);
    throttle("codes:" + u.id, 60);
    return store.issue(u.id);
  });
  app.post<{ Body: { code: string; name: string; tool?: unknown; platform?: unknown } }>("/api/enroll", (req) => {
    throttle("enroll:" + req.ip, 300);
    const token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization || "")?.[1];
    const tool = req.body?.tool;
    if (req.body?.platform !== undefined && req.body.platform !== "win32") throw fault(400, "接入端仅支持 Windows");
    if (!isToolId(tool)) throw fault(400, "不支持该接入工具");
    return store.enroll(req.body?.code, req.body?.name, token, tool);
  });
  const receivedAgents = (recipient: string) => store.incomingAgents(recipient).map(row => {
    const peer = relay.peers.get(String(row.device));
    const tool = isToolId(row.tool) ? row.tool : "codex";
    const full = row.project === fullAgentScope;
    return { ...row, role: full ? "operate" : row.role, connected: !!peer?.tools[tool], online: !!peer?.tools[tool]?.online,
      canOperate: full || (tool === "codex" && !!peer?.tools.codex?.tools.includes(scopedWritesCapability)) };
  });
  app.get("/api/devices", (req) => {
    const { id } = member(req);
    store.touchSession(token(req));
    return {
      latestClientVersion: clientVersion,
      ...store.tabPreferences(id),
      websites: store.websites(id),
      sharedAgents: receivedAgents(id),
      devices: store.devices(id).map(({ toolIds, ...d }) => {
        const peer = relay.peers.get(d.id);
        const tools = (toolIds === null ? ["codex"] : toolIds.split(",")).filter(isToolId);
        return {
          ...d,
          updateAvailable: typeof d.clientVersion === "string" && lt(d.clientVersion, clientVersion),
          connected: !!peer,
          upgradeRequired: !!peer?.upgradeRequired,
          tools,
          toolReady: Object.fromEntries(tools.map(tool => [tool, !!peer?.tools[tool]?.online])),
          ready: tools.some(tool => peer?.tools[tool]?.online),
        };
      }),
    };
  });
  function saveWebsite(req: FastifyRequest, id?: string) {
    const account = member(req);
    const { title, url } = (req.body ?? {}) as { title?: unknown; url?: unknown };
    if (typeof title !== "string" || !title.trim() || title.trim().length > 64)
      throw fault(400, "标题须为 1 至 64 个字符");
    if (typeof url !== "string" || !url.trim() || url.length > 2048 || /[\x00-\x1f\\]/.test(url))
      throw fault(400, "请输入有效的网址");
    const input = url.trim();
    const hostPort = /^(?:localhost|[\w.-]+\.[\w-]+):\d+(?:[/?#]|$)/i.test(input);
    const explicit = /^[a-z][\w+.-]*:/i.test(input) && !hostPort;
    const address = URL.parse(explicit ? input : "https://" + input);
    if (!address || !/^https?:$/.test(address.protocol) || !address.hostname || address.username || address.password ||
      address.href.length > 2048 || input.startsWith("/") || (explicit && !/^https?:\/\/[^/]/i.test(input)))
      throw fault(400, "仅支持不含账号密码的 HTTP 或 HTTPS 网址");
    if (address.origin === origin) throw fault(400, "不能添加 Codex Hub 自身的地址");
    return store.saveWebsite(account.id, id, title.trim(), address.href);
  }
  app.post("/api/account/websites", req => saveWebsite(req));
  app.post<{ Params: { id: string } }>("/api/account/websites/:id", req => saveWebsite(req, req.params.id));
  app.post<{ Params: { id: string } }>("/api/account/websites/:id/remove", req => {
    store.removeWebsite(member(req).id, req.params.id);
    return { ok: true };
  });
  app.post<{ Body: { order?: unknown; hiddenTabs?: unknown } }>("/api/account/tab-order", req => {
    const account = member(req), order = req.body?.order, hidden = req.body?.hiddenTabs;
    const sites = new Set(store.websites(account.id).map(site => "web:" + site.id));
    if (!Array.isArray(order) || order.length > 161 || new Set(order).size !== order.length ||
      !order.every(key => typeof key === "string" && (key === "inbox" || sites.has(key) || /^(?:[a-f\d-]{36}:codex|shared:[a-f\d-]{36})$/i.test(key))) ||
      (hidden !== undefined && (!Array.isArray(hidden) || hidden.length > order.length ||
        new Set(hidden).size !== hidden.length || !hidden.every(key => order.includes(key)))))
      throw fault(400, "标签顺序无效");
    store.saveTabOrder(account.id, order, hidden);
    return { ok: true };
  });
  app.post<{ Params: { id: string }; Body: { name: string } }>(
    "/api/devices/:id/rename",
    (req) => {
      store.rename(member(req).id, req.params.id, req.body?.name);
      return { ok: true };
    },
  );
  app.post<{ Params: { id: string } }>("/api/devices/:id/revoke", async (req) => {
    store.revoke(member(req).id, req.params.id);
    cancelRevokedShares();
    await relay.forget(req.params.id);
    return { ok: true };
  });
  type ShareTarget = { device: string; thread: string };
  function shareTarget(req: FastifyRequest<{ Params: ShareTarget }>) {
    const account = member(req);
    const { device, thread } = req.params;
    if (!idPattern.test(device) || !idPattern.test(thread)) throw fault(404, "会话不存在");
    return { account, device, thread };
  }
  const ownerShares = "/api/codex-shares/:device/:thread";
  app.get<{ Params: ShareTarget }>(ownerShares, req => {
    const { account, device, thread } = shareTarget(req);
    return { recipients: store.shareRecipients(account.id, device, thread) };
  });
  function sessionWriteMode(value: unknown): SessionWriteMode {
    if (value === undefined || value === "scoped") return "scoped";
    if (value === "thread") return value;
    throw fault(400, "会话操作方式无效");
  }
  async function checkThreadWrite(device: string, thread: string, role: ShareRole, mode: SessionWriteMode, info?: { canSend?: boolean }) {
    if (role === "read") return;
    if (mode === "thread") {
      const peer = sharePeer(device);
      if (!peer.tools.codex?.online) throw fault(503, "原智能体的 Codex 未就绪");
      const supported = (info ?? await relay.readShareInfo(peer, thread)).canSend;
      if (supported === true) return;
      if (supported === undefined) {
        // Older connectors expose the same metadata in the normal conversation response.
        const { thread: row } = await relay.toolJson<{ thread?: { id: string; archived?: boolean; historyOnly?: boolean } }>(
          peer, "threads/" + thread + "?view=recent");
        if (row?.id === thread && !row.archived && !row.historyOnly) return;
      }
      throw fault(409, "该会话只支持查看历史");
    }
    const state = await relay.collaboration<{ canOperate: boolean }>(collaborationPeer(device, true), "thread/" + thread);
    if (!state.canOperate) throw fault(403, "该会话所在项目未开放协作写入");
  }
  app.get<{ Params: ShareTarget; Querystring: { writeMode?: unknown } }>(ownerShares + "/access", async req => {
    const { account, device, thread } = shareTarget(req);
    store.owned(account.id, device);
    const mode = sessionWriteMode(req.query.writeMode);
    return { canOperate: await checkThreadWrite(device, thread, "operate", mode).then(() => true, () => false) };
  });
  app.post<{ Params: ShareTarget; Body: { username?: unknown; role?: unknown; writeMode?: unknown } }>(ownerShares, async req => {
    const { account, device, thread } = shareTarget(req);
    store.owned(account.id, device);
    throttle("codex-share:" + account.id, 60);
    const recipient = store.recipient(account.id, req.body?.username);
    const role = roleOf(req.body?.role);
    const mode = sessionWriteMode(req.body?.writeMode);
    if (store.shareRecipients(account.id, device, thread).some(row => row.name === recipient.name))
      throw fault(409, "已共享给该用户");
    const info = await relay.readShareInfo(sharePeer(device), thread);
    await checkThreadWrite(device, thread, role, mode, info);
    if (member(req).id !== account.id) throw fault(401, "请重新登录");
    return store.share(account.id, device, thread, recipient, info.title, role, mode);
  });
  app.post<{ Params: ShareTarget & { id: string }; Body: { role?: unknown; writeMode?: unknown } }>(ownerShares + "/:id/role", async req => {
    const { account, device, thread } = shareTarget(req);
    store.owned(account.id, device);
    const role = roleOf(req.body?.role);
    const mode = sessionWriteMode(req.body?.writeMode);
    await checkThreadWrite(device, thread, role, mode);
    if (member(req).id !== account.id) throw fault(401, "请重新登录");
    store.changeShareRole(account.id, device, thread, req.params.id, role, role === "operate" ? mode : undefined);
    cancelRevokedShares();
    return { ok: true };
  });
  app.post<{ Params: ShareTarget & { id: string } }>(ownerShares + "/:id/revoke", req => {
    const { account, device, thread } = shareTarget(req);
    store.revokeShare(account.id, device, thread, req.params.id);
    cancelRevokedShares();
    return { ok: true };
  });
  app.get("/api/shared-codex", req => {
    const { id } = member(req);
    return { shares: store.incomingShares(id), outgoing: store.outgoingShares(id), outgoingAgents: store.outgoingAgents(id) };
  });
  function sharedSuffix(tail: string, values: Record<string, unknown>) {
    if (tail !== "history" && !/^(?:files|previews)\/[a-f0-9]{64}$/.test(tail)) throw fault(404, "该共享资源不存在");
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(values)) {
      if (tail !== "history" || !["cursor", "itemCursor", "latest"].includes(name) ||
        typeof value !== "string" || value.length > 4140) throw fault(400, "无效的历史分页参数");
      query.set(name, value);
    }
    return tail + (query.size ? "?" + query : "");
  }
  app.get<{ Params: { id: string }; Querystring: { checkInput?: string; workbench?: string } }>("/api/shared-codex/:id/access", async (req, reply) => {
    const recipient = member(req).id, { id } = req.params;
    const grant = store.incomingShare(recipient, id);
    if (!grant) throw fault(404, "共享已取消或不存在");
    const peer = relay.peers.get(grant.device), codex = peer?.tools.codex;
    const canOperate = grant.role === "operate" && (grant.writeMode === "thread" ?
      !!codex?.online && codex.tools.includes("web_codex_shares") : !!codex?.tools.includes(scopedWritesCapability));
    // Scoped collaboration writes require an idle turn. Thread grants use the owner's send action.
    const workbench = req.query.workbench === "1";
    const access = { role: grant.role, canOperate,
      ...(workbench ? { online: !!codex?.online, standard: grant.writeMode === "thread" } : {}),
      canSendWhileRunning: canOperate && grant.writeMode !== "thread" ? undefined :
        canOperate && !!codex?.tools.includes("web_send_while_running") };
    if (req.query.checkInput !== "1" || !peer || !codex?.online) return access;
    // Shared history omits the question controls, including completed turns
    // that still contain unanswered asynchronous questions.
    const allowed = () => {
      const current = store.incomingShare(recipient, id);
      return current?.role === grant.role && current?.writeMode === grant.writeMode;
    };
    return tracked(req, reply, recipient, allowed, async signal => {
      const status = await relay.toolJson<Detail>(
        peer, "threads/" + grant.thread + "?view=recent", undefined,
        AbortSignal.any([signal, AbortSignal.timeout(4000)])).catch(() => undefined);
      if (signal.aborted || !allowed()) throw fault(403, "共享权限已变更");
      if (!status?.thread || status.thread.id !== grant.thread) return access;
      const head = status.turns?.[0];
      const questions = status.desktopQuestions;
      const hasQuestions = Array.isArray(questions) && questions.length > 0 &&
        questions.every(q => typeof q?.title === "string" && q.title.trim() &&
          Array.isArray(q.options) && q.options.every(option => typeof option === "string"));
      const attention = status.questions?.length || hasQuestions ? "input" : codexAttention(status.thread);
      // Never return the private thread detail, tool IDs, or native approval tokens.
      if (status.thread.archived || status.thread.historyOnly) return { ...access, attention, canOperate:false };
      const controls = workbench && canOperate && grant.writeMode === "thread"
        ? threadControls(id, status, codex.tools) : undefined;
      if (!head?.id || !["inProgress","completed"].includes(head.status)) return { ...access, attention, controls };
      return { ...access, attention, controls, questionTurn: head.id, questionStatus: head.status,
        desktopQuestions: canOperate && grant.writeMode === "thread" && hasQuestions
          ? questions.map(({title, options}) => ({title, options})) : undefined };
    });
  });
  type AgentTarget = { device: string; grant: string };
  function agentTarget(req: FastifyRequest<{ Params: Partial<AgentTarget> }>) {
    const account = member(req), { device, grant } = req.params;
    const tool = (req.query as { tool?: unknown })?.tool ?? "codex";
    if (!isToolId(tool)) throw fault(404, "工具不支持共享");
    if (!device || !idPattern.test(device) || (grant !== undefined && !idPattern.test(grant)))
      throw fault(404, "共享的 Codex 不存在");
    if (!store.owned(account.id, device).includes(tool)) throw fault(404, "此智能体未接入该工具");
    return { account, device, tool, grant: grant! };
  }
  type ShareProject = { id: string; label: string; canOperate: boolean };
  const ownerAgent = "/api/devices/:device/collaboration";
  app.get<{ Params: AgentTarget }>(ownerAgent, req => {
    const { account, device, tool } = agentTarget(req);
    return { grants: store.agentGrants(account.id, device, tool) };
  });
  app.post<{ Params: AgentTarget; Body: { username?: unknown; access?: unknown } }>(ownerAgent, req => {
    const { account, device, tool } = agentTarget(req);
    if (req.body?.access !== "workbench") throw fault(400, "请从新版网页确认授予完整工作台权限");
    const recipient = store.recipient(account.id, req.body?.username);
    throttle("share-agent:" + account.id, 60);
    store.grantFullAgent(account.id, device, recipient, tool);
    cancelRevokedShares();
    return { ok: true };
  });
  app.post<{ Params: AgentTarget }>(ownerAgent + "/grants/:grant/revoke", req => {
    const { account, device, grant, tool } = agentTarget(req);
    store.revokeAgent(account.id, device, grant, tool);
    cancelRevokedShares();
    return { ok: true };
  });
  type SharedParams = { id: string; thread?: string; receipt?: string; "*"?: string };
  function sharedContext(req: FastifyRequest<{ Params: SharedParams }>, agent: boolean, write = false) {
    const recipient = member(req).id, { id, thread: fromUrl } = req.params;
    if (!idPattern.test(id)) throw fault(404, "共享不存在");
    const single = agent ? undefined : store.incomingShare(recipient, id);
    const group = agent ? store.incomingAgent(recipient, id) : undefined;
    const grant = single || group;
    if (!grant || group?.project === fullAgentScope) throw fault(404, "共享已取消或不存在");
    const tool = group?.tool || "codex";
    if (fromUrl && !sharedThreadId(tool, fromUrl)) throw fault(404, "共享会话不存在");
    if (write && (grant.role !== "operate" || tool !== "codex")) throw fault(403, "此共享为只读");
    const project = group?.project, thread = single?.thread || fromUrl;
    const allowed = () => {
      const current = agent ? store.incomingAgent(recipient, id) : store.incomingShare(recipient, id);
      return !!current && (!("project" in current) || current.project !== fullAgentScope) &&
        (!write || (current.role === "operate" && (!("writeMode" in current) || current.writeMode === single?.writeMode)));
    };
    const whole = project === wholeAgentScope;
    const standard = write && single?.writeMode === "thread";
    return { id, recipient, project, thread, tool, allowed, whole, standard, role: grant.role,
      peer: standard ? sharePeer(grant.device) : whole ? wholeAgentPeer(grant.device, write, tool) : collaborationPeer(grant.device, write, tool) };
  }
  app.get<{ Params: SharedParams }>("/api/shared-codex/:id/models", (req, reply) => {
    const c = sharedContext(req, false, true);
    if (!c.standard) throw fault(403, "此共享不支持该操作");
    return tracked(req, reply, c.recipient, c.allowed, async signal => {
      const data = await relay.toolJson<{models: import("../src/api.ts").ModelOption[]; fields: Record<string,string[]>}>(
        c.peer, "models", undefined, signal);
      return {models:data.models.map(({id,name,efforts,defaultEffort}) => ({id,name,efforts,defaultEffort})),
        fields:{send_message_to_thread:data.fields.send_message_to_thread || []}};
    });
  });
  app.post<{ Params: SharedParams; Body: Record<string,unknown> }>("/api/shared-codex/:id/commands", {bodyLimit:180000}, (req, reply) => {
    const c = sharedContext(req, false, true);
    if (!c.standard || !c.thread) throw fault(403, "此共享不支持该操作");
    const {id} = req.body ?? {};
    if (typeof id !== "string" || !idPattern.test(id)) throw fault(400, "请求缺少唯一标识");
    throttle("collaboration:" + c.recipient, 120);
    return tracked(req, reply, c.recipient, c.allowed, async signal => {
      const detail = await relay.toolJson<Detail>(c.peer, "threads/" + c.thread + "?view=recent", undefined, signal);
      if (signal.aborted || !c.allowed() || detail.thread?.id !== c.thread) throw fault(403, "共享权限已变更");
      const cmd = sharedCommand(c.id, detail, c.peer.tools.codex.tools, req.body);
      // The owner and all recipients must use the same id for a verified plan.
      const plan = cmd.action === "executePlan" ? id : undefined;
      const localId = store.sessionShareRequest(c.id, id.toLowerCase(), true, plan);
      if (!localId || (plan && localId !== plan)) throw fault(409, "请求标识已使用");
      return relay.toolJson(c.peer, "actions", {id:localId, ...cmd, threadId:c.thread}, signal);
    });
  });
  app.get<{ Params: SharedParams; Querystring: { archived?: string; cursor?: string } }>("/api/shared-agents/:id/threads", (req, reply) => {
    const c = sharedContext(req, true);
    const { archived, cursor } = req.query;
    const query = new URLSearchParams();
    if (archived !== undefined || cursor !== undefined) {
      if (!c.whole || c.tool !== "codex" || archived !== "1" ||
        (cursor !== undefined && (typeof cursor !== "string" || cursor.length > 2048))) throw fault(400, "无效的归档分页参数");
      query.set("archived", "1");
      if (cursor) query.set("cursor", cursor);
    }
    return tracked(req, reply, c.recipient, c.allowed,
      signal => relay.collaboration(c.peer, "projects/" + c.project + "/threads" + (query.size ? "?" + query : ""), undefined, signal, c.tool));
  });
  app.get<{ Params: SharedParams }>("/api/shared-agents/:id/projects", (req, reply) => {
    const c = sharedContext(req, true, true);
    if (!c.whole) throw fault(404, "共享范围无效");
    return tracked(req, reply, c.recipient, c.allowed, async signal => {
      const { projects } = await relay.collaboration<{ projects: ShareProject[] }>(c.peer, "projects", undefined, signal);
      return { projects: projects.filter(project => project.canOperate) };
    });
  });
  app.get<{ Params: SharedParams }>("/api/shared-agents/:id/thread/:thread/access", (req, reply) => {
    const c = sharedContext(req, true);
    if (!c.whole || c.tool !== "codex") throw fault(404, "共享范围无效");
    const canOperate = c.role === "operate" && c.peer.tools.codex?.tools.includes(scopedWritesCapability);
    if (!canOperate) return { role: c.role, canOperate: false };
    return tracked(req, reply, c.recipient, c.allowed, async signal => ({ role: c.role,
      ...(await relay.collaboration<{ canOperate: boolean }>(c.peer, "thread/" + c.thread, undefined, signal)) }));
  });
  app.get<{ Params: SharedParams; Querystring: Record<string, unknown> }>("/api/shared-agents/:id/thread/:thread/*", (req, reply) => {
    const c = sharedContext(req, true);
    const path = "collab/projects/" + c.project + "/thread/" + c.thread + "/" + sharedSuffix(req.params["*"]!, req.query);
    return tracked(req, reply, c.recipient, c.allowed, signal => relay.forward(c.peer, c.tool, path, req, reply, signal));
  });
  for (const [base, agent] of [["/api/shared-codex/:id", false], ["/api/shared-agents/:id", true],
    ["/api/shared-agents/:id/thread/:thread", true]] as const) {
    app.post<{ Params: SharedParams; Body: { id?: string; prompt?: string; attachments?: string[]; project?: unknown;
      mode?: unknown; model?: unknown; thinking?: unknown } }>(
      base + "/actions", { bodyLimit: 180000 }, (req, reply) => {
        const c = sharedContext(req, agent, true), body = req.body;
        if (!body || typeof body.id !== "string" || !idPattern.test(body.id) || typeof body.prompt !== "string" ||
          !body.prompt.trim() || body.prompt.length > 64000 || (body.attachments !== undefined &&
            (!Array.isArray(body.attachments) || body.attachments.length > 6 || !body.attachments.every(id => typeof id === "string" && idPattern.test(id)))))
          throw fault(400, "消息格式无效");
        throttle("collaboration:" + c.recipient, 120);
        if (c.standard) {
          const {mode, model, thinking} = body;
          const tools = c.peer.tools.codex.tools;
          if (mode !== undefined && !(mode === "goal" && tools.includes("web_goal_mode")) &&
              !((mode === "plan" || mode === "default") && tools.includes("web_plan_mode")))
            throw fault(400, "无效会话模式");
          if ([model,thinking].some(value => value !== undefined && typeof value !== "string"))
            throw fault(400, "消息格式无效");
          const attachments = body.attachments ?? [];
          if (new Set(attachments).size !== attachments.length || !attachments.every(id => store.sessionShareOwnsUpload(c.id, id)))
            throw fault(403, "附件不属于这条会话的共享授权");
          const id = store.sessionShareRequest(c.id, body.id.toLowerCase(), true);
          if (!id) throw fault(409, "无法登记提交记录");
          return tracked(req, reply, c.recipient, c.allowed, signal => relay.toolJson(c.peer, "actions", {
            id, action: "send", threadId: c.thread, prompt: body.prompt, attachments, mode, model, thinking,
          }, signal));
        }
        let project = c.project;
        if (c.whole && !c.thread) {
          if (typeof body.project !== "string" || !projectPattern.test(body.project)) throw fault(400, "请先选择共享项目");
          project = body.project;
        }
        return tracked(req, reply, c.recipient, c.allowed, signal => relay.collaboration(c.peer, "write", {
          id: body.id, grant: c.id, thread: c.thread, project, prompt: body.prompt, attachments: body.attachments,
        }, signal));
      });
    app.get<{ Params: SharedParams }>(base + "/actions/:receipt", (req, reply) => {
      const c = sharedContext(req, agent, true), receipt = req.params.receipt!;
      if (!idPattern.test(receipt)) throw fault(404, "未找到提交记录");
      if (c.standard) {
        const localId = store.sessionShareRequest(c.id, receipt.toLowerCase());
        if (!localId) throw fault(404, "未找到提交记录");
        return tracked(req, reply, c.recipient, c.allowed, signal => relay.toolJson(c.peer, "actions/" + localId, undefined, signal));
      }
      return tracked(req, reply, c.recipient, c.allowed,
        signal => relay.collaboration(c.peer, "receipt/" + c.id + "/" + (c.thread || "new") + "/" + receipt, undefined, signal));
    });
    await app.register(async routes => {
      routes.removeAllContentTypeParsers();
      routes.addContentTypeParser("*", (_req, payload, done) => done(null, payload));
      routes.post<{ Params: SharedParams }>(base + "/uploads", (req, reply) => {
        const c = sharedContext(req, agent, true);
        throttle("collaboration-upload:" + c.recipient, 60);
        if (c.standard) return tracked(req, reply, c.recipient, c.allowed, async signal => {
          const file = await relay.uploadCodex<{ id?: unknown; name?: unknown }>(c.peer, req, signal);
          if (signal.aborted || !c.allowed()) throw fault(404, "共享已取消或不存在");
          if (typeof file.id !== "string" || !idPattern.test(file.id) || typeof file.name !== "string")
            throw fault(502, "智能体返回了无效附件");
          store.recordSessionShareUpload(c.id, file.id);
          return { id: file.id, name: file.name };
        });
        const path = "collab/uploads/" + c.id + "/" + (c.thread || "new");
        return tracked(req, reply, c.recipient, c.allowed,
          signal => relay.forward(c.peer, "codex", path, req, reply, signal));
      });
    });
  }
  app.get<{ Params: { id: string; "*": string }; Querystring: Record<string, unknown> }>(
    "/api/shared-codex/:id/*", async (req, reply) => {
      const { id } = req.params, recipient = member(req).id;
      const grant = idPattern.test(id) && store.incomingShare(recipient, id);
      if (!grant) throw fault(404, "共享已取消或不存在");
      const peer = sharePeer(grant.device);
      const path = "threads/" + grant.thread + "/share/" + sharedSuffix(req.params["*"], req.query);
      return tracked(req, reply, recipient, () => !!store.incomingShare(recipient, id),
        signal => relay.forward(peer, "codex", path, req, reply, signal));
    },
  );
  function ownerApprovalPeer(req: FastifyRequest, device: string, thread: string) {
    if (!idPattern.test(device) || !idPattern.test(thread)) throw fault(404, "会话不存在");
    store.owned(member(req).id, device);
    const peer = relay.peers.get(device);
    if (!peer?.tools.codex?.online) throw fault(503, "Codex 暂未就绪");
    if (!peer.tools.codex.tools.includes(codexApprovalCapability)) throw fault(404, "接入端未开放网页审批");
    return peer;
  }
  const ownerApproval = "/api/devices/:device/codex-approvals/:thread";
  type ApprovalTarget = { device: string; thread: string };
  app.get<{ Params: ApprovalTarget }>(ownerApproval, req => {
    const { device, thread } = req.params;
    return relay.toolJson(ownerApprovalPeer(req, device, thread), "approvals/" + thread);
  });
  app.post<{ Params: ApprovalTarget; Body: { token?: unknown; decision?: unknown } }>(ownerApproval, { bodyLimit: 4096 }, req => {
    const { device, thread } = req.params;
    const peer = ownerApprovalPeer(req, device, thread);
    const { token, decision } = req.body ?? {};
    if (typeof token !== "string" || !idPattern.test(token) || (decision !== "accept" && decision !== "decline" && decision !== "cancel"))
      throw fault(400, "审批请求无效");
    return relay.toolJson(peer, "approvals/" + thread, { token, decision });
  });
  app.get<{ Params: SharedParams }>("/api/shared-codex/:id/events", (req, reply) => {
    const recipient = member(req).id, {id} = req.params;
    const grant = store.incomingShare(recipient, id);
    if (!grant) throw fault(404, "共享已取消或不存在");
    const peer = sharePeer(grant.device);
    return tracked(req, reply, recipient, () => store.incomingShare(recipient,id)?.role === grant.role,
      signal => streamState(req, reply, peer, () => ({online:!!peer.tools.codex?.online}), signal));
  });
  async function forwardWorkbench(req: FastifyRequest, reply: FastifyReply, device: string, tool: ToolId,
    prefix: string, signal?: AbortSignal) {
    const peer = relay.peers.get(device);
    if (!peer) throw fault(503, "Codex 离线");
    if (!Object.hasOwn(peer.tools, tool)) throw fault(404, "工具未就绪");
    // Match the raw prefix so encoded separators never become route separators.
    const raw = req.raw.url!;
    if (!raw.startsWith(prefix)) throw fault(404, "未知工具操作");
    const path = raw.slice(prefix.length);
    if (tool === "codex" && path.startsWith("read-state/") && !prefix.startsWith("/api/devices/"))
      throw fault(403, "仅智能体所有者可以同步桌面已读状态");
    if (path.startsWith("collab/") || path.startsWith("approvals/")) throw fault(404, "未知工具操作");
    if (path !== "events" || req.method !== "GET") {
      return relay.forward(peer, tool, path, req, reply, signal);
    }
    return streamState(req,reply,peer,() => peer.tools[tool],signal);
  }
  async function streamState(req: FastifyRequest, reply: FastifyReply, peer: ReturnType<typeof sharePeer>,
    snapshot: () => unknown, signal?: AbortSignal) {
    const session = token(req);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    const close = () => res.end();
    const write = () => {
      if (signal?.aborted || !store.user(session)) close();
      else res.write("data: " + JSON.stringify(snapshot()) + "\n\n");
    };
    await new Promise<void>(resolve => {
      const timer = setInterval(() => {
        if (store.user(session)) res.write(": ping\n\n");
        else close();
      }, 15_000);
      peer.changes.on("state", write).on("closed", close);
      signal?.addEventListener("abort", close, { once: true });
      res.once("close", () => {
        clearInterval(timer);
        peer.changes.off("state", write).off("closed", close);
        signal?.removeEventListener("abort", close);
        resolve();
      });
      write();
    });
  }
  await app.register(async (routes) => {
    routes.removeAllContentTypeParsers();
    routes.addContentTypeParser("*", (_req, payload, done) =>
      done(null, payload),
    );
    routes.route<{ Params: { id: string; tool: string; "*": string } }>({
      method: ["GET", "POST"],
      url: "/api/devices/:id/tools/:tool/*",
      handler: async (req, reply) => {
        const { id, tool } = req.params;
        store.owned(member(req).id, id);
        if (!isToolId(tool)) throw fault(404, "工具未就绪");
        return forwardWorkbench(req, reply, id, tool, "/api/devices/" + id + "/tools/" + tool + "/");
      },
    });
    routes.route<{ Params: { id: string; tool: string; "*": string } }>({
      method: ["GET", "POST"],
      url: "/api/shared-agents/:id/workbench/:tool/*",
      handler: (req, reply) => {
        const recipient = member(req).id, { id, tool } = req.params;
        const grant = idPattern.test(id) && store.incomingAgent(recipient, id);
        if (!isToolId(tool) || !grant || grant.project !== fullAgentScope || grant.tool !== tool)
          throw fault(404, "共享已取消或不存在");
        return tracked(req, reply, recipient, () => {
          const current = store.incomingAgent(recipient, id);
          return current?.project === fullAgentScope && current.tool === tool;
        }, signal => forwardWorkbench(req, reply, grant.device, tool, "/api/shared-agents/" + id + "/workbench/" + tool + "/", signal));
      },
    });
  });
  const archive = fileURLToPath(new URL("../release/" + windowsPackage, import.meta.url));
  // A single generic image can serve many deployments. Never trust Host for pairing.
  let download: Promise<Buffer> | undefined;
  function packageForPortal() {
    return readFile(archive).then(bytes => {
      const files = unzipSync(bytes);
      files["app/portal-origin.txt"] = Buffer.from(origin + "\n");
      return Buffer.from(zipSync(files, { level: 6, mtime: new Date(2020, 0, 1) }));
    }).catch(error => { download = undefined; throw error; });
  }
  app.get("/api/client-update/windows", (req, reply) => {
    const credential = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization || "")?.[1];
    if (!credential || !store.authenticate(credential)) throw fault(401, "接入端未绑定");
    reply.header("Cache-Control", "private, no-store");
    if (req.headers["x-aihub-client-version"] === clientVersion) return reply.code(204).send();
    if (!existsSync(archive + ".update")) {
      if (!existsSync(archive)) throw fault(503, "请先构建 Windows 接入包");
      return reply.header("x-aihub-full-version", clientVersion).code(204).send();
    }
    return reply.type("application/octet-stream").send(createReadStream(archive + ".update"));
  });
  app.get("/api/client-package/windows", async (req, reply) => {
    member(req);
    if (!existsSync(archive)) throw fault(503, "请先构建 Windows 接入包");
    return reply.type("application/zip")
      .header("Content-Disposition", 'attachment; filename="' + windowsPackage + '"')
      .send(await (download ??= packageForPortal()));
  });
  const dist = fileURLToPath(new URL("../dist/", import.meta.url));
  if (existsSync(dist)) {
    await app.register(serve, { root: dist, index: ["portal.html"] });
    app.get("/index.html", (_request, reply) => reply.sendFile("portal.html"));
  }
  app.addHook("preClose", async () => {
    clearInterval(cleanup);
    push.close();
    relay.close();
  });
  app.addHook("onClose", async () => store.db.close());
  return { app, store, relay, push };
}
