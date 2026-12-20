import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { DesktopApprovals } from "../server/desktop-approvals.ts";

async function until(fn: () => boolean) {
  for (let i = 0; i < 160; i++) {
    if (fn()) return;
    await sleep(35);
  }
  assert.fail("Timed out waiting for approval state");
}

test("Windows opt-in, isolated hook process, exact turn, decision, expiration and fallback", {skip:process.platform !== "win32"}, async t => {
  const data = mkdtempSync(join(tmpdir(), "hub approval 测试 "));
  const home = join(data,"codex"), root = join(data,"web-approval"), file = join(home,"hooks.json");
  mkdirSync(home);
  const device = randomUUID(), other = randomUUID(), thread = randomUUID(), turn = randomUUID();
  const env = {...process.env, CODEX_HOME:home,CODEX_WEB_DATA:data};
  const original = {hooks:{PermissionRequest:[{matcher:"other", hooks:[]}],Stop:[]}};
  writeFileSync(file, JSON.stringify(original));
  writeFileSync(join(data,"device.json"), JSON.stringify({id:device,origin:"https://hub.example"}));
  const configure = (action:string) => execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass",
    "-File",resolve("scripts/approvals.ps1"),"-Tool","codex","-Action",action], {env,windowsHide:true});
  let connected = true, current = true;
  const endpoint = join(root,"endpoint.json");
  process.env.CODEX_WEB_DATA = data;
  const { db } = await import("../server/store.ts");
  const { Hub } = await import("../server/hub.ts");
  const hub = new Hub({ caller:randomUUID(), tools:new Map(), ready:true, modelFields:{}, async call(method, args) {
    assert.equal(method,"read_thread");
    assert.equal(args?.threadId,thread);
    return {thread:{id:thread}, turns:[{id:turn,status:current ? "inProgress" : "completed"}]};
  }});
  hub.online = true;
  hub.threads = [{id:thread,hostId:"local",kind:"codex",status:{type:"active"}}];
  const options = {root,device,origin:"https://hub.example",connected:() => connected,
    current:(id:string, active:string) => hub.currentDesktopTurn(id,active),
    changed:(id:string,active:string,added:boolean) => hub.approvalChanged(id,active,added)};
  let broker = hub.desktopApprovals = new DesktopApprovals(options);
  t.after(() => {broker.close(); db.close(); rmSync(data,{recursive:true,force:true});});
  assert(!existsSync(endpoint));
  assert(!hub.status().tools.includes("web_codex_approvals"));
  configure("Enable");
  configure("Enable");
  await until(() => existsSync(endpoint));
  const entries = JSON.parse(readFileSync(file,"utf8")).hooks.PermissionRequest;
  assert.equal(entries.length,2);
  const command = entries[1].hooks[0].command;
  const input = {hook_event_name:"PermissionRequest",session_id:thread,turn_id:turn,tool_name:"Bash",
    tool_input:{command:"echo 测试",description:"Check this",sandbox_permissions:"require_escalated"},cwd:data};
  function run(patch:Record<string,unknown>={}, shell: "direct" | "raw" | "quoted" = "direct") {
    const helper = JSON.parse(readFileSync(join(root,"enabled.json"),"utf8")).helper;
    const child = shell !== "direct" ? spawn(process.env.ComSpec!,["/d","/c",command],{env,windowsVerbatimArguments:shell === "raw",windowsHide:true})
      : spawn(process.execPath,[join(root,helper)],{env,windowsHide:true});
    child.stdin.end(JSON.stringify({...input,...patch}));
    let out = "", err = "";
    child.stdout.on("data", data => out += data);
    child.stderr.on("data", data => err += data);
    return new Promise<string>(resolve => child.on("close",code => resolve(code || err ? err+" code "+code : out)));
  }
  assert.equal(await run({tool_name:"unknown"}),"{}");
  assert.equal(await run({turn_id:other}),"{}");
  assert.equal(await run({agent_id:other}),"{}");
  assert.equal(await run({tool_input:{command:""}}),"{}");
  const allow = run({},"quoted");
  await Promise.race([until(()=>broker.active),allow.then(x=>assert.fail("Hook prematurely returned "+x))]);
  assert(hub.status().tools.includes("web_codex_approvals"));
  assert.equal(hub.threads[0].attention,"approval");
  assert(!JSON.stringify(hub.status()).includes(input.tool_input.command));
  const [card] = broker.approvals(thread);
  assert.equal(card.command,input.tool_input.command);
  assert.equal(card.permissions,"require_escalated");
  assert.equal(broker.approvals(other).length,0);
  await assert.rejects(broker.decideApproval(other,card.token,"accept"));
  const first = broker.decideApproval(thread,card.token,"accept");
  await assert.rejects(broker.decideApproval(thread,card.token,"accept"));
  await first;
  assert.deepEqual(JSON.parse(await allow),{hookSpecificOutput:{hookEventName:"PermissionRequest",decision:{behavior:"allow"}}});
  await until(()=>!broker.active);
  assert(!hub.status().tools.includes("web_codex_approvals"));
  assert.equal(hub.threads[0].attention,null);
  const deny = run({tool_name:"apply_patch"},"raw");
  await until(()=>broker.active);
  const [files] = broker.approvals(thread);
  assert.equal(files.kind,"files");
  await broker.decideApproval(thread,files.token,"decline");
  assert.equal(JSON.parse(await deny).hookSpecificOutput.decision.behavior,"deny");
  await until(()=>!broker.active);
  const stale = run();
  await until(()=>broker.active);
  current = false;
  await assert.rejects(broker.decideApproval(thread,broker.approvals(thread)[0].token,"accept"));
  assert.equal(await stale,"{}");
  await until(()=>!broker.active);
  current = true;
  const offline = run();
  await until(()=>broker.active);
  connected = false;
  assert.equal(await offline,"{}");
  assert(!existsSync(endpoint));
  broker.close();
  connected = true;
  broker = hub.desktopApprovals = new DesktopApprovals({...options,timeoutMs:500});
  await until(()=>existsSync(endpoint));
  const timeout = run();
  await until(()=>broker.active);
  assert.equal(await timeout,"{}");
  broker.close();
  broker = new DesktopApprovals({...options,device:other});
  assert(!existsSync(endpoint));
  assert.equal(await run(),"{}");
  configure("Disable");
  assert.deepEqual(JSON.parse(readFileSync(file,"utf8")),original);
  assert(!existsSync(join(root,"enabled.json")));
});
