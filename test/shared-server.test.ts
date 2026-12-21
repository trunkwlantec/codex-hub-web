import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket, { WebSocketServer } from "ws";
import { desktopRelay, SharedTransport, sharedSandboxArgs } from "../bridge/shared-server.ts";
import { AppServer } from "../bridge/stdio.ts";

test("shared Windows startup prefers MXC without changing permission policy or explicit preferences", async t => {
  const dir = await mkdtemp(join(tmpdir(), "hub-sandbox-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.toml");
  const defaults = ["-c", "features.prefer_mxc=true"];
  assert.deepEqual(await sharedSandboxArgs(dir), defaults);
  const config = 'approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n[windows]\nsandbox = "elevated"\n';
  await writeFile(path, config);
  assert.deepEqual(await sharedSandboxArgs(dir), defaults);
  assert.equal(await readFile(path, "utf8"), config);
  for (const pref of ["[features]\nprefer_mxc = false", "features.prefer_mxc=true"]) {
    await writeFile(path, pref);
    assert.deepEqual(await sharedSandboxArgs(dir), []);
  }
});

async function waitFor(condition: () => boolean) {
  for (let i = 0; i < 100 && !condition(); i++) await delay(10);
  assert.ok(condition());
}

test("shared desktop accepts one local capability, blocks browser origins and tracks real initialization", async t => {
  const service = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(service, "listening");
  const connect = async () => {
    const ws = new WebSocket("ws://127.0.0.1:" + (service.address() as AddressInfo).port);
    await once(ws, "open");
    return ws;
  };
  const secret = randomBytes(32).toString("hex");
  const relay = await desktopRelay(secret, connect);
  t.after(() => {
    relay.close();
    for (const ws of service.clients) ws.terminate();
    service.close();
  });
  const url = "ws://127.0.0.1:" + relay.port + "/" + secret;
  await assert.rejects(once(new WebSocket(url + "x"), "open"));
  await assert.rejects(once(new WebSocket(url, { origin: "https://example.test" }), "open"));
  assert.equal(service.clients.size, 0);
  service.on("connection", ws => ws.on("message", data => {
    const { id } = JSON.parse(data.toString());
    ws.send(JSON.stringify({ id, result: { userAgent: "mock" } }));
  }));
  for (let i = 0; i < 2; i++) {
    const desktop = new WebSocket(url);
    await once(desktop, "open");
    assert.equal(relay.attached, false);
    await assert.rejects(once(new WebSocket(url), "open"));
    desktop.send(JSON.stringify({ id: 0, method: "initialize", params: {} }));
    await once(desktop, "message");
    assert.equal(relay.attached, true);
    desktop.close();
    await once(desktop, "close");
    await waitFor(() => !relay.attached);
  }
});

test("shared RPC joins only active threads once, clears resolved approvals and accepts one answer", async t => {
  const service = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(service, "listening");
  const shared = {
    attached: true, port: 0, close() {},
    async open() {
      const ws = new WebSocket("ws://127.0.0.1:" + (service.address() as AddressInfo).port);
      await once(ws, "open");
      return new SharedTransport(ws);
    },
  };
  const hub = new AppServer(undefined, false, true, shared);
  const replies: any[] = [];
  let resumes = 0;
  t.after(() => {
    hub.close();
    for (const ws of service.clients) ws.terminate();
    service.close();
  });
  const threadId = "shared-thread";
  const params = { threadId, turnId: "turn", itemId: "item", cwd: "fixture", command: "test" };
  service.on("connection", ws => ws.on("message", data => {
    const msg = JSON.parse(data.toString());
    if (!msg.method) { replies.push(msg); return; }
    if (msg.id === undefined) return;
    if (msg.method === "thread/resume") {
      resumes++;
      ws.send(JSON.stringify({ id: "a", method: "item/commandExecution/requestApproval", params }));
      for (let i = 0; i < 2; i++) ws.send(JSON.stringify({ id: "q", method: "item/tool/requestUserInput",
        params: { ...params, questions: [{ id: "x", question: "Example?" }] } }));
    }
    ws.send(JSON.stringify({ id: msg.id, result: { data: [] } }));
  }));
  await hub.call("thread/list", {});
  await hub.joinActive({ id: threadId, status: { type: "notLoaded" } });
  assert.equal(resumes, 0);
  const active = { id: threadId, status: { type: "active" } };
  await Promise.all([hub.joinActive(active), hub.joinActive(active)]);
  assert.equal(resumes, 1);
  const approval = hub.approvalsFor(threadId)[0];
  assert.equal(approval.kind, "command");
  assert.equal(replies.length, 0);
  const peer = [...service.clients][0];
  peer.send(JSON.stringify({ method: "serverRequest/resolved", params: { threadId, requestId: "a" } }));
  await waitFor(() => !hub.approvalsFor(threadId).length);
  await assert.rejects(hub.decideApproval(threadId, approval.token, "decline"));
  assert.equal(hub.questions(threadId).length, 1);
  const question = hub.questions(threadId)[0];
  await hub.answer(threadId, question.token, { x: "local" });
  await assert.rejects(hub.answer(threadId, question.token, { x: "again" }));
  await waitFor(() => replies.length === 1);
  assert.deepEqual(replies[0], { id: "q", result: { answers: { x: { answers: ["local"] } } } });
  peer.terminate();
  await waitFor(() => !hub.ready);
  await hub.call("thread/list", {});
  await hub.joinActive(active);
  assert.equal(resumes, 2);
  assert.equal(replies.length, 1);
});
