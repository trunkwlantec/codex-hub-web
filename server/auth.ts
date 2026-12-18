import type { IncomingMessage } from "node:http";
import { isIPv4, type Socket } from "node:net";
import { hostname } from "node:os";
import { tailnetV4, tailnetVerifier } from "./tailnet.ts";

type Request = Pick<IncomingMessage, "headers" | "method"> & {
  socket: Pick<Socket, "localAddress" | "remoteAddress" | "remotePort">;
};
export function createAuthorizer(
  port: number,
  allowedLogin: string,
  publicOrigin: string,
  verifyTailnet = tailnetVerifier(allowedLogin),
) {
  const published = publicOrigin ? new URL(publicOrigin) : undefined;
  const machine = hostname().toLowerCase();
  return async ({ headers, method, socket }: Request) => {
    const host = headers.host?.toLowerCase();
    const origin = headers.origin?.toLowerCase();
    const peer = socket.remoteAddress;
    if (!host || !peer || !isIPv4(peer)) return false;
    const loopback =
      peer.startsWith("127.") && socket.localAddress?.startsWith("127.");
    const login = headers["tailscale-user-login"];
    const viaServe = login !== undefined || host === published?.host;
    const writes = !["GET", "HEAD", "OPTIONS"].includes(method ?? "");
    if (writes && headers["x-codex-web"] !== "1") return false;

    if (viaServe) {
      // Only the local Serve proxy may assert an account in a header.
      return !!(
        loopback &&
        published &&
        allowedLogin &&
        [published.host, "localhost:" + port, "127.0.0.1:" + port].includes(
          host,
        ) &&
        typeof login === "string" &&
        login.toLowerCase() === allowedLogin.toLowerCase() &&
        (!writes || origin === undefined || origin === published.origin)
      );
    }

    const suffix = ":" + port;
    const name = host.endsWith(suffix)
      ? host.slice(0, -suffix.length)
      : port === 80
        ? host
        : "";
    if (!(
      isIPv4(name) ||
      name === machine ||
      name === machine + ".local" ||
      (loopback && name === "localhost")
    ))
      return false;
    const tailnet = tailnetV4(peer);
    if (writes) {
      const expected = new URL("http://" + host).origin;
      if (origin === undefined ? !loopback && !tailnet : origin !== expected)
        return false;
    }
    if (tailnet)
      return !!socket.remotePort && verifyTailnet(peer, socket.remotePort);
    return !!loopback;
  };
}
