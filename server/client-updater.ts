import { createHash, verify } from "node:crypto";
import { registerHooks } from "node:module";
import { readFileSync, renameSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { clientVersion } from "../shared/client-packages.ts";
import { updateModules, maxUpdateSize, type ClientUpdate, type UpdateTrust } from "../shared/client-update.ts";
import type { ConnectionConfig, LocalTool } from "../bridge/connection.ts";
import type { Hub } from "./hub.ts";
import type { AppServerCodex } from "./app-server-codex.ts";

function newer(a: string, b: string) {
  const v = a.split(".").map(Number), base = b.split(".").map(Number);
  return (v[0] - base[0] || v[1] - base[1] || v[2] - base[2]) > 0;
}

export function verifyUpdate(raw: string, trust: UpdateTrust): ClientUpdate {
  if (Buffer.byteLength(raw) > maxUpdateSize) throw Error("Update too large");
  const { payload, signature } = JSON.parse(raw);
  if (typeof payload !== "string" || typeof signature !== "string" ||
      !verify(null, Buffer.from(payload), trust.publicKey, Buffer.from(signature, "base64")))
    throw Error("Invalid release signature");
  const data = JSON.parse(payload);
  if (data.origin !== trust.origin || typeof data.version !== "string" ||
      !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(data.version) || typeof data.core !== "string" ||
      Object.keys(data.modules).length !== updateModules.length ||
      !updateModules.every(name => typeof data.modules[name] === "string"))
    throw Error("Invalid release");
  return data;
}

// Serve only verified bytes to the native TS loader. Resolve stable dependencies
// (SQLite, the App Server transport, approvals) to the original module singletons.
export async function prepareUpdate(update: ClientUpdate) {
  const hash = createHash("sha256").update(JSON.stringify(update)).digest("hex");
  const urls = new Map<string, string>();
  const sources = new Map<string, string>();
  for (const name of updateModules) {
    const url = new URL("./" + name + ".ts", import.meta.url).href;
    urls.set(url, url + "?release=" + hash);
    sources.set(urls.get(url)!, update.modules[name]);
  }
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (sources.has(context.parentURL ?? "") && specifier.startsWith("./")) {
        const url = urls.get(new URL(specifier, context.parentURL).href);
        if (url) return { url, shortCircuit:true };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (sources.has(url)) return { format:"module-typescript", source:sources.get(url)!, shortCircuit:true };
      return next(url, context);
    },
  });
  try {
    const load = (name: string) => import(urls.get(new URL("./" + name + ".ts", import.meta.url).href)!);
    const {Hub} = await load("hub");
    const {AppServerCodex} = await load("app-server-codex");
    const {codexTool} = await load("connector");
    return { Hub, AppServerCodex, codexTool } as {
      Hub: typeof import("./hub.ts").Hub;
      AppServerCodex: typeof import("./app-server-codex.ts").AppServerCodex;
      codexTool: typeof import("./connector.ts").codexTool;
    };
  } finally { hooks.deregister(); }
}

type Candidate = Awaited<ReturnType<typeof prepareUpdate>>;
export function switchBusiness(candidate: Candidate, hub: Hub, adapter: AppServerCodex,
  tools: {codex: LocalTool}, port: number, secret: string) {
  // Keep both live instances, event listeners, native RPCs and open conversations.
  // Never call a new transport constructor on the live connection.
  const before = [Object.getPrototypeOf(hub), Object.getPrototypeOf(adapter)];
  const previous = tools.codex;
  const restore = () => {
    Object.setPrototypeOf(hub, before[0]);
    Object.setPrototypeOf(adapter, before[1]);
    tools.codex = previous;
  };
  const sample = new candidate.AppServerCodex();
  const sampleHub = new candidate.Hub(sample);
  for (const [live, fresh] of [[hub,sampleHub], [adapter,sample]]) {
    if (Object.keys(fresh).some(key => !Object.hasOwn(live, key)) ||
        Object.getOwnPropertyNames(Object.getPrototypeOf(live)).some(key => !(key in fresh)))
      throw Error("Incompatible module state");
  }
  try {
    Object.setPrototypeOf(adapter, candidate.AppServerCodex.prototype);
    Object.setPrototypeOf(hub, candidate.Hub.prototype);
    tools.codex = candidate.codexTool(port, () => hub.status(), secret);
    const state = tools.codex.status();
    if (state.online !== hub.online || !state.tools.includes("web_codex_shares") ||
        typeof tools.codex.request !== "function" || !hub.updatingSafe || hub.desktop !== adapter)
      throw Error("Client self-check failed");
    return restore;
  } catch (error) { restore(); throw error; }
}

