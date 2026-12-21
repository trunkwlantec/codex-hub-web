import WebSocket from "ws";
import { Readable } from "node:stream";
import { clientVersion } from "../shared/client-packages.ts";
import {
  allowedRoute,
  gatewayOrigin,
  idPattern,
  maxDownload,
  maxUpload,
  readFrame,
  send,
  Transfer,
  wsOptions,
} from "../shared/link.ts";
import type { Health, Start } from "../shared/link.ts";

export interface ConnectionConfig {
  origin: string;
  id: string;
  token: string;
}
export interface LocalTool {
  status(): Health;
  request(start: Start, transfer: Transfer): Promise<Response>;
}
export function connectDevice(
  config: ConnectionConfig,
  tools: Record<string, LocalTool>,
  report?: (message: string) => void,
  currentVersion = clientVersion,
  onReconnect?: () => void,
) {
  if (!idPattern.test(config.id) || !/^[0-9a-f]{64}$/.test(config.token))
    throw Error("Codex 凭据无效");
  const origin = gatewayOrigin(config.origin);
  const url = origin.replace(/^http/, "ws") + "/connect";
  let version = currentVersion;
  let connectedBefore = false;
  let inflight = 0;
  let socket: WebSocket | undefined, retry: NodeJS.Timeout | undefined;
  let stopped = false,
    delay = 800;
  let lastMessage = "";
  let connectionError = "";
  function status(message: string) {
    if (message !== lastMessage) report?.(message);
    lastMessage = message;
  }
  function announce() {
    if (socket?.readyState === WebSocket.OPEN)
      send(socket, {
        type: "state",
        clientVersion: version,
        tools: Object.fromEntries(
          Object.entries(tools).map(([k, v]) => [k, v.status()]),
        ),
      });
  }
  function dial() {
    if (stopped) return;
    const ws = new WebSocket(url, {
      ...wsOptions,
      handshakeTimeout: 10_000,
      headers: { authorization: "Bearer " + config.token, "x-aihub-client-version": version, "x-aihub-client-platform": "win32" },
    });
    socket = ws;
    let dialError = "";
    const calls = new Map<string, Transfer>();
    async function serve(start: Start) {
      if (
        !Object.hasOwn(tools, start.tool) ||
        !allowedRoute(start.tool, start.method, start.path) ||
        calls.has(start.id) ||
        calls.size >= 24
      ) {
        send(ws, { type: "cancel", id: start.id });
        return;
      }
      const transfer = new Transfer(
        ws,
        start.id,
        start.path === "uploads" ? maxUpload : 180_000,
        () => calls.delete(start.id),
      );
      calls.set(start.id, transfer);
      inflight++;
      try {
        let response: Response;
        try {
          response = await tools[start.tool].request(start, transfer);
        } catch {
          if (transfer.controller.signal.aborted) return;
          response = Response.json(
            { error: "本机工作台未就绪" },
            { status: 503 },
          );
        }
        send(ws, {
          type: "head",
          id: start.id,
          status: response.status,
          contentType:
            response.headers.get("content-type") || "application/json",
          gzip: start.acceptGzip && response.headers.get("content-encoding")==="gzip",
          disposition: response.headers.get("content-disposition") || undefined,
        });
        const body = response.body
          ? Readable.fromWeb(response.body as any)
          : null;
        await transfer.output(body, maxDownload);
      } catch {
        transfer.abort(new Error("本机请求中断"));
      } finally {
        inflight--;
        transfer.done();
        calls.delete(start.id);
      }
    }
    let watchdog: NodeJS.Timeout | undefined;
    ws.on("open", () => {
      delay = 800;
      connectionError = "";
      status("聚合服务已连接，可在网页查看本智能体。");
      announce();
      if (connectedBefore) onReconnect?.();
      connectedBefore = true;
      watchdog = setTimeout(() => ws.terminate(), 45_000);
    });
    ws.on("ping", () => watchdog?.refresh());
    ws.on("message", (bytes) => {
      try {
        const frame = readFrame(bytes);
        if (frame.type === "start") void serve(frame);
        else if ("id" in frame) calls.get(frame.id)?.accept(frame);
      } catch {
        ws.close(1002, "Invalid frame");
      }
    });
    ws.on("unexpected-response", (_req, res) => {
      dialError = "WebSocket HTTP " + (res.statusCode ?? "未知状态") + (res.statusMessage ? " " + res.statusMessage : "");
      if (res.statusCode === 401 || res.statusCode === 403) {
        stopped = true;
        const message = res.statusCode === 401
          ? "绑定凭据已失效，请重新绑定本智能体。"
          : "服务器拒绝接入（403），请检查当前网络的访问权限。";
        connectionError = message + "\n" + dialError;
        if (report) status(message);
        else console.warn(message);
      }
      res.resume();
      ws.terminate();
    });
    ws.on("error", (error) => { if (!dialError) dialError = error.message; });
    ws.on("close", (code) => {
      clearTimeout(watchdog);
      for (const c of calls.values()) c.abort(new Error("连接中断"), false);
      if (!stopped && (code === 4003 || code === 4001)) {
        stopped = true;
        const message = code === 4003 ? "绑定已解除，请重新绑定本智能体。" : "另一接入进程已接替连接，本窗口可以关闭。";
        connectionError = message + "\nWebSocket " + code;
        status(message);
      }
      if (!stopped) {
        connectionError = dialError || "WebSocket 已断开（" + code + "）。";
        status("暂未连上聚合服务，正在自动重连…");
        retry = setTimeout(dial, delay + Math.random() * 300);
        delay = Math.min(30_000, delay * 2);
      }
    });
  }
  status("正在连接聚合服务 " + origin);
  dial();
  return {
    announce,
    idle: () => inflight === 0,
    reportVersion(next: string) {
      version = next;
      announce();
    },
    connectionStatus: () => ({ connected: socket?.readyState === WebSocket.OPEN, message: lastMessage,
      connectionError, connectionStopped: stopped }),
    close() {
      stopped = true;
      clearTimeout(retry);
      socket?.terminate();
    },
  };
}
