import * as webpush from "web-push";
import { ECDH, randomUUID } from "node:crypto";
import { defaultPush, pushKinds, pushLabels, type PushKind, type PushSettings } from "../shared/push.ts";
import { isToolId, toolLabels, type ToolId } from "../shared/tools.ts";
import { idPattern } from "../shared/link.ts";
import { digest, fault, type Store } from "./store.ts";
import type { Relay } from "./relay.ts";

const eventKinds = new Map<string, PushKind>([
  ["任务完成", "complete"], ["等待输入", "input"], ["等待审批", "approval"],
  ["任务未完成", "failed"], ["任务失败", "failed"],
]);
type Subscription = { endpoint: string; keys: { auth: string; p256dh: string } };
type Event = { thread: string; turn: string; state: string; created: number; title?: string; count?: number };
type Target = { session: string; subscription: string; settings: string; since: number; name: string };
type Focus = {
  device: string; thread: string; tool: ToolId; timer: NodeJS.Timeout;
  pending?: { key: string; kind: PushKind; target: Target; payload: Message };
};
type Message = { title: string; body: string; tag: string; device?: string; thread?: string; tool?: ToolId };
export type PushTransport = (subscription: Subscription, message: Message, keys: webpush.VapidKeys) => Promise<unknown>;

function parseSubscription(value: any): Subscription {
  try {
    const url = new URL(value.endpoint);
    const { auth, p256dh } = value.keys;
    const allowed = ["fcm.googleapis.com", "web.push.apple.com", "push.services.mozilla.com", "notify.windows.com", "push.microsoft.com"];
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash ||
        url.pathname === "/" || url.href.length > 2048 ||
        !allowed.some(h => url.hostname === h || url.hostname.endsWith("." + h)) ||
        typeof auth !== "string" || !/^[\w-]{22}$/.test(auth) ||
        typeof p256dh !== "string" || !/^[\w-]{87}$/.test(p256dh)) throw Error();
    ECDH.convertKey(Buffer.from(p256dh, "base64url"), "prime256v1");
    return { endpoint: url.href, keys: { auth, p256dh } };
  } catch { throw fault(400, "浏览器订阅无效，请重新开启通知"); }
}

