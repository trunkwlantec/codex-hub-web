import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { FastifyInstance } from "fastify";
import { gatewayOrigin } from "../shared/link.ts";

export function tunnelListeners(app: FastifyInstance, origin: string) {
  const destination = gatewayOrigin(origin);
  if (!destination.startsWith("https:")) throw Error("隧道入口需要 HTTPS 域名");
  const portalHost = new URL(destination).hostname;
  const matchesPortal = (req: IncomingMessage) => req.headers.host?.toLowerCase().replace(/:\d+$/, "") === portalHost;
  const plainHttp = (req: IncomingMessage) => req.headers["x-forwarded-proto"]?.toString().toLowerCase() === "http";
  function redirect(req: IncomingMessage, res: ServerResponse) {
    const path = req.url?.startsWith("/") ? req.url : "/";
    res.writeHead(308, { location: destination + path }).end();
  }

  const tunnel = createServer((req, res) => {
    // An obsolete tunnel hostname must never act as a second login origin.
    const localProbe = req.url === "/healthz" && req.socket.remoteAddress === "127.0.0.1";
    if (!matchesPortal(req) && !localProbe) return res.writeHead(421).end();
    if (plainHttp(req)) return redirect(req, res);
    app.server.emit("request", req, res);
  });
  tunnel.on("upgrade", (req, socket, head) => {
    if (!matchesPortal(req)) return socket.end("HTTP/1.1 421 Misdirected Request\r\nConnection: close\r\n\r\n");
    if (plainHttp(req)) return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    app.server.emit("upgrade", req, socket, head);
  });
  app.addHook("preClose", async () => {
    tunnel.close();
    tunnel.closeAllConnections();
  });
  return {
    tunnel,
    async listen(address: string, tunnelPort = 8081) {
      await once(tunnel.listen(tunnelPort, address), "listening");
    },
  };
}
