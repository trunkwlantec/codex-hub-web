import { PassThrough } from "node:stream";
import type WebSocket from "ws";
import { wholeAgentScope } from "./collaboration.ts";

export const chunkSize = 256 * 1024;
export const wsOptions = { maxPayload: 400_000, perMessageDeflate: false };
export const idPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const resource = "[a-zA-Z0-9_-]{1,128}";
const collaborationScope = "(?:" + resource + "|" + wholeAgentScope + ")";
const codexCollaborationRead = new RegExp("^collab/(?:projects(?:/" + collaborationScope +
  "/(?:catalog|threads|thread/[a-f\\d-]{36}/(?:history|(?:files|previews)/[a-f\\d]{64})))?|" +
  "receipt/[a-f\\d-]{36}/(?:new|[a-f\\d-]{36})/[a-f\\d-]{36}|thread/[a-f\\d-]{36})$", "i");
const readRoute = new RegExp(
  "^(?:status|usage|projects|models|notifications|threads(?:/" +
    resource +
    "(?:/turns/" +
    resource +
    "/changes|/share(?:/history|/(?:files|previews)/[a-f0-9]{64})?)?)?|(?:files|previews|actions)/" +
    resource +
    ")$",
);
function codexRoute(method: string, path: string) {
  if (typeof path !== "string" || path.length > 6000 || /[#\\\r\n]/.test(path))
    return false;
  const route = path.split("?")[0];
  if (route.startsWith("read-state/")) return method === "POST" && idPattern.test(path.slice(11));
  if (route.startsWith("approvals/")) return (method === "GET" || method === "POST") && idPattern.test(path.slice(10));
  if (route.startsWith("collab/")) {
    if (method === "POST") return /^collab\/(?:write|visibility|uploads\/[a-f\d-]{36}\/(?:new|[a-f\d-]{36}))$/i.test(path);
    return method === "GET" && codexCollaborationRead.test(route);
  }
  return method === "GET"
    ? readRoute.test(route)
    : method === "POST" && (path === "actions" || path === "uploads");
}
export const toolRoutes = new Map([["codex", codexRoute]]);
export function allowedRoute(tool: string, method: string, path: string) {
  return toolRoutes.get(tool)?.(method, path) === true;
}
export const maxUpload = 21 * 1024 * 1024;
export const maxDownload = 100 * 1024 * 1024;
export interface Start {
  type: "start";
  id: string;
  tool: string;
  method: "GET" | "POST";
  path: string;
  acceptGzip?: boolean;
  contentType: string;
}
export interface Head {
  type: "head";
  id: string;
  status: number;
  contentType: string;
  gzip?: boolean;
  disposition?: string;
}
export interface Health {
  online: boolean;
  error: string;
  revision: number;
  lastSync: number;
  tools: string[];
}
export interface DeviceState {
  type: "state";
  tools: Record<string, Health>;
}
export type Frame =
  | Start
  | Head
  | DeviceState
  | { type: "chunk"; id: string; data: string }
  | { type: "ack" | "end" | "cancel"; id: string };
export function readFrame(bytes: Buffer | ArrayBuffer | Buffer[]): Frame {
  const frame = JSON.parse(bytes.toString());
  if (
    !frame ||
    typeof frame !== "object" ||
    (frame.type !== "state" && !idPattern.test(frame.id))
  )
    throw Error("协议错误");
  return frame;
}
export function send(ws: WebSocket, frame: Frame) {
  if (ws.readyState !== ws.OPEN) throw Error("Codex 连接已关闭");
  ws.send(JSON.stringify(frame));
}
export function gatewayOrigin(input: string) {
  const url = new URL(input);
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !(url.protocol === "https:" || (url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  )
    throw Error("请输入 HTTPS 服务端地址，仅回环地址可用 HTTP，不能包含路径或凭据");
  return url.origin;
}

// One acknowledged chunk in flight per direction bounds memory independently of file size.
export class Transfer {
  readonly input = new PassThrough({ highWaterMark: chunkSize });
  readonly controller = new AbortController();
  private ack?: { resolve: () => void; reject: (e: Error) => void };
  private received = 0;
  private receiving = false;
  private ended = false;
  private timer: NodeJS.Timeout;
  ws: WebSocket;
  id: string;
  limit: number;
  onAbort: (error: Error) => void;
  constructor(
    ws: WebSocket,
    id: string,
    limit: number,
    onAbort: (error: Error) => void,
  ) {
    this.ws = ws;
    this.id = id;
    this.limit = limit;
    this.onAbort = onAbort;
    this.timer = setTimeout(
      () => this.abort(new Error("Codex 请求超时")),
      240_000,
    );
    this.input.on("error", () => {});
  }
  accept(frame: Frame) {
    this.timer.refresh();
    if (frame.type === "ack") {
      this.ack?.resolve();
      this.ack = undefined;
    } else if (frame.type === "end" && !this.ended) {
      this.ended = true;
      this.input.end();
    } else if (
      frame.type === "chunk" &&
      !this.ended &&
      !this.receiving &&
      typeof frame.data === "string"
    ) {
      const data = Buffer.from(frame.data, "base64");
      this.received += data.length;
      if (!data.length || data.length > chunkSize || this.received > this.limit)
        return this.abort(new Error("传输超过限制"));
      this.receiving = true;
      this.input.write(data, (err) => {
        this.receiving = false;
        if (
          !err &&
          !this.controller.signal.aborted &&
          this.ws.readyState === this.ws.OPEN
        )
          send(this.ws, { type: "ack", id: this.id });
      });
    } else if (frame.type === "cancel")
      this.abort(new Error("对端已取消请求"), false);
    else this.abort(new Error("无效数据帧"));
  }
  async output(body: AsyncIterable<Uint8Array> | null, limit: number) {
    let sent = 0;
    if (body)
      for await (const bytes of body) {
        const data = Buffer.from(bytes);
        sent += data.length;
        if (sent > limit) throw Error("传输超过限制");
        for (let i = 0; i < data.length; i += chunkSize) {
          this.controller.signal.throwIfAborted();
          await new Promise<void>((resolve, reject) => {
            this.ack = { resolve, reject };
            send(this.ws, {
              type: "chunk",
              id: this.id,
              data: data.subarray(i, i + chunkSize).toString("base64"),
            });
          });
        }
      }
    send(this.ws, { type: "end", id: this.id });
  }
  abort(error: Error, notify = true) {
    if (this.controller.signal.aborted) return;
    clearTimeout(this.timer);
    this.controller.abort(error);
    this.ack?.reject(error);
    this.input.destroy(error);
    if (notify && this.ws.readyState === this.ws.OPEN)
      send(this.ws, { type: "cancel", id: this.id });
    this.onAbort(error);
  }
  done() {
    clearTimeout(this.timer);
  }
}
