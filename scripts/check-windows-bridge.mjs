// Verify two isolated bridge registrations against a running Windows Desktop without writing to its conversations.
import { portal } from "../gateway/app.ts";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

const scratch = await mkdtemp(path.join(tmpdir(), "codex-bridge-check-"));
const { app, store, relay } = await portal({
  directory: path.join(scratch, "gateway"),
  origin: "http://127.0.0.1",
});
const url = await app.listen({ host: "127.0.0.1", port: 0 });
const children = [];
try {
  const source = new DatabaseSync(
    path.join(
      process.env.LEGACY_DATA ||
        path.join(process.env.LOCALAPPDATA, "AIHubWebOSS"),
      "web.sqlite",
    ),
    { readOnly: true },
  );
  const settings = source
    .prepare(
      "SELECT key,value FROM settings WHERE key IN ('controller','controller-marker')",
    )
    .all();
  source.close();
  assert.equal(
    settings.length,
    2,
    "An existing Desktop controller is required",
  );
  const password = randomUUID(),
    user = await store.createUser("member", password),
    second = await store.createUser("another", password);
  const { token } = await store.login(user.name, password);
  const other = (await store.login(second.name, password)).token;
  const devices = [];
  for (const label of ["home", "office"]) {
    const data = path.join(scratch, label);
    await mkdir(data);
    const db = new DatabaseSync(path.join(data, "web.sqlite"));
    db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)");
    for (const row of settings)
      db.prepare("INSERT INTO settings VALUES(?,?)").run(row.key, row.value);
    db.close();
    const cfg = store.enroll(store.issue(user.id).code, label);
    devices.push(cfg.id);
    await writeFile(
      path.join(data, "device.json"),
      JSON.stringify({ ...cfg, origin: url }),
    );
    children.push(
      spawn(process.execPath, [process.env.BRIDGE_ENTRY || "bridge/main.ts"], {
        env: {
          ...process.env,
          CODEX_WEB_DATA: data,
          CODEX_WEB_WORKSPACE: path.join(data, "workspace"),
        },
        stdio: "ignore",
        windowsHide: true,
      }),
    );
  }
  for (
    let i = 0;
    i < 160 && !devices.every((id) => relay.peers.get(id)?.tools.codex?.online);
    i++
  )
    await delay(500);
  assert.ok(
    devices.every((id) => relay.peers.get(id)?.tools.codex?.online),
    JSON.stringify(devices.map((id) => relay.peers.get(id)?.tools.codex)),
  );
  const api = (id, route, body, session = token) =>
    fetch(url + "/api/devices/" + id + "/tools/codex/" + route, {
      method: body ? "POST" : "GET",
      headers: { cookie: "portal=" + session, "x-codex-web": "1" },
      body,
    });
  const [a, b] = devices;
  const thread = (await (await api(a, "threads?limit=1")).json()).threads[0];
  const detail = await (await api(a, "threads/" + thread.id)).json();
  assert.equal(detail.thread.id, thread.id);
  assert.ok(detail.turns.length);
  assert.equal(
    (await api(a, "threads/" + thread.id, undefined, other)).status,
    404,
  );
  for (const [index, id] of devices.entries()) {
    const body = new FormData();
    const bytes = "a".repeat(550000) + index;
    body.append("file", new Blob([bytes]), "check.txt");
    const res = await api(id, "uploads", body),
      data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    const f = path.join(
      scratch,
      index ? "office" : "home",
      "uploads",
      data.id + ".txt",
    );
    assert.equal(await readFile(f, "utf8"), bytes);
  }
  console.log(
    "PASS Windows Desktop history, two bridges, account isolation and device-scoped multipart uploads",
  );
} finally {
  for (const c of children) {
    if (c.exitCode !== null || c.signalCode !== null) continue;
    const ended = once(c, "exit");
    c.kill();
    await ended;
  }
  await app.close();
  await rm(scratch, {
    recursive: true,
    force: true,
    maxRetries: 12,
    retryDelay: 500,
  });
}
