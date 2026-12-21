import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { PassThrough, Writable } from "node:stream";
import WebSocket, { WebSocketServer } from "ws";

const limit = 64 * 1024 * 1024;
const loopback = "127.0.0.1";

// One WS frame is one JSON-RPC packet. Reuse the existing stdio RPC dispatcher,
// including pending approval IDs, rather than multiplexing two clients' IDs.
export class SharedTransport extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stdin: Writable;
  private socket: WebSocket;
  constructor(socket: WebSocket) {
    super();
    this.socket = socket;
    this.stdin = new Writable({
      write(chunk, _, done) {
        socket.send(chunk.toString().trimEnd(), done);
      },
      final(done) { socket.close(); done(); },
    });
    socket.on("message", (raw, binary) => {
      if (binary) return socket.terminate();
      this.stdout.write(raw.toString() + "\n");
    });
    socket.once("close", () => { this.stdout.end(); this.emit("exit"); });
  }
  kill() { this.socket.terminate(); }
}

// The packaged desktop cannot set Authorization. Only its launcher receives
// this per-run capability, never the browser, device heartbeat or log.
export async function desktopRelay(secret: string, connect: () => Promise<WebSocket>) {
  if (!/^[a-f0-9]{64}$/.test(secret)) throw Error("Invalid desktop capability");
  const server = createServer((_, res) => { res.writeHead(404); res.end(); });
  const relay = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: limit });
  let busy = false, attached = false, closed = false;
  let upstream: WebSocket | undefined;
  server.listen(0, loopback);
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  server.on("upgrade", (req, socket, head) => {
    if (closed || busy || req.headers.origin !== undefined || req.headers.host !== loopback + ":" + port ||
        req.url !== "/" + secret || req.headers.upgrade?.toLowerCase() !== "websocket") {
      socket.destroy();
      return;
    }
    busy = true;
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      busy = attached = false;
      upstream?.terminate();
      upstream = undefined;
    });
    void connect().then(peer => {
      if (closed || socket.destroyed) { peer.terminate(); return; }
      upstream = peer;
      peer.once("close", () => socket.destroy());
      relay.handleUpgrade(req, socket, head, desktop => {
        desktop.on("error", () => desktop.terminate());
        desktop.once("close", () => peer.terminate());
        const forward = (target: WebSocket, data: WebSocket.RawData, binary: boolean) => {
          if (binary || target.readyState !== WebSocket.OPEN || target.bufferedAmount > limit) {
            peer.terminate(); desktop.terminate(); return;
          }
          target.send(data, { binary: false });
        };
        let initId: unknown;
        desktop.on("message", (data, binary) => {
          if (!attached) {
            try {
              const msg = JSON.parse(data.toString());
              if (msg.method === "initialize" && msg.id != null) initId = msg.id;
            } catch { desktop.terminate(); return; }
          }
          forward(peer, data, binary);
        });
        peer.on("message", (data, binary) => {
          if (!attached && initId !== undefined) {
            try {
              const msg = JSON.parse(data.toString());
              if (!msg.method && msg.id === initId && msg.result) attached = true;
            } catch { desktop.terminate(); return; }
          }
          forward(desktop, data, binary);
        });
      });
    }).catch(() => socket.destroy());
  });
  return {
    port,
    get attached() { return attached; },
    close() {
      closed = true;
      for (const ws of relay.clients) ws.terminate();
      upstream?.terminate();
      relay.close();
      server.close();
    },
  };
}

// Desktop normally prefers MXC on supported Windows machines. When Hub
// starts the process, Codex otherwise falls back to the legacy setup flow.
// Leave explicit preferences and all session permission decisions to Codex.
export async function sharedSandboxArgs(home: string): Promise<string[]> {
  try {
    const config = await readFile(join(home, "config.toml"), "utf8");
    if (/\bprefer_mxc\b/.test(config)) return [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return [];
  }
  return ["-c", "features.prefer_mxc=true"];
}

export async function startSharedServer(binary: string, secret: string, onExit: () => void) {
  const token = randomBytes(32).toString("hex");
  const digest = createHash("sha256").update(token).digest("hex");
  const sandboxArgs = process.platform === "win32"
    ? await sharedSandboxArgs(process.env.CODEX_HOME || join(homedir(), ".codex")) : [];
  const child = spawn(binary, ["app-server", ...sandboxArgs, "--listen", "ws://127.0.0.1:0",
    "--ws-auth", "capability-token", "--ws-token-sha256", digest],
    { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  let stopped = false;
  let relay: Awaited<ReturnType<typeof desktopRelay>> | undefined;
  const close = () => {
    if (stopped) return;
    stopped = true;
    relay?.close();
    child.kill();
  };
  try {
    // Let the OS reserve the port for the actual server. Never log its stderr.
    const url = await new Promise<string>((resolve, reject) => {
      const fail = () => {
        clearTimeout(timer);
        reject(Error("无法启动共享 App Server，请更新 Codex 或改用桌面模式。"));
      };
      const timer = setTimeout(fail, 12000);
      child.once("error", fail);
      child.once("exit", () => {
        clearTimeout(timer);
        fail();
        if (relay && !stopped) { close(); onExit(); }
      });
      const lines = createInterface({ input: child.stderr });
      lines.on("line", line => {
        const endpoint = /^\s*listening on: (ws:\/\/127\.0\.0\.1:\d{1,5})\s*$/.exec(line);
        if (!endpoint) return;
        clearTimeout(timer);
        lines.close();
        child.stderr.resume();
        resolve(endpoint[1]);
      });
    });
    const connect = async () => {
      if (stopped || child.exitCode !== null) throw Error("App Server 已退出");
      const ws = new WebSocket(url, { headers: { Authorization: "Bearer " + token },
        handshakeTimeout: 5000, perMessageDeflate: false, maxPayload: limit });
      ws.on("error", () => ws.terminate());
      await once(ws, "open");
      return ws;
    };
    relay = await desktopRelay(secret, connect);
    if (child.exitCode !== null) throw Error("App Server 已退出");
    return {
      port: relay.port,
      get attached() { return relay!.attached; },
      open: async () => new SharedTransport(await connect()),
      close,
    };
  } catch (err) { close(); throw err; }
}

export type SharedServer = Awaited<ReturnType<typeof startSharedServer>>;