export class PortalPush {
  private store: Store;
  private relay: Relay;
  private keys: webpush.VapidKeys;
  private send: PushTransport;
  private timer: NodeJS.Timeout;
  private pending = new Map<string, NodeJS.Timeout>();
  private busy = new Set<string>();
  private visible = new Map<string, Focus>();
  private stopped = false;
  constructor(store: Store, relay: Relay, origin: string, transport?: PushTransport) {
    this.store = store;
    this.relay = relay;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS portal_push_key (id INTEGER PRIMARY KEY, keys TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS portal_push (
        session TEXT PRIMARY KEY REFERENCES sessions(hash) ON DELETE CASCADE,
        endpoint TEXT UNIQUE NOT NULL, subscription TEXT NOT NULL, settings TEXT NOT NULL, since INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS portal_push_seen (
        session TEXT NOT NULL REFERENCES portal_push(session) ON DELETE CASCADE,
        device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        event TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(session,device,event)
      );
    `);
    const row = store.db.prepare("SELECT keys FROM portal_push_key WHERE id=1").get();
    this.keys = row ? JSON.parse(String(row.keys)) : webpush.generateVAPIDKeys();
    if (!row) store.db.prepare("INSERT INTO portal_push_key VALUES(1,?)").run(JSON.stringify(this.keys));
    this.send = transport ?? ((subscription, payload, keys) => webpush.sendNotification(subscription,
      JSON.stringify(payload), { TTL: 300, timeout: 10000, urgency: "high",
        vapidDetails: { ...keys, subject: origin.startsWith("https:") ? origin : "mailto:aihub@localhost.invalid" } }));
    relay.onState = device => this.schedule(device);
    this.timer = setInterval(() => {
      store.db.prepare("DELETE FROM portal_push_seen WHERE at<?").run(Date.now() - 3600000);
      for (const id of relay.peers.keys()) this.schedule(id);
    }, 15000);
    this.timer.unref();
  }
  close() {
    this.stopped = true;
    clearInterval(this.timer);
    for (const timer of this.pending.values()) clearTimeout(timer);
    for (const view of this.visible.values()) clearTimeout(view.timer);
    this.visible.clear();
    this.relay.onState = undefined;
  }
  info(token: string) {
    const session = digest(token);
    const row = this.store.db.prepare("SELECT settings, endpoint FROM portal_push WHERE session=?").get(session);
    return { enabled: !!row, publicKey: this.keys.publicKey, settings: row ? JSON.parse(String(row.settings)) : defaultPush,
      audience: row ? digest(session + row.endpoint) : undefined };
  }
  save(token: string, body: any) {
    const session = digest(token);
    if (body?.enabled === false) {
      this.store.db.prepare("DELETE FROM portal_push WHERE session=?").run(session);
      this.endFocus(session);
      return this.info(token);
    }
    if (!pushKinds.every(k => typeof body?.settings?.[k] === "boolean")) throw fault(400, "通知选项无效");
    const settings = JSON.stringify(Object.fromEntries(pushKinds.map(k => [k, body.settings[k]])));
    if (body.subscription) {
      const sub = parseSubscription(body.subscription);
      this.store.db.prepare("INSERT OR REPLACE INTO portal_push VALUES(?,?,?,?,?)")
        .run(session, digest(sub.endpoint), JSON.stringify(sub), settings, Date.now());
    } else if (!this.store.db.prepare("UPDATE portal_push SET settings=? WHERE session=?").run(settings, session).changes)
      throw fault(409, "请先开启通知");
    for (const id of this.relay.peers.keys()) this.schedule(id);
    return this.info(token);
  }
  focus(token: string, body: any) {
    const session = digest(token);
    if (!body?.thread) this.endFocus(session);
    else if (typeof body.device === "string" && idPattern.test(body.device) && isToolId(body.tool) &&
        typeof body.thread === "string" && body.thread.length <= 100) {
      const old = this.visible.get(session);
      this.endFocus(session, old?.device === body.device && old?.tool === body.tool && old?.thread === body.thread);
      const timer = setTimeout(() => this.endFocus(session), 6000);
      timer.unref();
      this.visible.set(session, { device: body.device, thread: body.thread, tool: body.tool, timer });
    }
    return { ok: true };
  }
  // Never treat a focus report from before an event as proof the user saw it.
  // If the OS freezes the page without a blur, expiry releases the latest alert.
  private endFocus(session: string, confirmed = false) {
    const view = this.visible.get(session);
    if (!view) return;
    clearTimeout(view.timer);
    this.visible.delete(session);
    if (!view.pending || this.stopped) return;
    const { key, target, kind, payload } = view.pending;
    const current = this.targets(view.device).find(t => t.session === session);
    if (!current || current.since !== target.since || current.subscription !== target.subscription) return;
    this.record(current, view.device, key, confirmed || !JSON.parse(current.settings)[kind] ? undefined : payload);
  }
  private record(target: Target, device: string, key: string, payload?: Message) {
    const seen = this.store.db.prepare("INSERT OR IGNORE INTO portal_push_seen VALUES(?,?,?,?)")
      .run(target.session, device, key, Date.now());
    if (!seen.changes || !payload) return;
    void this.deliver(target.session, target.subscription, payload).catch(err => {
      if (!this.stopped && ![404, 410].includes(err?.statusCode))
        this.store.db.prepare("DELETE FROM portal_push_seen WHERE session=? AND device=? AND event=?")
          .run(target.session, device, key);
    });
  }
  async test(token: string) {
    const session = digest(token);
    const row = this.store.db.prepare("SELECT subscription FROM portal_push WHERE session=?").get(session);
    if (!row) throw fault(409, "请先开启通知");
    try {
      await this.deliver(session, String(row.subscription), { title: "AI Hub Web", body: "测试通知 · 消息通知已开启", tag: randomUUID() });
      return { ok: true };
    } catch { throw fault(502, "推送服务暂不可用，请检查网络或重新开启通知"); }
  }
  private async deliver(session: string, subscription: string, payload: Message) {
    const sub = JSON.parse(subscription);
    const message = { ...payload, audience: digest(session + digest(sub.endpoint)) };
    try { await this.send(sub, message, this.keys); }
    catch (e: any) {
      if (!this.stopped && [404, 410].includes(e?.statusCode))
        this.store.db.prepare("DELETE FROM portal_push WHERE session=? AND subscription=?").run(session, subscription);
      throw e;
    }
  }
  private schedule(device: string) {
    if (this.stopped || this.pending.has(device)) return;
    const timer = setTimeout(() => {
      this.pending.delete(device);
      void this.sync(device).catch(() => {});
    }, 900);
    this.pending.set(device, timer);
  }
  private targets(device: string) {
    return this.store.db.prepare(`SELECT p.*, d.name FROM devices d JOIN sessions s ON s.owner=d.owner
      JOIN portal_push p ON p.session=s.hash WHERE d.id=? AND s.expires>?`).all(device, Date.now()) as unknown as Target[];
  }
  async sync(device: string) {
    const peer = this.relay.peers.get(device);
    if (!peer || this.stopped || this.busy.has(device) || !this.targets(device).length) return;
    this.busy.add(device);
    try {
      for (const [tool, state] of Object.entries(peer.tools)) {
        if (!isToolId(tool) || !state.online) continue;
        const page = await this.relay.toolJson<{events: Event[]}>(peer, "notifications", undefined, AbortSignal.timeout(8000), tool);
        if (this.stopped || this.relay.peers.get(device) !== peer || !Array.isArray(page.events)) return;
        const events = page.events.slice(0, 80).filter(e => e && eventKinds.has(e.state) && typeof e.thread === "string" &&
          idPattern.test(e.thread) &&
          typeof e.turn === "string" && e.turn.length <= 128 && Number.isSafeInteger(e.created) &&
          e.created > Date.now() - 300000 && e.created <= Date.now() + 30000).sort((a,b) => b.created - a.created);
        const latest = new Map<string, Event>();
        for (const e of events) if (!latest.has(e.thread)) latest.set(e.thread, e);
        for (const e of [...latest.values()].slice(0, 12)) {
          if (this.stopped || this.relay.peers.get(device) !== peer) return;
          const key = digest(JSON.stringify([tool, e.thread, e.turn, e.state]));
          const kind = eventKinds.get(e.state)!;
          for (const target of this.targets(device)) {
            if (e.created < target.since) continue;
            if (this.store.db.prepare("SELECT 1 FROM portal_push_seen WHERE session=? AND device=? AND event=?")
              .get(target.session, device, key)) continue;
            const view = this.visible.get(target.session);
            const focused = view && view.device === device && view.tool === tool && view.thread === e.thread;
            if (!(JSON.parse(target.settings) as PushSettings)[kind]) {
              if (focused) view.pending = undefined;
              this.record(target, device, key);
              continue;
            }
            const title = typeof e.title === "string" ? e.title.replace(/[\r\n]/g, " ").slice(0, 72) : "";
            const label = kind === "input" && Number.isSafeInteger(e.count) && e.count! > 0
              ? "有 " + e.count + " 个问题等待回答" : pushLabels[kind];
            const payload = { title: "AI Hub Web · " + target.name, body: (title || toolLabels[tool]) + "\n" + label,
              tag: digest(target.session + device + tool + e.thread), device, thread: e.thread, tool };
            if (focused) view.pending = { key, kind, target, payload };
            else this.record(target, device, key, payload);
          }
        }
      }
    } finally { this.busy.delete(device); }
  }
}
