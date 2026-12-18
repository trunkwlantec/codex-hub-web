import test from "node:test";
import assert from "node:assert/strict";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { setTimeout as delay } from "node:timers/promises";
import { portal } from "../gateway/app.ts";
import { defaultPush } from "../shared/push.ts";
import { connectDevice } from "../server/connector.ts";

test("portal push routes all four events by session, skips focused conversations and stops on revocation", async t => {
  const directory = await mkdtemp(join(tmpdir(), "hub-push-"));
  const deliveries: any[] = [];
  let expired = false;
  const { app, store, relay, push } = await portal({ directory, origin: "http://127.0.0.1",
    pushTransport: async (sub, message) => {
      if (expired) throw Object.assign(new Error(), { statusCode: 410 });
      deliveries.push({ endpoint: sub.endpoint, ...message });
    } });
  const origin = await app.listen({host:"127.0.0.1",port:0});
  t.after(async () => { await app.close(); await rm(directory, {recursive:true,force:true}); });
  const password = randomUUID();
  const user = await store.createUser("push-owner", password);
  await store.createUser("someone", password);
  await store.createUser("admin", password, true);
  const session = (await store.login(user.name, password)).token;
  const second = (await store.login("someone", password)).token;
  const admin = (await store.login("admin", password)).token;
  const request = (token: string, payload?: any, url="/api/push") => app.inject({
    method: payload === undefined ? "GET" : "POST", url, payload,
    headers: { cookie: "portal=" + token, "x-codex-web": "1" },
  });
  const sub = () => ({endpoint:"https://fcm.googleapis.com/fcm/send/" + randomUUID(),
    keys: { p256dh: createECDH("prime256v1").generateKeys().toString("base64url"), auth:randomBytes(16).toString("base64url") }});
  const subscription = sub();
  assert.equal((await request("invalid")).statusCode,401);
  assert.equal((await request(admin)).statusCode,403);
  assert.equal((await request(session, {settings:defaultPush,subscription:{...subscription,endpoint:"https://127.0.0.1/private"}})).statusCode,400);
  assert.equal((await request(session, {settings:defaultPush,subscription})).json().enabled,true);
  assert.equal((await request(second, {settings:defaultPush,subscription:sub()})).json().enabled,true);
  assert.equal((await request(session, {}, "/api/push/test")).statusCode,200);
  assert.equal(deliveries.pop().endpoint,subscription.endpoint);
  const bound = store.enroll(store.issue(user.id).code, "Desktop");
  const events: any[] = [];
  const device = connectDevice({...bound,origin}, {codex:{
    status:()=>({online:true,revision:1,lastSync:Date.now(),error:"",tools:[]}),
    request:async ({path}) => { assert.equal(path,"notifications"); return Response.json({events}); }
  }});
  t.after(()=>device.close());
  for(let i=0;i<100 && !relay.peers.get(bound.id)?.tools.codex;i++) await delay(20);
  const thread = randomUUID();
  function add(state:string, id=thread) {
    events.unshift({thread:id,turn:randomUUID(),created:Date.now(),state,count:2,title:"运维",text:"private message"});
  }
  add("任务完成");
  events[0].created -= 600000;
  await push.sync(bound.id);
  assert.equal(deliveries.length,0);
  for (const state of ["等待输入","等待审批","任务完成","任务未完成"]) {
    add(state);
    await push.sync(bound.id);
    await push.sync(bound.id);
  }
  assert.equal(deliveries.length,4);
  assert.match(deliveries[0].body,/2 个问题/);
  assert.ok(deliveries.every(d=>d.endpoint===subscription.endpoint && d.device===bound.id && d.thread===thread));
  assert.ok(!JSON.stringify(deliveries).includes("private message"));
  await request(session,{device:bound.id,thread,tool:"codex"},"/api/push/focus");
  add("等待输入");
  await push.sync(bound.id);
  assert.equal(deliveries.length,4);
  // A second report for this conversation confirms foreground viewing.
  await request(session,{device:bound.id,thread,tool:"codex"},"/api/push/focus");
  await push.sync(bound.id);
  assert.equal(deliveries.length,4);
  add("任务完成");
  await push.sync(bound.id);
  await request(session,{},"/api/push/focus");
  assert.match(deliveries.pop().body,/任务完成/);
  // Simulate a frozen browser: neither blur nor another heartbeat arrives.
  await request(session,{device:bound.id,thread,tool:"codex"},"/api/push/focus");
  add("等待审批");
  await push.sync(bound.id);
  assert.equal(deliveries.length,4);
  await delay(6200);
  assert.match(deliveries.pop().body,/等待审批/);
  await push.sync(bound.id);
  await request(session,{settings:{...defaultPush,approval:false}});
  add("等待审批");
  await push.sync(bound.id);
  assert.equal(deliveries.length,4);
  await request(session,{enabled:false});
  assert.equal((await request(session)).json().enabled,false);
  await request(session,{settings:defaultPush,subscription});
  expired=true;
  await request(session,{},"/api/push/test");
  assert.equal(push.info(session).enabled,false);
  expired=false;
  await request(session,{settings:defaultPush,subscription});
  await request(session,{device:bound.id,thread,tool:"codex"},"/api/push/focus");
  add("任务完成");
  await push.sync(bound.id);
  store.logout(session);
  push.focus(session,{});
  assert.equal(push.info(session).enabled,false);
  add("任务完成");
  await push.sync(bound.id);
  assert.equal(deliveries.length,4);
});

test("notification clicks open the correct device and conversation, even with duplicate thread ids",async()=>{
  const callbacks: Record<string, Function> = {};
  const shown: any[] = [];
  let opened = "";
  const tab = {url:"https://hub.example/?device=other&thread=same",focused:true,visibilityState:"visible",
    navigate:async (url:string)=>{ opened=url; return {focus(){}}; }};
  const self = {location:{origin:"https://hub.example"},addEventListener:(name:string,fn:Function)=>callbacks[name]=fn,
    clients:{matchAll:async()=>[tab]},registration:{showNotification:async (_:string,options:any)=>shown.push(options)}};
  let audience = "mine";
  const fetch = async () => ({ok:true,json:async()=>({audience})});
  runInNewContext(await readFile(new URL("../public/portal-sw.js",import.meta.url),"utf8"), {self,URL,fetch});
  const fire = (type:string,fields:any) => new Promise<void>((resolve,reject)=>callbacks[type]({
    ...fields,waitUntil:(job:Promise<void>)=>job.then(resolve,reject),
  }));
  const event = {data:{json:()=>({title:"Test",body:"hello",device:"mine",thread:"same",tool:"codex",audience:"mine"})}};
  await fire("push",event);
  assert.equal(shown.length,1);
  await fire("notificationclick",{notification:{...shown[0],close(){}}});
  assert.equal(opened,"https://hub.example/?device=mine&thread=same");
  tab.url=opened;
  await fire("push",event);
  assert.equal(shown.length,1);
  tab.visibilityState = "hidden";
  await fire("push",event);
  assert.equal(shown.length,2);
  audience = "another-session";
  tab.focused = false;
  await fire("push",event);
  assert.equal(shown.length,2);
});
