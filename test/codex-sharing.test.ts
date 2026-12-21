import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { portal } from "../gateway/app.ts";
import { connectDevice } from "../server/connector.ts";

test("Codex sharing validates recipients and isolates reads, assets and revocation", async t => {
  const directory = await mkdtemp(join(tmpdir(), "codex-sharing-"));
  let site = await portal({ directory, origin: "http://127.0.0.1" });
  const store = site.store;
  const origin = await site.app.listen({ host: "127.0.0.1", port: 0 });
  const password = randomUUID();
  const alice = await store.createUser("Alice", password);
  const login = async (name: string, admin = false) => {
    if (name !== alice.name) await store.createUser(name, password, admin);
    return (await store.login(name, password)).token;
  };
  const [owner, bob, cara, stranger, admin] = await Promise.all([
    login(alice.name), login("Bob"), login("Cara"), login("Other"), login("Admin", true),
  ]);
  const binding = store.enroll(store.issue(alice.id).code, "PC");
  const thread = randomUUID(), otherThread = randomUUID();
  const root = "threads/" + thread + "/share";
  const file = "a".repeat(64), preview = "b".repeat(64), otherFile = "c".repeat(64);
  const requests: string[] = [];
  const submissions: Record<string, unknown>[] = [];
  const receiptIds = new Set<string>();
  let message = "first reply";
  const questionTurn = randomUUID();
  const nativeToken = randomUUID();
  let openQuestion = false;
  let archivedAvailable = false;
  let finishSlow: (() => void) | undefined;
  const agent = connectDevice({ ...binding, origin }, { codex: {
    status: () => ({ online: true, error: "", lastSync: Date.now(), revision: 1, tools: ["web_codex_shares", "web_send_while_running","web_plan_mode","web_goal_mode","web_thread_goal"] }),
    async request({ path, method }, transfer) {
      requests.push(path);
      if (path === root) return Response.json({ title: "Shared work" });
      if (path === "threads/" + thread + "?view=recent") return Response.json({
        thread: { id: thread, archived: false, status: { type: "active", activeFlags: ["waitingOnUserInput"] } },
        ...(openQuestion ? {
          turns:[{id:questionTurn,status:"completed",items:[{id:"plan-item",proposedPlan:true,text:"private-tool-output"}]}],
          goal:{objective:"shared goal",status:"paused",tokensUsed:2,tokenBudget:null,private:"private-budget"},
          desktopQuestions:[{title:"Pick one",options:["A","B"],private:"hidden"}],
        } : {}),
        questions: [{ token: "private-token", questions: [{ question: "private-question" }] },
          {threadId:thread, turnId:questionTurn, token:nativeToken, questions:[{id:"pick",question:"Choose",options:[]}]},
          {threadId:thread, turnId:questionTurn, token:randomUUID(), questions:[{isSecret:true,id:"secret",question:"private-secret"}]}],
      });
      if (path === "threads/" + otherThread + "/share" && archivedAvailable)
        return Response.json({ title: "Archived work", canSend: false });
      if (path === "uploads" && method === "POST") {
        for await (const _ of transfer.input) { /* consume the upload */ }
        return Response.json({ id: randomUUID(), name: "example.txt" });
      }
      if (path === "actions" && method === "POST") {
        const chunks: Buffer[] = [];
        for await (const chunk of transfer.input) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
        submissions.push(body);
        receiptIds.add(String(body.id));
        return Response.json({ state: "confirmed", threadId: thread });
      }
      if (path.startsWith("actions/") && receiptIds.has(path.slice(8)))
        return Response.json({ state: "confirmed", threadId: thread });
      if (path === root + "/history" || path === root + "/history?cursor=page") {
        return Response.json({ title: "Shared work", nextCursor: "page", turns: [{ items: [{ text: message }] }] });
      }
      if (path === root + "/history?cursor=held") {
        await new Promise<void>(resolve => { finishSlow = resolve; });
        return Response.json({ title: "Shared work", turns: [{ items: [{ text: "late data" }] }] });
      }
      if (path === root + "/files/" + file)
        return new Response("result", { headers: { "Content-Disposition": "attachment; filename*=UTF-8''result.txt" } });
      if (path === root + "/previews/" + preview)
        return new Response("fixture", { headers: { "Content-Type": "image/png" } });
      return Response.json({ error: "不存在" }, { status: 404 });
    },
  } });
  t.after(async () => { finishSlow?.(); agent.close(); await site.app.close(); await rm(directory, { recursive: true, force: true }); });
  const until = Date.now() + 5000;
  while (!site.relay.peers.get(binding.id)?.tools.codex && Date.now() < until) await delay(20);
  assert.ok(site.relay.peers.get(binding.id)?.tools.codex);
  const manage = "/api/codex-shares/" + binding.id + "/" + thread;
  const inbox = "/api/shared-codex";
  const request = (token: string, url: string, payload?: object) => site.app.inject({
    method: payload ? "POST" : "GET", url, payload, headers: { cookie: "portal=" + token, "x-codex-web": "1" },
  });
  assert.equal((await request(stranger, manage, { username: "Bob" })).statusCode, 404);
  assert.equal((await request(owner, manage, { username: "missing" })).json().error, "找不到该用户");
  assert.equal((await request(owner, manage, { username: "Admin" })).statusCode, 400);
  assert.equal((await request(admin, inbox)).statusCode, 403);
  assert.deepEqual(requests, []);
  const invalid = await request(owner, "/api/codex-shares/" + binding.id + "/" + otherThread, { username: "Bob" });
  assert.equal(invalid.statusCode, 404);
  const first = await request(owner, manage, { username: " bob " });
  assert.equal(first.statusCode, 200, first.body);
  const grant = first.json().id;
  assert.equal((await request(owner, manage, { username: "Bob" })).json().error, "已共享给该用户");
  const second = await request(owner, manage, { username: "Cara" });
  assert.equal(second.statusCode, 200, second.body);
  const suffix = inbox + "/" + grant + "/";
  assert.deepEqual((await request(bob, inbox)).json().shares, [{ id: grant, title: "Shared work", ownerName: "Alice", role: "read" }]);
  assert.deepEqual((await request(stranger, inbox)).json().shares, []);
  assert.deepEqual((await request(bob, "/api/devices")).json().devices, []);
  assert.equal((await request(bob, suffix + "access")).json().canSendWhileRunning, false);
  assert.equal((await request(stranger, suffix + "history")).statusCode, 404);
  assert.equal((await request(bob, "/api/devices/" + binding.id + "/tools/codex/threads/" + thread)).statusCode, 404);
  assert.equal((await request(bob, suffix + "history", { action: "send" })).statusCode, 404);
  assert.equal((await request(bob, suffix + "actions")).statusCode, 404);
  assert.equal((await request(bob, suffix + "history?thread=" + otherThread)).statusCode, 400);
  assert.equal((await request(bob, suffix + "history")).json().turns[0].items[0].text, "first reply");
  message = "updated reply";
  assert.equal((await request(bob, suffix + "history?cursor=page")).json().turns[0].items[0].text, "updated reply");
  const output = await request(bob, suffix + "files/" + file);
  assert.equal(output.payload, "result");
  assert.match(String(output.headers["content-disposition"]), /result\.txt/);
  assert.equal((await request(bob, suffix + "previews/" + preview)).headers["content-type"], "image/png");
  assert.equal((await request(bob, suffix + "files/" + otherFile)).statusCode, 404);
  assert.equal((await request(owner, manage + "/access?writeMode=thread")).json().canOperate, true);
  archivedAvailable = true;
  assert.equal((await request(owner, "/api/codex-shares/" + binding.id + "/" + otherThread, {
    username: "Bob", role: "operate", writeMode: "thread",
  })).statusCode, 409);
  const changeRole = { role: "operate", writeMode: "thread" };
  const id = randomUUID(), prompt = "Continue in the original conversation";
  assert.equal((await request(bob, suffix + "actions", { id, prompt })).statusCode, 403);
  assert.equal((await request(owner, manage + "/" + grant + "/role", changeRole)).statusCode, 200);
  assert.equal((await request(owner, manage + "/" + second.json().id + "/role", changeRole)).statusCode, 200);
  assert.equal((await request(bob, suffix + "access")).json().canOperate, true);
  const attention = await request(bob, suffix + "access?checkInput=1");
  assert.deepEqual(attention.json(), { role: "operate", canOperate: true, canSendWhileRunning: true, attention: "input" });
  assert.equal((await request(stranger, suffix + "access?checkInput=1")).statusCode, 404);
  openQuestion = true;
  const input = await request(bob, suffix + "access?checkInput=1");
  assert.deepEqual(input.json(), {role:"operate",canOperate:true,canSendWhileRunning:true,attention:"input",
    questionTurn,questionStatus:"completed",desktopQuestions:[{title:"Pick one",options:["A","B"]}]});
  const form = new FormData();
  form.set("file", new Blob(["example"]), "example.txt");
  const uploaded = await fetch(origin + suffix + "uploads", { method: "POST", body: form,
    headers: { cookie: "portal=" + bob, "x-codex-web": "1" } });
  assert.equal(uploaded.status, 200);
  const attachment = (await uploaded.json()).id;
  const payload = { id, prompt, attachments: [attachment], action: "delete", threadId: otherThread, projectId: "different" };
  const otherGrant = inbox + "/" + second.json().id + "/";
  assert.equal((await request(cara, otherGrant + "actions", payload)).statusCode, 403);
  assert.equal((await request(stranger, suffix + "actions", payload)).statusCode, 404);
  assert.equal((await request(bob, suffix + "actions", payload)).statusCode, 200);
  assert.deepEqual(submissions[0], { id: submissions[0].id, prompt, action: "send", threadId: thread, attachments: [attachment] });
  assert.notEqual(submissions[0].id, id);
  assert.equal((await request(bob, suffix + "actions", { ...payload, id: id.toUpperCase() })).statusCode, 200);
  assert.equal(submissions[0].id, submissions[1].id);
  assert.equal((await request(bob, suffix + "actions/" + id)).statusCode, 200);
  assert.equal((await request(bob, suffix + "actions/" + submissions[0].id)).statusCode, 404);
  assert.equal((await request(cara, otherGrant + "actions/" + id)).statusCode, 404);
  assert.equal((await request(cara, otherGrant + "actions", { id, prompt })).statusCode, 200);
  assert.notEqual(submissions[0].id, submissions[2].id);
  const workbench = suffix + "access?checkInput=1&workbench=1";
  const meta = await request(bob,workbench);
  assert.equal(meta.statusCode,200);
  assert.ok(!meta.body.includes(nativeToken) && !meta.body.includes("private-") && !meta.body.includes(thread));
  const controls = meta.json().controls;
  assert.equal(controls.goal.objective,"shared goal");
  assert.deepEqual(controls.planItems,["plan-item"]);
  assert.equal(controls.questions.length,1);
  const commands = suffix + "commands";
  const answer = {id:randomUUID(), action:"answer",threadId:otherThread,token:controls.questions[0].token,answers:{pick:"yes"}};
  assert.equal((await request(cara,otherGrant+"commands",answer)).statusCode,409);
  assert.equal((await request(bob,commands,{...answer,token:nativeToken})).statusCode,409);
  assert.equal((await request(bob,commands,{...answer,action:"delete"})).statusCode,403);
  assert.equal((await request(bob,commands,{...answer,action:"approve"})).statusCode,403);
  assert.equal((await request(bob,commands,answer)).statusCode,200);
  assert.deepEqual(submissions.at(-1),{id:submissions.at(-1)!.id,threadId:thread,action:"answer",token:nativeToken,answers:{pick:"yes"}});
  const execute = {id:questionTurn,planTurn:questionTurn,action:"executePlan"};
  assert.equal((await request(bob,commands,{...execute,planTurn:randomUUID()})).statusCode,409);
  assert.equal((await request(bob,commands,execute)).statusCode,200);
  assert.deepEqual(submissions.at(-1),{...execute,threadId:thread});
  assert.equal((await request(bob,suffix+"actions/"+questionTurn)).statusCode,200);
  assert.equal((await request(bob,commands,{id:randomUUID(),action:"goalResume",tokenBudget:20,threadId:otherThread})).statusCode,200);
  assert.equal(submissions.at(-1)!.threadId,thread);
  assert.equal((await request(bob,suffix+"actions",{id:randomUUID(),prompt,model:"m",thinking:"high",mode:"plan"})).statusCode,200);
  assert.equal(submissions.at(-1)!.mode,"plan");
  assert.equal(submissions.at(-1)!.model,"m");
  assert.equal((await request(owner, manage + "/" + grant + "/role", { role: "read" })).statusCode, 200);
  assert.equal((await request(bob, suffix + "actions/" + id)).statusCode, 403);
  const readOnly = (await request(bob, suffix + "access?checkInput=1")).json();
  assert.equal(readOnly.attention,"input");
  assert.equal(readOnly.desktopQuestions,undefined);
  assert.equal((await request(bob,workbench)).json().controls,undefined);
  assert.equal((await request(bob,commands,answer)).statusCode,403);
  assert.equal((await request(bob,suffix+"models")).statusCode,403);
  assert.equal((await request(stranger,suffix+"events")).statusCode,404);
  assert.equal((await request(bob, suffix + "actions", {id:randomUUID(),prompt:"1. Pick one\n回答：A"})).statusCode,403);
  const pending = request(bob, suffix + "history?cursor=held");
  const deadline = Date.now() + 3000;
  while (!finishSlow && Date.now() < deadline) await delay(20);
  assert.ok(finishSlow);
  assert.equal((await request(stranger, manage + "/" + grant + "/revoke", {})).statusCode, 404);
  assert.equal((await request(owner, manage + "/" + grant + "/revoke", {})).statusCode, 200);
  assert.equal((await pending).statusCode, 503);
  finishSlow();
  assert.equal((await request(bob, suffix + "history")).statusCode, 404);
  assert.equal((await request(bob, suffix + "files/" + file)).statusCode, 404);
  assert.deepEqual((await request(bob, inbox)).json().shares, []);
  const remaining = inbox + "/" + second.json().id + "/history";
  assert.equal((await request(cara, remaining)).statusCode, 200);
  agent.close();
  await site.app.close();
  site = await portal({ directory, origin: "http://127.0.0.1" });
  assert.equal(site.store.sessionShareRequest(second.json().id, id), submissions[2].id);
  assert.equal((await request(cara, remaining)).json().error, "智能体离线");
  assert.equal((await request(bob, suffix + "history")).statusCode, 404);
  assert.equal((await request(owner, "/api/devices/" + binding.id + "/revoke", {})).statusCode, 200);
  assert.deepEqual((await request(cara, inbox)).json().shares, []);
});
