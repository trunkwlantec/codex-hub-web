import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import type { ApprovalDecision, CodexApproval } from "../shared/codex-approval.ts";
import { idPattern } from "../shared/link.ts";

type Options = {
  root: string;
  timeoutMs?: number;
  device: string;
  origin: string;
  connected: () => boolean;
  current: (thread: string, turn: string) => Promise<boolean>;
  changed: (thread: string, turn: string, added: boolean) => void;
};
type Pending = { thread: string; turn: string; socket: Socket; challenge: string; card: CodexApproval & { expiresAt: number } };
const safe = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]|\r(?!\n)/.test(value);

// Only a connected, explicitly enabled Windows binding may broker approvals.
// Neither the desktop's request nor the user's decision is written to disk.
export class DesktopApprovals {
  private options: Options;
  private pending = new Map<string, Pending>();
  private sockets = new Set<Socket>();
  private server?: ReturnType<typeof createServer>;
  private timer: NodeJS.Timeout;
  private endpoint: string;
  private enabled: string;
  private key = "";
  constructor(options: Options) {
    this.options = options;
    this.endpoint = join(options.root, "endpoint.json");
    this.enabled = join(options.root, "enabled.json");
    this.timer = setInterval(() => this.update(), 500);
    this.update();
  }

  private available() {
    if (!this.options.connected() || !existsSync(this.enabled)) return false;
    try {
      const config = JSON.parse(readFileSync(this.enabled, "utf8"));
      return config.device === this.options.device && config.origin === this.options.origin;
    } catch { return false; }
  }

  private update() {
    if (!this.available()) { this.stop(); return; }
    if (this.server) return;
    const pipe = "\\\\.\\pipe\\codex-hub-" + randomUUID();
    const key = this.key = randomBytes(32).toString("hex");
    const server = this.server = createServer(socket => this.receive(socket, key));
    server.maxConnections = 16;
    server.on("error", () => { if (this.server === server) this.stop(); });
    server.listen(pipe, () => {
      if (this.server !== server) return;
      try {
        const tmp = this.endpoint + "." + randomUUID();
        writeFileSync(tmp, JSON.stringify({ pipe, key, device: this.options.device }), {flag: "wx", mode: 0o600});
        renameSync(tmp, this.endpoint);
      } catch { this.stop(); }
    });
  }

  private stop() {
    if (!this.server) return;
    this.server.close();
    this.server = undefined;
    for (const socket of this.sockets) socket.destroy();
    try {
      if (JSON.parse(readFileSync(this.endpoint, "utf8")).key === this.key) unlinkSync(this.endpoint);
    } catch { /* Already removed or superseded. */ }
    this.key = "";
  }

  close() { clearInterval(this.timer); this.stop(); }
  get active() { return this.pending.size > 0; }
  approvals(thread: string) {
    return [...this.pending.values()].filter(p => p.thread === thread && p.card.expiresAt > Date.now()).map(p => p.card);
  }
  private receive(socket: Socket, key: string) {
    this.sockets.add(socket);
    const token = randomUUID();
    const challenge = randomUUID();
    const sign = (value: string) => createHmac("sha256", key).update(value).digest("hex");
    let authenticated = false, received = false, data = "";
    const timeout = Math.min(this.options.timeoutMs ?? 90000, 90000);
    const expiresAt = Date.now() + timeout;
    const deadline = setTimeout(() => socket.destroy(), timeout);
    socket.setTimeout(3000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      clearTimeout(deadline);
      this.sockets.delete(socket);
      const row = this.pending.get(token);
      this.pending.delete(token);
      if (row) this.options.changed(row.thread, row.turn, false);
    });
    socket.setEncoding("utf8");
    socket.on("data", async chunk => {
      try {
        data += chunk;
        if (received || data.length > 66000 || this.key !== key) return socket.destroy();
        if (!data.includes("\n")) return;
        const line = data.slice(0,-1);
        data = "";
        if (!authenticated) {
          if (!idPattern.test(line)) return socket.destroy();
          authenticated = true;
          socket.write(JSON.stringify({challenge, proof: sign("server:" + line + ":" + challenge)}) + "\n");
          return;
        }
        received = true;
        const body = line.slice(64);
        if (line.slice(0,64) !== sign("request:" + challenge + ":" + body)) return socket.destroy();
        socket.setTimeout(8000);
        const {session_id: thread, turn_id: turn, tool_name, cwd, tool_input: input} = JSON.parse(body);
        if (typeof thread !== "string" || !idPattern.test(thread) || typeof turn !== "string" || !idPattern.test(turn) ||
            !["Bash","apply_patch"].includes(tool_name) || !safe(cwd,4096) || !cwd.trim() ||
            !safe(input?.command,32000) || !input.command.trim() ||
            (input.description != null && !safe(input.description,4096)) ||
            (input.sandbox_permissions != null && !safe(input.sandbox_permissions,128)) ||
            Object.keys(input).some(k => !["description","command","sandbox_permissions"].includes(k)) ||
            !this.available() || !await this.options.current(thread,turn) || socket.destroyed ||
            !this.available() || this.key !== key) return socket.destroy();
        if (this.approvals(thread).length > 0) return socket.destroy();
        socket.setTimeout(0);
        this.pending.set(token, { thread, turn, socket, challenge, card: {
          token, expiresAt, kind: tool_name === "Bash" ? "command" : "files",
          command: input.command, cwd, reason: input.description ?? undefined,
          permissions: input.sandbox_permissions || undefined,
          canAllow: true, canDeny: true, submitted: false,
        } });
        this.options.changed(thread, turn, true);
      } catch { socket.destroy(); }
    });
  }

  async decideApproval(thread: string, token: string, decision: ApprovalDecision) {
    const row = this.pending.get(token);
    const expired = () => Object.assign(Error("审批请求已失效，请刷新后核对。"), {statusCode:409});
    if (!row || row.thread !== thread || row.card.submitted || !["accept","decline"].includes(decision)) throw expired();
    row.card.submitted = true;
    try {
      if (!this.available() || !await this.options.current(thread, row.turn) || !this.available() ||
          row.socket.destroyed || !row.socket.writable || row.card.expiresAt <= Date.now()) throw expired();
      const proof = createHmac("sha256", this.key).update("decision:" + row.challenge + ":" + decision).digest("hex");
      row.socket.end(JSON.stringify({decision,proof}) + "\n");
    } catch {
      row.socket.destroy();
      throw expired();
    }
  }
}
