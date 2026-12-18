import * as webpush from "web-push";
import { db, getSetting, setSetting, problem } from "./store.ts";
const vapid =
  JSON.parse(getSetting("vapid") || "null") || webpush.generateVAPIDKeys();
setSetting("vapid", JSON.stringify(vapid));
webpush.setVapidDetails(
  "mailto:" + (process.env.ALLOWED_LOGIN || "codex-web@localhost.invalid"),
  vapid.publicKey,
  vapid.privateKey,
);
export const pushKey = vapid.publicKey;
export function subscribe(body: any) {
  let url: URL;
  try {
    url = new URL(body.endpoint);
  } catch {
    throw problem("无效推送地址");
  }
  const allowed = [
    "fcm.googleapis.com",
    "push.apple.com",
    "push.services.mozilla.com",
    "notify.windows.com",
    "push.microsoft.com",
  ];
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !allowed.some(
      (h) => url.hostname === h || url.hostname.endsWith("." + h),
    ) ||
    !/^[\w-]{87}$/.test(body.keys?.p256dh) ||
    !/^[\w-]{22}$/.test(body.keys?.auth)
  )
    throw problem("无效推送订阅");
  db.prepare("INSERT OR REPLACE INTO subscriptions VALUES (?,?)").run(
    url.href,
    JSON.stringify(body),
  );
}
export const notifications = () =>
  db.prepare("SELECT * FROM events ORDER BY id DESC LIMIT 80").all();
export function notify(thread: string, turn: string, state: string) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const entry = db
      .prepare(
        "INSERT OR IGNORE INTO events(thread,turn,state,created) VALUES (?,?,?,?)",
      )
      .run(thread, turn, state, Date.now());
    if (entry.changes)
      db.prepare(
        "INSERT INTO deliveries(event,endpoint) SELECT ?,endpoint FROM subscriptions",
      ).run(entry.lastInsertRowid);
    db.exec("COMMIT");
    if (entry.changes) void deliver().catch(console.error);
    return !!entry.changes;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
let delivering = false;
export async function deliver() {
  if (delivering) return;
  delivering = true;
  try {
    const now = Date.now();
    db.prepare(
      "DELETE FROM deliveries WHERE event IN (SELECT id FROM events WHERE created < ?)",
    ).run(now - 86400000);
    const jobs = db
      .prepare(
        "SELECT d.*,s.payload,e.thread,e.state FROM deliveries d JOIN subscriptions s ON s.endpoint=d.endpoint JOIN events e ON e.id=d.event WHERE d.retryAt<=? ORDER BY d.event LIMIT 25",
      )
      .all(now);
    for (const job of jobs) {
      try {
        await webpush.sendNotification(
          JSON.parse(String(job.payload)),
          JSON.stringify({
            thread: job.thread,
            state: job.state,
            tag: String(job.event),
          }),
          { TTL: 86400, timeout: 12000 },
        );
        db.prepare("DELETE FROM deliveries WHERE event=? AND endpoint=?").run(
          job.event,
          job.endpoint,
        );
      } catch (e) {
        if ([404, 410].includes((e as any).statusCode)) {
          db.prepare("DELETE FROM subscriptions WHERE endpoint=?").run(
            job.endpoint,
          );
          db.prepare("DELETE FROM deliveries WHERE endpoint=?").run(
            job.endpoint,
          );
        } else {
          const delay = Math.min(
            3600000,
            30000 * 2 ** Math.min(Number(job.attempts), 8),
          );
          db.prepare(
            "UPDATE deliveries SET attempts=attempts+1,retryAt=? WHERE event=? AND endpoint=?",
          ).run(now + delay, job.event, job.endpoint);
        }
      }
    }
  } finally {
    delivering = false;
  }
}
