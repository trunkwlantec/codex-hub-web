import { rm } from "node:fs/promises";
import { join } from "node:path";
import { codexApprovalCapability } from "../shared/codex-approval.ts";
import { idPattern } from "../shared/link.ts";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import WebSocket, { WebSocketServer } from "ws";
import { valid } from "semver";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Readable } from "node:stream";
import type { ToolId } from "../shared/tools.ts";
import {
  allowedRoute,
  toolRoutes,
  maxUpload,
  maxDownload,
  readFrame,
  send,
  Transfer,
  wsOptions,
} from "../shared/link.ts";
import type { Head, Health, Start } from "../shared/link.ts";
import { Store, fault } from "./store.ts";

interface Call {
  transfer: Transfer;
  head: (message: Head) => void;
}
interface Peer {
  upgradeRequired: boolean;
  ws: WebSocket;
  tools: Record<string, Health>;
  calls: Map<string, Call>;
  lastActivity: number;
  changes: EventEmitter;
}
export class Relay {
  peers = new Map<string, Peer>();
  onState?: (device: string) => void;
  store: Store;
  wss = new WebSocketServer({ noServer: true, ...wsOptions });
  heartbeat: NodeJS.Timeout;
  directory: string;
  constructor(app: FastifyInstance, store: Store, directory: string, acceptsPeer: (address?: string) => boolean) {
    this.directory=directory;
    this.store = store;
    app.server.on("upgrade", (req, socket, head) => {
      if (!acceptsPeer(req.socket.remoteAddress)) return socket.destroy();
      if ((req.url !== "/connect" && req.url !== "/connect/app-server") || req.headers.origin) return socket.destroy();
      const token = /^Bearer ([0-9a-f]{64})$/.exec(
        req.headers.authorization || "",
      )?.[1];
      const device = token && store.authenticate(token);
      if (!device)
        return socket.end(
          "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n",
        );
      const platform = req.headers["x-aihub-client-platform"];
      if (platform !== undefined && platform !== "win32")
        return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      const reported = req.headers["x-aihub-client-version"];
      const version = typeof reported === "string" && reported.length <= 128 ? valid(reported) : null;
      this.wss.handleUpgrade(req, socket, head, (ws) =>
        this.attach(device.id, ws,req.url === "/connect/app-server", version, platform === "win32"),
      );
    });
    this.heartbeat = setInterval(() => {
      for (const [id, peer] of this.peers) {
        if (Date.now() - peer.lastActivity > 29_000) {
          peer.ws.terminate();
          continue;
        }
        peer.ws.ping();
        store.seen(id);
      }
    }, 15_000);
  }
  attach(id: string, ws: WebSocket, upgradeRequired = false, version: string | null = null, windows = false) {
    this.disconnect(id, 4001);
    const peer: Peer = {
      ws,
      tools: {},
      upgradeRequired,
      calls: new Map(),
      lastActivity: Date.now(),
      changes: new EventEmitter(),
    };
    this.peers.set(id, peer);
    this.store.connected(id, version);
    ws.on("pong", () => {
      peer.lastActivity = Date.now();
    });
    ws.on("error", () => {});
    ws.on("message", (bytes, binary) => {
      if (this.peers.get(id) !== peer) return;
      try {
        if (binary) throw Error("Unexpected binary frame");
        const msg = readFrame(bytes);
        peer.lastActivity = Date.now();
        if (msg.type === "state") {
          if (upgradeRequired) return;
          const tools: Record<string, Health> = {};
          for (const [name, health] of Object.entries(msg.tools)) {
            if (!toolRoutes.has(name)) continue;
            if (
              !health ||
              typeof health.online !== "boolean" ||
              !Array.isArray(health.tools)
            )
              throw Error("Invalid tool status");
            tools[name] = {
              online: health.online,
              revision: Number(health.revision) || 0,
              lastSync: Number(health.lastSync) || 0,
              error: String(health.error || "").slice(0, 500),
              tools: health.tools
                .filter((t) => typeof t === "string")
                .slice(0, 300),
            };
          }
          // Older desktop connectors have no platform header. Their approvals stay on the desktop.
          if (!windows && tools.codex?.tools.includes(codexApprovalCapability)) {
            ws.close(4003, "Windows desktop client required");
            return;
          }
          if (!tools.codex) {
            ws.close(4003, "Unsupported tool");
            return;
          }
          if (!peer.tools.codex) this.store.rememberTools(id, ["codex"]);
          if (windows && typeof msg.clientVersion === "string" && msg.clientVersion.length <= 128 &&
              msg.clientVersion !== version && valid(msg.clientVersion)) {
            version = msg.clientVersion;
            this.store.connected(id, version);
          }
          peer.tools = tools;
          peer.changes.emit("state");
          this.onState?.(id);
        } else if ("id" in msg) {
          const call = peer.calls.get(msg.id);
          if (msg.type === "head") call?.head(msg);
          else call?.transfer.accept(msg);
        }
      } catch {
        ws.close(1002, "Invalid frame");
      }
    });
    ws.on("close", () => {
      if (this.peers.get(id) === peer) {
        this.peers.delete(id);
        this.store.seen(id);
      }
      this.clear(peer);
    });
  }
  clear(peer: Peer) {
    for (const call of peer.calls.values())
      call.transfer.abort(new Error("Codex 连接中断，请核对操作回执"), false);
    peer.changes.emit("closed");
  }
  disconnect(id: string, code = 4003) {
    const peer = this.peers.get(id);
    if (peer) {
      this.peers.delete(id);
      this.clear(peer);
      peer.ws.close(
        code,
        code === 4003 ? "Device revoked" : "Connection replaced",
      );
    }
  }
  async forget(id: string) {
    if (!idPattern.test(id)) return;
    this.disconnect(id);
    await rm(join(this.directory,"workbenches",id),{recursive:true,force:true,maxRetries:3});
  }
  close() {
    clearInterval(this.heartbeat);
    for (const [id, peer] of this.peers) {
      this.disconnect(id, 1001);
      peer.ws.terminate();
    }
    this.wss.close();
  }
  private requestContentType(req: FastifyRequest, limit: number, upload: boolean) {
    const type = req.headers["content-type"] || "";
    if (req.method === "POST") {
      if (Number(req.headers["content-length"]) > limit) throw fault(413, "请求太大");
      const expected = upload ? /^multipart\/form-data;\s*boundary=/i : /^application\/json(?:;|$)/i;
      if (!expected.test(type)) throw fault(415, "请求格式不正确");
    }
    return type;
  }
  async forward(
    peer: Peer,
    tool: string,
    path: string,
    req: FastifyRequest,
    reply: FastifyReply,
    signal?: AbortSignal,
  ) {
    const method = req.method as Start["method"];
    const uploads = path === "uploads" || path.startsWith("collab/uploads/");
    const limit = uploads ? maxUpload : 180000;
    const contentType = this.requestContentType(req, limit, uploads);
    const asset = /(?:^|\/)(files|previews)\/[a-z\d_-]+$/i.exec(path.split("?")[0])?.[1];
    const browser = new AbortController();
    const cancel = () => {
      if (!reply.raw.writableFinished) browser.abort();
    };
    reply.raw.once("close", cancel);
    try {
      await this.exchange(peer, tool, path, method, contentType,
        method === "POST" ? req.body as Readable : null, limit,
        signal ? AbortSignal.any([browser.signal, signal]) : browser.signal,
        async (head, input) => {
          reply.code(head.status);
          if (head.status === 200 && asset === "files") {
            reply.type("application/octet-stream").header("Content-Disposition",
              /^attachment; filename\*=UTF-8''[\x21-\x7e]{1,1800}$/.test(head.disposition || "")
                ? head.disposition : "attachment");
          } else if (head.status === 200 && asset === "previews" &&
            /^image\/(png|jpeg|gif|webp)$/.test(head.contentType)) reply.type(head.contentType);
          else reply.type("application/json; charset=utf-8");
          await reply.send(input);
        });
    } finally {
      reply.raw.off("close", cancel);
    }
  }
  async readShareInfo(peer: Peer, thread: string) {
    return this.exchange(peer, "codex", "threads/" + thread + "/share", "GET", "", null, 0,
      AbortSignal.timeout(10_000), async (head, input) => {
        if (head.status !== 200) {
          if (head.status === 404) throw fault(404, "会话不存在");
          throw fault(503, "暂时无法验证该会话");
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of input) {
          size += chunk.length;
          if (size > 8192) throw fault(502, "会话信息无效");
          chunks.push(chunk);
        }
        const { title, canSend } = JSON.parse(Buffer.concat(chunks).toString());
        if (typeof title !== "string") throw fault(502, "会话信息无效");
        return { title: title.trim().slice(0, 160) || "未命名会话", canSend: typeof canSend === "boolean" ? canSend : undefined };
      });
  }
  async collaboration<T>(peer: Peer, path: string, body?: unknown, signal?: AbortSignal, tool: ToolId = "codex"): Promise<T> {
    return this.toolJson(peer, "collab/" + path, body, signal, tool);
  }
  async toolJson<T>(peer: Peer, path: string, body?: unknown, signal?: AbortSignal, tool: ToolId = "codex"): Promise<T> {
    return this.exchangeJson(peer, tool, path, body === undefined ? "GET" : "POST",
      body === undefined ? "" : "application/json", body === undefined ? null : Readable.from([JSON.stringify(body)]), 180000, signal);
  }
  async uploadCodex<T>(peer: Peer, req: FastifyRequest, signal: AbortSignal): Promise<T> {
    const contentType = this.requestContentType(req, maxUpload, true);
    return this.exchangeJson(peer, "codex", "uploads", "POST", contentType, req.body as Readable, maxUpload, signal);
  }
  private async exchangeJson<T>(peer: Peer, tool: ToolId, path: string, method: Start["method"],
    contentType: string, body: Readable | null, limit: number, signal?: AbortSignal): Promise<T> {
    const deadline = AbortSignal.timeout(45_000);
    return this.exchange(peer, tool, path, method, contentType, body,
      limit, signal ? AbortSignal.any([signal, deadline]) : deadline, async (head, input) => {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of input) {
          size += chunk.length;
          if (size > 2_000_000) throw fault(502, "智能体响应超过限制");
          chunks.push(Buffer.from(chunk));
        }
        let data;
        try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
        catch { throw fault(502, "智能体返回了无效响应"); }
        if (head.status !== 200) throw fault(head.status, typeof data?.error === "string" ? data.error : "智能体请求失败");
        return data as T;
      });
  }
  async exchange<T>(
    peer: Peer, tool: string, path: string, method: Start["method"], contentType: string,
    body: Readable | null, limit: number, signal: AbortSignal,
    consume: (head: Head, input: Readable) => Promise<T>,
    acceptGzip?: boolean,
  ) {
    if (!allowedRoute(tool, method, path)) throw fault(404, "未知工具操作");
    if (peer.calls.size >= 24) throw fault(429, "Codex 正在处理其他请求，请稍后重试");
    if (signal.aborted) throw fault(503, "请求已取消");
    const id = randomUUID();
    let rejectHead!: (error: Error) => void, acceptHead!: (head: Head) => void;
    const ready = new Promise<Head>((resolve, reject) => {
      acceptHead = resolve;
      rejectHead = reject;
    });
    const transfer = new Transfer(peer.ws, id, maxDownload, (e) =>
      rejectHead(fault(503, e.message)),
    );
    peer.calls.set(id, { transfer, head: acceptHead });
    const cancel = () => transfer.abort(new Error("请求已取消"));
    signal.addEventListener("abort", cancel, { once: true });
    try {
      send(peer.ws, { type: "start", id, tool, path, method, contentType, acceptGzip });
      void transfer
        .output(body, limit)
        .catch(() => transfer.abort(new Error("上传中断或超出限制")));
      const head = await ready;
      if (
        !Number.isInteger(head.status) ||
        head.status < 200 ||
        head.status > 599
      )
        throw fault(502, "Codex 响应无效");
      return await consume(head, transfer.input);
    } catch (error) {
      if (!transfer.controller.signal.aborted) transfer.abort(new Error("请求已取消"));
      throw error;
    } finally {
      peer.calls.delete(id);
      transfer.done();
      signal.removeEventListener("abort", cancel);
    }
  }
}
