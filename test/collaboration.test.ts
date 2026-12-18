import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { portal } from "../gateway/app.ts";
import { connectDevice } from "../server/connector.ts";
import { collaborationCapability, fullAgentScope, scopedWritesCapability, wholeAgentCapability, wholeAgentScope } from "../shared/collaboration.ts";
import { codexApprovalCapability } from "../shared/codex-approval.ts";

test("whole-agent grants support scoped writes and stay independent of conversation grants", async t => {
  const directory = await mkdtemp(join(tmpdir(), "collaboration-test-"));
  const site = await portal({ directory, origin: "http://127.0.0.1" });
  const origin = await site.app.listen({ host: "127.0.0.1", port: 0 });
  const password = randomUUID();
  const owner = await site.store.createUser("owner", password);
  const writer = await site.store.createUser("writer", password);
  const reader = await site.store.createUser("reader", password);
  const other = await site.store.createUser("stranger", password);
  const sessions = new Map<string,string>();
  for (const user of [owner, writer, reader, other]) sessions.set(user.id, (await site.store.login(user.name, password)).token);
  const binding = site.store.enroll(site.store.issue(owner.id).code, "Codex");
  const thread = randomUUID(), hidden = randomUUID(), archived = randomUUID(), project = "shared-project";
  const approvalToken = randomUUID();
  const decisions: unknown[] = [];
  const actions: any[] = [], uploadScopes: string[] = [];
  const agent = connectDevice({ ...binding, origin }, { codex: {
    status: () => ({ online: true, error: "", revision: 1, lastSync: Date.now(),
      tools: ["web_codex_shares", collaborationCapability, scopedWritesCapability, wholeAgentCapability, codexApprovalCapability] }),
    async request({ path, method }, transfer) {
      if (path === "threads/" + thread + "/share") return Response.json({ title: "Existing session" });
      if (path === "collab/thread/" + thread) return Response.json({ canOperate: true });
      if (path === "collab/projects") return Response.json({ projects: [{ id: project, label: "Team", canOperate: true }] });
      if (path === "collab/projects/" + project + "/threads") return Response.json({ threads: [{ id: thread, title: "Existing", shared: true }] });
      if (path === "collab/projects/" + wholeAgentScope + "/threads") return Response.json({ threads: [{ id: thread }, { id: hidden }] });
      if (path === "collab/projects/" + wholeAgentScope + "/threads?archived=1") return Response.json({ threads: [{ id: archived }] });
      if (path === "collab/projects/" + wholeAgentScope + "/thread/" + hidden + "/history") return Response.json({ turns: [] });
      if (path === "threads") return Response.json({ threads: [{ id: thread }, { id: hidden }] });
      if (path === "approvals/" + thread) {
        if (method === "GET") return Response.json({ approvals: [{ token: approvalToken, command: "echo local" }] });
        const chunks = [];
        for await (const chunk of transfer.input) chunks.push(Buffer.from(chunk));
        decisions.push(JSON.parse(Buffer.concat(chunks).toString()));
        return Response.json({ ok: true });
      }
      if (path.startsWith("collab/uploads/")) {
        for await (const _ of transfer.input) { /* consume browser upload */ }
        uploadScopes.push(path);
        return Response.json({ id: randomUUID(), name: "test.txt" });
      }
      if (path.startsWith("collab/receipt/")) {
        const [, , grant, target, request] = path.split("/");
        const found = actions.find(action => action.id === request && action.grant === grant && (action.thread || "new") === target);
        return found ? Response.json({ state: "confirmed" }) : Response.json({ error: "未找到提交记录" }, { status: 404 });
      }
      if ((path === "collab/write" || path === "actions") && method === "POST") {
        const chunks = [];
        for await (const chunk of transfer.input) chunks.push(Buffer.from(chunk));
        const action = JSON.parse(Buffer.concat(chunks).toString());
        if (path === "actions") return Response.json(action);
        if (action.thread === hidden || (action.project !== project && !action.thread))
          return Response.json({ error: "未开放协作写入" }, { status: 403 });
        actions.push(action);
        return Response.json({ state: "confirmed", threadId: action.thread || randomUUID() });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    },
  } });
  t.after(async () => { agent.close(); await site.app.close(); await rm(directory, { recursive: true, force: true }); });
  for (let i = 0; i < 150 && !site.relay.peers.get(binding.id)?.tools.codex; i++) await delay(25);
  assert.ok(site.relay.peers.get(binding.id)?.tools.codex);
  const request = (user: typeof owner, url: string, payload?: object) => site.app.inject({
    method: payload ? "POST" : "GET", url, payload,
    headers: { cookie: "portal=" + sessions.get(user.id), "x-codex-web": "1" },
  });
  const manage = "/api/codex-shares/" + binding.id + "/" + thread;
  const first = await request(owner, manage, { username: writer.name, role: "operate" });
  assert.equal(first.statusCode, 200, first.body);
  const second = await request(owner, manage, { username: reader.name });
  const write = "/api/shared-codex/" + first.json().id;
  const read = "/api/shared-codex/" + second.json().id;
  const id = randomUUID(), payload = { id, prompt: "submit", threadId: hidden, action: "delete" };
  assert.equal((await request(reader, read + "/actions", payload)).statusCode, 403);
  assert.equal((await request(other, write + "/actions", payload)).statusCode, 404);
  assert.equal((await request(writer, write + "/actions", payload)).statusCode, 200);
  assert.equal(actions[0].thread, thread);
  assert.equal(actions[0].action, undefined);
  assert.equal((await request(writer, write + "/actions/" + id)).statusCode, 200);
  assert.equal((await request(reader, read + "/actions/" + id)).statusCode, 403);
  assert.equal((await request(owner, "/api/devices/" + binding.id + "/tools/codex/collab/write", payload)).statusCode, 404);
  assert.equal((await request(owner, manage + "/" + first.json().id + "/role", { role: "read" })).statusCode, 200);
  assert.equal((await request(writer, write + "/actions", payload)).statusCode, 403);

  const agentManage = "/api/devices/" + binding.id + "/collaboration";
  site.store.grantAgent(owner.id, binding.id, project, "Legacy project", writer, "read");
  const previous = (await request(writer, "/api/devices")).json().sharedAgents[0];
  assert.deepEqual((await request(writer, "/api/shared-agents/" + previous.id + "/threads")).json().threads.map((row: any) => row.id), [thread]);
  assert.equal((await request(owner, agentManage + "/" + project, { username: writer.name })).statusCode, 404);
  const fullAccess = { username: writer.name, access: "workbench" };
  assert.equal((await request(other, agentManage, fullAccess)).statusCode, 404);
  assert.equal((await request(owner, agentManage, { username: writer.name, role: "operate" })).statusCode, 400);
  site.store.grantAgent(owner.id, binding.id, wholeAgentScope, "Limited agent", writer, "operate");
  const limited = (await request(writer, "/api/devices")).json().sharedAgents.find((row: any) => row.project === wholeAgentScope);
  assert.equal((await request(reader, "/api/devices")).json().sharedAgents.length, 0);
  const group = "/api/shared-agents/" + limited.id;
  const workbench = group + "/workbench/codex";
  assert.equal((await request(writer, workbench + "/threads")).statusCode, 404);
  assert.deepEqual((await request(writer, group + "/threads")).json().threads.map((row: any) => row.id), [thread, hidden]);
  assert.deepEqual((await request(writer, group + "/threads?archived=1")).json().threads.map((row: any) => row.id), [archived]);
  assert.equal((await request(writer, group + "/thread/" + hidden + "/history")).statusCode, 200);
  assert.equal((await request(other, group + "/thread/" + hidden + "/history")).statusCode, 404);
  assert.equal((await request(writer, group + "/thread/" + hidden + "/actions", payload)).statusCode, 403);
  assert.equal((await request(writer, group + "/thread/" + thread + "/access")).json().canOperate, true);
  assert.deepEqual((await request(writer, group + "/projects")).json().projects.map((row: any) => row.id), [project]);
  const form = new FormData();
  form.set("file", new Blob(["sample"]), "test.txt");
  const upload = await fetch(origin + group + "/thread/" + thread + "/uploads", {
    method: "POST", body: form, headers: { cookie: "portal=" + sessions.get(writer.id), "x-codex-web": "1" },
  });
  assert.equal(upload.status, 200, await upload.text());
  assert.equal(uploadScopes[0], "collab/uploads/" + limited.id + "/" + thread);
  assert.equal((await request(writer, group + "/actions", { id: randomUUID(), prompt: "Start" })).statusCode, 400);
  assert.equal((await request(writer, group + "/actions", { id: randomUUID(), prompt: "Start", project: "another-project" })).statusCode, 403);
  assert.equal((await request(writer, group + "/actions", { id: randomUUID(), prompt: "Start", project })).statusCode, 200);
  assert.equal(actions.at(-1).project, project);
  assert.equal(actions.at(-1).thread, undefined);
  const order = ["shared:" + binding.id];
  assert.equal((await request(writer, "/api/account/tab-order", { order })).statusCode, 200);
  assert.deepEqual((await request(writer, "/api/devices")).json().tabOrder, order);
  assert.deepEqual((await request(owner, "/api/devices")).json().tabOrder, []);
  assert.equal((await request(owner, agentManage, fullAccess)).statusCode, 200);
  const list = (await request(writer, "/api/devices")).json().sharedAgents;
  assert.equal(list.length, 1);
  assert.equal(list[0].id, limited.id);
  assert.equal(list[0].project, fullAgentScope);
  const sent = (await request(owner, "/api/shared-codex")).json();
  assert.deepEqual(sent.outgoingAgents.map((row: any) => [row.id, row.name, row.tool]), [[limited.id, writer.name, "codex"]]);
  assert.equal(sent.outgoing.length, 2);
  assert.deepEqual((await request(writer, "/api/shared-codex")).json().outgoingAgents, []);
  assert.equal((await request(writer, "/api/shared-agents/" + previous.id + "/threads")).statusCode, 404);
  assert.equal((await request(writer, group + "/threads")).statusCode, 404);
  assert.deepEqual((await request(writer, workbench + "/threads")).json().threads.map((row: any) => row.id), [thread, hidden]);
  assert.equal((await request(reader, workbench + "/threads")).statusCode, 404);
  assert.equal((await request(writer, "/api/devices/" + binding.id + "/tools/codex/threads")).statusCode, 404);
  assert.equal((await request(writer, "/api/devices/" + binding.id + "/rename", { name: "Unauthorized" })).statusCode, 404);
  assert.equal((await request(writer, workbench + "/collab/write", payload)).statusCode, 404);
  const approvalPath = "/api/devices/" + binding.id + "/codex-approvals/" + thread;
  assert.equal((await request(writer, workbench + "/read-state/" + thread, {revision:"shared"})).statusCode, 403);
  assert.equal((await request(writer, approvalPath)).statusCode, 404);
  assert.equal((await request(writer, workbench + "/approvals/" + thread, { token: approvalToken, decision: "accept" })).statusCode, 404);
  assert.equal((await request(reader, group + "/approvals/" + thread)).statusCode, 404);
  assert.equal((await request(owner, approvalPath)).json().approvals[0].token, approvalToken);
  assert.equal((await request(owner, approvalPath, { token: approvalToken, decision: "acceptForSession" })).statusCode, 400);
  assert.deepEqual(decisions, []);
  assert.equal((await request(owner, approvalPath, { token: approvalToken, decision: "decline", command: "ignore" })).statusCode, 200);
  assert.deepEqual(decisions, [{ token: approvalToken, decision: "decline" }]);
  const rename = { id: randomUUID(), action: "rename", threadId: hidden, title: "Renamed" };
  assert.deepEqual((await request(writer, workbench + "/actions", rename)).json(), rename);
  const events = await fetch(origin + workbench + "/events", {
    headers: { cookie: "portal=" + sessions.get(writer.id) }, signal: AbortSignal.timeout(5_000),
  });
  assert.equal(events.status, 200);
  const stream = events.body!.getReader();
  assert.match(Buffer.from((await stream.read()).value!).toString(), /^data: /);
  const revoke = "/api/devices/" + binding.id + "/collaboration/grants/" + limited.id + "/revoke";
  assert.equal((await request(owner, revoke, {})).statusCode, 200);
  assert.equal((await stream.read()).done, true);
  assert.equal((await request(writer, workbench + "/actions", rename)).statusCode, 404);
  assert.equal((await request(writer, write + "/access")).statusCode, 200);
  assert.deepEqual((await request(owner, "/api/shared-codex")).json().outgoingAgents, []);
});
