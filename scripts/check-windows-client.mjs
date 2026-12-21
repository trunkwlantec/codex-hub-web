// Set WINDOWS_CLIENT_DIR to the root of the extracted Windows release.
import assert from "node:assert/strict";
import { mkdtemp, cp, mkdir, writeFile, readFile, stat, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { portal } from "../gateway/app.ts";

const scratch = await mkdtemp(path.join(tmpdir(), "codex-windows-check-"));
const reserve = createServer();
reserve.listen(0, "127.0.0.1");
await once(reserve, "listening");
const port = reserve.address().port;
await new Promise(r => reserve.close(r));
const site = await portal({ directory: path.join(scratch, "portal"), origin: "http://127.0.0.1:" + port });
const origin = await site.app.listen({ host: "127.0.0.1", port });
const modelReply = "Windows client round trip confirmed. [Report](report.txt)";
let calls = 0;
let fixture = "chat";
let executions = 0;
const provider = createServer(async (req, res) => {
  if (!req.url?.endsWith("/responses")) { res.writeHead(404).end(); return; }
  for await (const chunk of req) { /* Local model fixture; no upstream requests. */ }
  calls++;
  const ask = fixture === "ask";
  const completeGoal = fixture === "finishGoal";
  if (ask) fixture = "plan";
  if (completeGoal) fixture = "chat";
  if (fixture === "execute") executions++;
  const text = fixture === "plan" ? "<proposed_plan>\n# Fixture plan\n\nVerify the result.\n</proposed_plan>" : modelReply;
  const item = ask || completeGoal ? {
    id: "fc_" + calls, type: "function_call", call_id: "call_" + calls, status: "completed",
    name: ask ? "request_user_input" : "update_goal",
    arguments: JSON.stringify(ask ? { questions: [{ id: "format", header: "Format", question: "Which output?",
      options: [{ label: "Text", description: "Plain text" }, { label: "JSON", description: "Structured" }] }] } : { status: "complete" }),
  } : { id: "msg_" + calls, type: "message", role: "assistant", status: "completed",
    content: [{ type: "output_text", text, annotations: [] }] };
  const response = { id: "resp_" + calls, object: "response", status: "completed", model: "gpt-5",
    output: [item], usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } };
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
    ...(!ask && !completeGoal ? [{ type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: text }] : []),
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ]) res.write("data: " + JSON.stringify(event) + "\n\n");
  res.end();
});
provider.listen(0, "127.0.0.1");
await once(provider, "listening");
if (process.platform !== "win32") throw Error("Run on Windows");
let child, browser, log = "";
async function stopClient() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, "exit");
  if (child.connected) {
    child.stdin.end();
    child.disconnect();
  } else child.kill();
  const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
  try { await exit; } finally { clearTimeout(timeout); }
}
async function waitFor(test, label, timeout = 90000) {
  const end = Date.now() + timeout;
  do {
    const value = await test();
    if (value) return value;
    if (child?.exitCode != null && label!=="disconnect") break;
    await delay(350);
  } while (Date.now() < end);
  throw Error(label + " failed. Installer output: " + log.slice(-800));
}
try {
  const folder = path.join(scratch, "client");
  await cp(process.env.WINDOWS_CLIENT_DIR, folder, { recursive: true });
  await writeFile(path.join(folder, "app/portal-origin.txt"), origin + "\n");
  const home = path.join(scratch, "home"), codex = path.join(home, ".codex"), data = path.join(home, "data");
  await mkdir(codex, { recursive: true });
  await writeFile(path.join(codex, "config.toml"), [
    'model = "gpt-5"', 'model_provider = "smoke"', '[model_providers.smoke]', 'name = "Local fixture"',
    'wire_api = "responses"', 'base_url = "http://127.0.0.1:' + provider.address().port + '/v1"',
    '[features]', 'plugins = false', '',
  ].join("\n"));
  const env = { ...process.env, HOME: home, CODEX_HOME: codex, CODEX_WEB_DATA: data, CODEX_WEB_WORKSPACE: path.join(home,"CodexProjects"), CODEX_WEB_BACKEND:"app-server", GIT_CONFIG_COUNT:"1", GIT_CONFIG_KEY_0:"protocol.allow", GIT_CONFIG_VALUE_0:"never", GIT_TERMINAL_PROMPT:"0" };
  const password = randomUUID();
  const owner = await site.store.createUser("member", password);
  const code = site.store.issue(owner.id).code;
  await mkdir(data,{recursive:true});
  await writeFile(path.join(data,"device.json"),JSON.stringify({...site.store.enroll(code,"Windows CLI"),origin}));
  const startClient = () => spawn(process.execPath, [path.join(folder,"app/bridge/main.ts")],
    {cwd:tmpdir(), env, windowsHide:true, stdio:["pipe","pipe","pipe","ipc"]});
  child = startClient();
  child.stdout.on("data", s => { log += s; }); child.stderr.on("data", s => { log += s; });
  const device = await waitFor(() => site.store.devices(owner.id).find(d => site.relay.peers.get(d.id)?.tools.codex?.online), "Windows enrollment");
  assert.match(log, /Codex Hub Client · 接入服务/);
  assert.match(log, /Codex Hub Client\.exe/);
  await waitFor(() => log.includes("正在连接聚合服务 " + origin) && log.includes("聚合服务已连接") && log.includes("本机 Codex 已就绪"), "connector status output");
  const bind = path.join(data, "device.json");
  const installed = JSON.parse(await readFile(path.join(folder, "app/package.json"), "utf8"));
  assert.equal(device.clientVersion, installed.version);
  assert.equal(JSON.parse(await readFile(bind)).id, device.id);
  const { token } = await site.store.login(owner.name, password);
  async function api(route, body) {
    const res = await fetch(origin + "/api/devices/" + device.id + "/tools/codex/" + route, {
      method: body ? "POST" : "GET", headers: { cookie: "portal=" + token, "content-type": "application/json", "x-codex-web": "1" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    return data;
  }
  const projects = await api("projects");
  assert.ok(Array.isArray((await api("models")).models));
  assert.ok(projects.projects.length);
  await writeFile(path.join(projects.projects[0].path,"report.txt"),"device report");
  const form = new FormData();
  form.append("file",new Blob(["uploaded on this device"]),"note.txt");
  const base=origin+"/api/devices/"+device.id+"/tools/codex/";
  const upload=await fetch(base+"uploads",{method:"POST",headers:{cookie:"portal="+token,"x-codex-web":"1"},body:form});
  const attachment=await upload.json();
  assert.equal(upload.status,200,JSON.stringify(attachment));
  assert.equal(await readFile(path.join(data,"uploads",attachment.id+".txt"),"utf8"),"uploaded on this device");
  const start = { id: randomUUID(), action: "create", attachments:[attachment.id], projectId: projects.projects[0].projectId, prompt: "Return a short greeting." };
  const receipt = await api("actions", start);
  const result = await waitFor(async () => {
    const r = await api("actions/" + start.id); return r.state === "confirmed" && r;
  }, "create receipt (" + JSON.stringify(receipt) + ")");
  const thread = result.threadId;
  await waitFor(async () => (await api("threads/" + thread)).turns.some(t => t.items.some(i => i.text === modelReply)), "Codex response");
  const item=(await api("threads/"+thread)).turns.flatMap(t=>t.items).find(i=>i.text===modelReply);
  assert.equal(item.files.length,1);
  const downloaded=await fetch(base+"files/"+item.files[0].id,{headers:{cookie:"portal="+token}});
  assert.equal(downloaded.status,200);
  assert.equal(await downloaded.text(),"device report");
  // The final message can reach the browser before Codex announces that the turn is idle.
  await waitFor(async () => {
    const row = (await api("threads")).threads.find(t => t.id === thread);
    return row && ["idle", "notloaded", "completed"].includes(String(row.status?.type).toLowerCase());
  }, "ready for a follow-up");
  const follow = { id: randomUUID(), action: "send", threadId: thread, prompt: "Greet me a second time." };
  await api("actions", follow);
  await waitFor(async () => (await api("actions/" + follow.id)).state === "confirmed", "followup receipt");
  await api("actions", follow);
  await waitFor(async () => (await api("threads/" + thread)).turns.filter(t => t.items.some(i => i.text === modelReply)).length === 2, "two replies");
  assert.equal(calls, 2);
  const localDb = new DatabaseSync(path.join(data, "web.sqlite"), { readOnly: true });
  assert.equal(localDb.prepare("SELECT status FROM requests WHERE id=?").get(follow.id).status, "confirmed");
  localDb.close();
  assert.equal(await stat(path.join(scratch, "portal/workbenches")).catch(() => undefined), undefined);
  await stopClient();
  await waitFor(()=>!site.relay.peers.has(device.id),"disconnect");
  child=startClient();
  child.stderr.on("data", s => { log += s; });
  await waitFor(() => site.relay.peers.get(device.id)?.tools.codex?.online, "reconnect");
  assert.equal((await api("actions/" + follow.id)).state, "confirmed");
  assert.equal((await api("threads/" + thread)).turns.length, 2);
  if (process.env.CHECK_CODEX_MODES === "1") {
    const health = await api("status");
    assert.ok(health.tools.includes("web_plan_mode"), "Plan preset must be advertised");
    assert.ok(health.tools.includes("web_thread_goal"), "Goals must be enabled on the test Codex");
    const read = () => api("threads/" + thread + "?view=recent");
    const write = (action, data) => api("actions", { id: randomUUID(), threadId: thread, action, ...data });
    let page;
    if (process.env.CHECK_MODE_UI === "1") {
      const { chromium } = await import("@playwright/test");
      browser = await chromium.launch({channel:"msedge", args:["--no-proxy-server"]});
      page = await browser.newPage({viewport:{width: 390, height: 844}});
      await page.context().addCookies([{name:"portal", value:token, url:origin}]);
      await page.goto(origin + "/?device=" + device.id + "&thread=" + thread);
    }
    fixture = "ask";
    if (page) {
      await page.getByRole("button", {name:"添加附件或选择模式"}).click();
      await page.getByRole("group", {name:"消息工具"}).getByRole("button", {name:"计划模式"}).click();
      await page.getByLabel("消息", {exact:true}).fill("Plan a local check. Ask which output to use.");
      await page.getByRole("button", {name:"发送消息", exact:true}).click();
    } else await write("send", { mode: "plan", prompt: "Plan a local check. Ask which output to use." });
    const question = await waitFor(async () => (await read()).questions?.[0], "native plan question", 20000);
    assert.equal(question.threadId, thread);
    assert.equal((await read()).questions[0].token, question.token);
    if (page) {
      await page.reload();
      await page.getByRole("radio", {name:/Text Plain text/}).check();
      await page.getByRole("button", {name:"提交回答"}).click();
    } else assert.equal((await write("answer", { token: question.token, answers: { format: "Text" } })).state, "confirmed");
    const planTurn = await waitFor(async () => {
      const detail = await read();
      const t = detail.turns[0];
      return detail.mode === "plan" && t?.status === "completed" && t.items.some(i => i.proposedPlan) && t.id;
    }, "confirmed plan document", 20000);
    fixture = "execute";
    const execute = { id: planTurn, action: "executePlan", threadId: thread, planTurn };
    if (page) await page.getByRole("button", {name:"实施计划",exact:true}).click();
    else await api("actions", execute);
    await waitFor(async () => (await read()).mode === "default", "execution acknowledged");
    await api("actions", execute);
    await waitFor(async () => (await read()).mode === "default" && executions === 1, "one execution in default mode");
    const goal = "Verify the package and report completion";
    if (page && health.tools.includes("web_goal_mode")) {
      await page.getByRole("button", {name:"添加附件或选择模式"}).click();
      await page.getByRole("group", {name:"消息工具"}).getByRole("button", {name:"目标模式"}).click();
      await page.getByLabel("消息", {exact:true}).fill(goal);
      await page.getByRole("button", {name:"发送消息",exact:true}).click();
      await waitFor(async () => (await read()).goal?.objective === goal, "goal created");
    } else if (page) {
      await page.getByRole("button", {name:"设置目标"}).click();
      await page.getByLabel("目标", {exact:true}).fill(goal);
      await page.getByLabel("Token 预算（可选）").fill("50000");
      await page.getByRole("button", {name:"开始目标"}).click();
      await page.getByRole("dialog").waitFor({state:"hidden"});
    } else assert.equal((await write("goalStart", { objective: goal, tokenBudget: 50000 })).state, "confirmed");
    assert.equal((await read()).goal?.objective, goal);
    assert.equal((await write("goalPause")).state, "confirmed");
    assert.equal((await read()).goal?.status, "paused");
    fixture = "finishGoal";
    assert.equal((await write("goalResume")).state, "confirmed");
    await waitFor(async () => (await read()).goal?.status === "complete", "native goal completion", 25000);
    assert.equal((await write("goalClear")).state, "confirmed");
    assert.equal((await read()).goal, null);
    console.log("PASS native plan question, answer, proposal, single execution, goal pause/resume/completion/clear");
  }
  console.log("PASS "+process.platform+" local workbench package, attachment, download, binding, create, resume, model replies, restart and local receipt. Real CLI with local model fixture.");
} catch(error) { console.error("Integration check:",error.message); throw error; } finally {
  await browser?.close();
  await stopClient();
  await site.app.close(); provider.closeAllConnections(); await new Promise(r => provider.close(r));
  await rm(scratch, { recursive: true, force: true, maxRetries:3,retryDelay:200 });
}
