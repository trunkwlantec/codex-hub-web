import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const windows = process.platform === "win32";
const root = await mkdtemp(join(tmpdir(),"aihub-"));
process.env.CODEX_WEB_DATA = root;
process.env.CODEX_HOME = root;
delete process.env.CODEX_THREAD_ID;
const { Desktop } = await import("../server/desktop.ts");
const { Hub } = await import("../server/hub.ts");
const { db, getSetting } = await import("../server/store.ts");
after(async () => { db.close(); await rm(root,{recursive:true,force:true}); });

test("Desktop tools own the entire web conversation across restart and a lost send reply", async t => {
  type Row = Record<string,any>;
  const dir = join(root,"codex-app-tools");
  await mkdir(dir,{mode:0o700});
  const seed = randomUUID(), projectId = randomUUID();
  await writeFile(join(root,"session_index.jsonl"),JSON.stringify({id:seed})+"\n");
  const methods = ["list_projects","list_threads","list_archived_threads","read_thread",
    "create_thread","send_message_to_thread","set_thread_title","set_thread_archived",
    "move_thread_to_sidebar_section","move_thread_to_project","delete_thread","get_usage_limits"];
  const threads = new Map<string,Row>(), turns = new Map<string,Row[]>();
  const calls: Row[] = [];
  function append(id:string,text:string) {
    const now = Math.floor(Date.now()/1000);
    threads.get(id)!.updatedAt=now;
    turns.get(id)!.unshift({id:randomUUID(),status:"completed",startedAt:now,completedAt:now,
      items:[{id:randomUUID(),type:"userMessage",content:[{type:"text",text}]}]});
  }
  function add(id:string,title:string,prompt:string,cwd?:string) {
    threads.set(id,{id,title,hostId:"local",kind:"codex",cwd,status:{type:"idle"},
      createdAt:Math.floor(Date.now()/1000)});
    turns.set(id,[]);
    append(id,prompt);
    return {threadId:id};
  }
  add(seed,"seed","ready");
  function handle({tool,arguments:a}:Row) {
    const id=a.threadId;
    switch(tool){
      case "list_projects": return {projects:[{projectId,hostId:"local",projectKind:"local",path:dir}]};
      case "list_threads":
      case "list_archived_threads": return {threads:[...threads.values()].filter(x=>!!x.archived===(tool==="list_archived_threads"))};
      case "read_thread": return {thread:threads.get(id),turns:turns.get(id)!.slice(0,a.turnLimit)};
      case "create_thread": return add(randomUUID(),a.title||"new",a.prompt,a.target.projectId===projectId?dir:undefined);
      case "send_message_to_thread": append(id,a.prompt); return {threadId:id};
      case "set_thread_title": threads.get(id)!.title=a.title; return {};
      case "set_thread_archived": threads.get(id)!.archived=a.archived; return {};
      case "get_usage_limits": return {};
      default: throw Error(tool);
    }
  }
  let drop=false;
  const server = createServer(socket=>{
    let bytes=Buffer.alloc(0);
    socket.on("data",chunk=>{
      bytes=Buffer.concat([bytes,Buffer.from(chunk)]);
      if (bytes.length<4 || bytes.length<4+bytes.readUInt32LE()) return;
      const req=JSON.parse(bytes.subarray(4).toString());
      let result;
      if(req.method==="tools/list") {
        result={tools:methods.map(name=>({name,namespace:"codex_app",inputSchema:{properties:{model:{},thinking:{}}}}))};
      } else {
        assert.equal(req.method,"tools/call");
        assert.equal(req.params.namespace,"codex_app");
        assert.equal(req.params.hostId,"local");
        calls.push(req.params);
        const text=JSON.stringify(handle(req.params));
        if(drop && req.params.tool==="send_message_to_thread") {
          drop=false; socket.destroy(); return;
        }
        result={success:true,contentItems:[{type:"inputText",text}]};
      }
      const body=Buffer.from(JSON.stringify({jsonrpc:"2.0",id:req.id,result}));
      const header=Buffer.alloc(4);
      header.writeUInt32LE(body.length);
      socket.write(header);
      socket.end(body);
    });
  });
  t.after(()=>{if(server.listening)server.close();});
  let file="";
  async function start() {
    file=windows ? "\\\\.\\pipe\\hub-"+randomUUID() : join(root,"desktop.sock");
    server.listen(file);
    await once(server,"listening");
  }
  const desktop=new Desktop(async()=>server.listening ? [file] : []);
  const hub=new Hub(desktop);
  await hub.sync(true);
  assert(!hub.online);
  await start();
  await hub.sync(true);
  assert.match(hub.error,/初始化专用控制会话/);
  const controller=getSetting("controller");
  assert(controller && controller!==seed);
  // A restart can leave only the marker recorded. Recover the same controller across name changes.
  for (const product of ["Codex Web", "AI Hub Web", "Codex Hub"]) {
    db.prepare("DELETE FROM settings WHERE key=?").run("controller");
    threads.get(controller)!.title = product + " 控制 · " + getSetting("controller-marker")!.slice(0,8);
    const reconnect = new Desktop(async () => [file]);
    await assert.rejects(reconnect.connect(), /初始化专用控制会话/);
    assert.equal(getSetting("controller"), controller);
  }
  await hub.sync(true);
  assert(hub.online,hub.error);
  assert(!hub.threads.some(x=>x.id===controller));
  assert(!hub.status().tools.includes("web_plan_mode"));
  assert.deepEqual(desktop.modelFields.create_thread,["model","thinking"]);
  const created=await hub.write({action:"create",id:randomUUID(),prompt:"网页",projectId});
  assert.equal(created.state,"confirmed");
  const threadId=created.threadId;
  const action=(name:string,data:Row)=>hub.write({id:randomUUID(),threadId,action:name,...data});
  append(threadId,"桌面");
  const send={id:randomUUID(),action:"send",threadId,prompt:"1"};
  assert.equal((await hub.write(send)).state,"confirmed");
  assert.equal((await hub.write(send)).state,"confirmed");
  assert.equal((await hub.detail(threadId)).turns.length,3);
  assert.equal((await action("rename",{title:"改名"})).state,"confirmed");
  assert.equal((await action("archive",{value:true})).state,"confirmed");
  assert.equal((await action("archive",{value:false})).state,"confirmed");
  drop=true;
  const uncertain={...send,id:randomUUID(),prompt:"再发一次"};
  assert.equal((await hub.write(uncertain)).state,"pending");
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  await hub.sync(true);
  assert(!hub.online);
  await assert.rejects(action("send",{prompt:"offline"}),{statusCode:503});
  await start();
  await hub.sync(true);
  assert(hub.online,hub.error);
  assert.equal((await hub.write(uncertain)).state,"confirmed");
  assert.equal(getSetting("controller"),controller);
  assert.equal(calls.filter(x=>x.tool==="create_thread").length,2);
  const sends=calls.filter(x=>x.tool==="send_message_to_thread");
  assert.equal(sends.length,2);
  assert(sends.every(x=>x.threadId===controller && x.arguments.threadId===threadId));
  assert.equal(turns.get(threadId)!.length,4);
});
