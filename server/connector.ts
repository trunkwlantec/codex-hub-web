import { Readable } from "node:stream";
import { allowedRoute } from "../shared/link.ts";
import type { Health } from "../shared/link.ts";
import type { LocalTool } from "../bridge/connection.ts";
export { connectDevice } from "../bridge/connection.ts";
export type { ConnectionConfig, LocalTool } from "../bridge/connection.ts";

export function codexTool(port: number, status: () => Health, localSecret?: string): LocalTool {
  return {
    status,
    async request(start, transfer) {
      if (!allowedRoute(start.tool, start.method, start.path))
        throw Error("不支持该操作");
      const headers = new Headers();
      if (localSecret) headers.set("x-local-connector", localSecret);
      const options: RequestInit & { duplex?: "half" } = {
        method: start.method,
        headers,
        redirect: "error",
        signal: transfer.controller.signal,
      };
      if (start.method === "POST") {
        headers.set("content-type", start.contentType);
        headers.set("x-codex-web", "1");
        options.body = Readable.toWeb(
          transfer.input,
        ) as ReadableStream<Uint8Array>;
        options.duplex = "half";
      }
      return fetch("http://127.0.0.1:" + port + "/api/" + start.path, options);
    },
  };
}