async function fetchUpdate(config: ConnectionConfig, version: string, signal: AbortSignal) {
  const response = await fetch(new URL("/api/client-update/windows", config.origin), {
    headers:{ Authorization:"Bearer " + config.token, "x-aihub-client-version":version, "x-codex-web":"1" },
    redirect:"error", signal:AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  if (response.status === 204) return { full:response.headers.get("x-aihub-full-version") };
  if (response.status !== 200 || !response.body) throw Error("Release endpoint unavailable");
  const bytes: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > maxUpdateSize) throw Error("Update too large");
    bytes.push(chunk);
  }
  return { raw:Buffer.concat(bytes).toString("utf8") };
}

type Status = "ready" | "checking" | "waiting" | "current" | "updated" | "manual" | "failed";
export class ClientUpdater {
  version = clientVersion;
  status: Status = "ready";
  latest = "";
  private checking?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private abort = new AbortController();
  private trust: UpdateTrust;
  private file: string;
  private config: ConnectionConfig;
  private idle: () => boolean;
  private activate: (candidate: Candidate) => () => void;
  private announce: (version:string) => void;
  constructor(trust: UpdateTrust, config: ConnectionConfig, dir: string,
    idle: () => boolean, activate: (candidate: Candidate) => () => void, announce: (version:string) => void) {
    if (trust.origin !== config.origin || new URL(config.origin).protocol !== "https:")
      throw Error("Client updates require the installed HTTPS origin");
    this.trust = trust;
    this.config = config;
    this.file = join(dir, "modules-" + trust.core + ".json");
    this.idle = idle;
    this.activate = activate;
    this.announce = announce;
  }
  async restore() {
    for (const file of [this.file, this.file + ".prev"]) {
      if (!existsSync(file)) continue;
      try {
        const release = verifyUpdate(readFileSync(file, "utf8"), this.trust);
        if (release.core !== this.trust.core || !newer(release.version, this.version)) continue;
        this.activate(await prepareUpdate(release));
        this.version = release.version;
        return;
      } catch { console.warn("缓存更新未通过校验，回退到上个可用版本。"); }
    }
  }
  start() {
    this.timer = setInterval(() => void this.check(), 300_000);
    void this.check();
  }
  stop() {
    this.abort.abort();
    clearInterval(this.timer);
  }
  check() {
    return this.checking ??= this.install().catch(() => {
      this.status = "failed";
      console.warn("在线更新失败，保留原版本，稍后自动重试。");
    }).finally(() => { this.checking = undefined; });
  }
  private async install() {
    const signal = this.abort.signal;
    this.status = "checking";
    const {raw, full} = await fetchUpdate(this.config, this.version, signal);
    if (raw === undefined) {
      this.latest = full && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(full) && newer(full,this.version) ? full : this.version;
      this.status = this.latest !== this.version ? "manual" : "current";
      return;
    }
    const release = verifyUpdate(raw, this.trust);
    this.latest = release.version;
    if (!newer(release.version, this.version)) { this.status = "current"; return; }
    if (release.core !== this.trust.core) { this.status = "manual"; return; }
    const candidate = await prepareUpdate(release);
    this.status = "waiting";
    // No await between the idle check, activation and commit: the event loop
    // cannot dispatch another request mid-switch.
    while (!this.idle()) await delay(150, undefined, {signal});
    signal.throwIfAborted();
    const rollback = this.activate(candidate);
    const tmp = this.file + ".tmp";
    try {
      writeFileSync(tmp, raw, {mode:0o600});
      if (existsSync(this.file)) {
        const old = readFileSync(this.file,"utf8");
        let valid = false;
        try { valid = verifyUpdate(old,this.trust).version === this.version; } catch { /* keep previous */ }
        if (valid) writeFileSync(this.file + ".prev", old, {mode:0o600});
      }
      renameSync(tmp, this.file);
    } catch (error) {
      rollback();
      rmSync(tmp, {force:true});
      throw error;
    }
    this.version = release.version;
    this.status = "updated";
    console.log("业务模块已在线更新至 v" + this.version);
    this.announce(this.version);
  }
}
