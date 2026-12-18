import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { portal } from "../gateway/app.ts";
import { digest } from "../gateway/store.ts";
import { connectDevice, codexTool } from "../server/connector.ts";
import { gatewayOrigin } from "../shared/link.ts";
import WebSocket from "ws";
import { once } from "node:events";
import { clientVersion } from "../shared/client-packages.ts";
import type { ToolId } from "../shared/tools.ts";

test("administrator presence follows recent browser sessions and expires independently of last login", async t => {
  const directory = await mkdtemp(join(tmpdir(), "portal-presence-"));
  const { app, store } = await portal({ directory, origin: "http://127.0.0.1" });
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const password = randomUUID();
  await store.createUser("admin", password, true);
  const account = await store.createUser("reader", password);
  const admin = (await store.login("admin", password)).token;
  const request = (url: string, token: string, method: "GET" | "POST" = "GET") =>
    app.inject({ method, url, headers: { cookie: "portal=" + token, "x-codex-web": "1" } });
  async function row() {
    const response = await request("/api/users", admin);
    assert.equal(response.statusCode, 200);
    const users = response.json().users;
    assert.equal(users.length, 1);
    assert.equal(users[0].id, account.id);
    return users[0];
  }
  assert.equal((await row()).online, false);
  const first = (await store.login("reader", password)).token;
  const second = (await store.login("reader", password)).token;
  const { lastLogin } = await row();
  assert.equal((await row()).online, true);
  assert.equal((await request("/api/users", first)).statusCode, 403);
  const stale = Date.now() - 91_000;
  store.db.prepare("UPDATE sessions SET lastSeen=NULL WHERE hash=?").run(digest(first));
  store.db.prepare("UPDATE sessions SET lastSeen=? WHERE hash=?").run(stale, digest(second));
  assert.equal((await row()).online, false);
  assert.equal((await request("/api/devices", first)).statusCode, 200);
  assert.equal((await row()).online, true);
  assert.equal((await row()).lastLogin, lastLogin);
  assert.equal((await request("/api/devices", second)).statusCode, 200);
  await request("/api/logout", first, "POST");
  assert.equal((await row()).online, true);
  store.db.prepare("UPDATE sessions SET expires=? WHERE hash=?").run(Date.now() - 1, digest(second));
  assert.equal((await request("/api/devices", second)).statusCode, 401);
  assert.equal((await row()).online, false);
});

test("Codex enrollment rejects unsupported tools and isolates existing bindings", async t => {
  const dir = await mkdtemp(join(tmpdir(), "agent-tool-binding-"));
  const site = await portal({ directory: dir, origin: "http://127.0.0.1" });
  t.after(async () => { await site.app.close(); await rm(dir, { recursive: true, force: true }); });
  const password = randomUUID();
  const owner = await site.store.createUser("member", password);
  const session = await site.store.login(owner.name, password);
  async function enroll(tool: string, previous?: string) {
    const response = await site.app.inject({
      method: "POST", url: "/api/enroll",
      headers: { ...(previous && { authorization: "Bearer " + previous }) },
      payload: { code: site.store.issue(owner.id).code, name: "Same PC", tool },
    });
    assert.equal(response.statusCode, 200);
    return response.json();
  }
  const codex = await enroll("codex");
  assert.deepEqual(await enroll("codex", codex.token), codex);
  const code = site.store.issue(owner.id).code;
  const denied = await site.app.inject({ method: "POST", url: "/api/enroll",
    payload: { code, name: "Unsupported", tool: "unknown" } });
  assert.equal(denied.statusCode, 400);
  for (const payload of [{code, name: "old app server"}, {code, name: "wrong platform", tool:"codex", platform:"linux"}]) {
    assert.equal((await site.app.inject({ method:"POST", url:"/api/enroll", payload })).statusCode, 400);
  }
  const old = site.store.enroll(code, "Inactive");
  site.store.db.prepare("UPDATE devices SET toolIds=? WHERE id=?").run("unsupported", old.id);
  assert.equal(site.store.authenticate(old.token), undefined);
  assert.throws(() => site.store.owned(owner.id, old.id));
  assert.equal(site.store.authenticate(codex.token)?.id, codex.id);
  const response = await site.app.inject({ url: "/api/devices", headers: { cookie: "portal=" + session.token } });
  assert.equal(response.statusCode, 200);
  const { devices } = response.json<{ devices: { id: string; tools: ToolId[] }[] }>();
  assert.deepEqual(devices.map(({ id, tools }) => [id, tools]), [
    [codex.id, ["codex"]],
  ]);
});

test("device versions survive disconnect and update notices follow the reported version", async t => {
  const dir = await mkdtemp(join(tmpdir(), "agent-version-"));
  const site = await portal({directory: dir, origin: "http://127.0.0.1"});
  t.after(async () => { await site.app.close(); await rm(dir, {recursive:true, force:true}); });
  const origin = await site.app.listen({host:"127.0.0.1",port:0});
  const password = randomUUID();
  const owner = await site.store.createUser("member", password);
  const binding = site.store.enroll(site.store.issue(owner.id).code, "PC");
  const session = await site.store.login(owner.name, password);
  async function versions() {
    const res = await site.app.inject({url:"/api/devices", headers:{cookie:"portal="+session.token}});
    assert.equal(res.statusCode, 200);
    const data = res.json();
    assert.equal(data.latestClientVersion, clientVersion);
    return data.devices[0];
  }
  for (const [version, update] of [["0.1.0",true],[clientVersion,false],["99.0.0",false],[null,false]] as const) {
    const socket = new WebSocket(origin.replace(/^http/, "ws")+"/connect", {headers:{
      authorization: "Bearer "+binding.token, ...(version && {"x-aihub-client-version":version}),
    }});
    await once(socket,"open");
    try {
      const row = await versions();
      assert.equal(row.clientVersion, version);
      assert.equal(row.updateAvailable, update);
    } finally {
      const closed = once(socket,"close"); socket.close(); await closed;
    }
    assert.equal((await versions()).clientVersion, version);
  }
});

test("LAN HTTP login, origin checks, connector package and pairing stay scoped", async t => {
  const directory = await mkdtemp(join(tmpdir(), "lan-portal-"));
  const origin = "http://192.168.1.100:8080";
  const { app, store } = await portal({ directory, origin });
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const password = randomUUID(), name = "tester";
  await store.createUser(name, password);
  const login = (from: string, remoteAddress = "192.168.1.3") => app.inject({
    method: "POST", url: "/api/login", remoteAddress, payload: { name, password },
    headers: { origin: from, "x-codex-web": "1" }
  });
  assert.equal((await login("http://another.example")).statusCode, 403);
  if (process.env.PORTAL_ALLOW_PUBLIC_HTTP !== "1")
    assert.equal((await login(origin, "203.0.113.5")).statusCode, 403);
  const result = await login(origin, "::ffff:192.168.1.3");
  assert.equal(result.statusCode, 200);
  const cookie = result.headers["set-cookie"] as string;
  assert.match(cookie, /^portal=.*HttpOnly; SameSite=Strict/);
  assert.doesNotMatch(cookie, /; Secure/);
  const headers = { cookie: cookie.split(";")[0], origin, "x-codex-web": "1" };
  const code = (await app.inject({ method: "POST", url: "/api/codes", headers, payload: {} })).json().code;
  const paired = await app.inject({ method: "POST", url: "/api/enroll", remoteAddress: "10.0.0.3",
    payload: { name: "PC", code, tool: "codex", platform: "win32" } });
  assert.equal(paired.statusCode, 200);
  const pkg = await app.inject({ method: "GET", url: "/api/client-package/windows", headers });
  if (pkg.statusCode === 200) {
    const { unzipSync } = await import("fflate");
    assert.equal(Buffer.from(unzipSync(pkg.rawPayload)["app/portal-origin.txt"]).toString().trim(), origin);
  } else assert.equal(pkg.statusCode, 503);
});

test("HTTP accepts only loopback and private IPs unless explicitly enabled", () => {
  for (const ip of ["10.0.0.4", "172.16.0.1", "172.31.255.254", "192.168.1.100", "[fd12::8]", "[fc00::1]", "[::1]", "localhost"]) {
    const url = "http://" + ip + ":8080";
    assert.equal(gatewayOrigin(url, false), url);
  }
  for (const host of ["192.168.1.1.example.org", "10.evil.test", "172.15.0.1", "172.32.0.1", "192.169.0.1", "[2001:db8::1]", "0.0.0.0", "example.org"]) {
    assert.throws(() => gatewayOrigin("http://" + host, false));
  }
  assert.equal(gatewayOrigin("http://example.org:8080", true), "http://example.org:8080");
  assert.throws(() => gatewayOrigin("http://user@example.org", true));
  assert.throws(() => gatewayOrigin("http://example.org/path", true));
  assert.throws(() => gatewayOrigin("http://192.0.2.1:80/", false));
  assert.throws(() => gatewayOrigin("http://localhost.example/", false));
  assert.equal(gatewayOrigin("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
  assert.equal(gatewayOrigin("https://portal.example/"), "https://portal.example");
  for (const origin of ["ftp://portal.example/", "http://user@portal.example/",
    "http://portal.example/path", "http://portal.example/?query=1", "http:192.168.1.2", "http://localhost/#"]) {
    assert.throws(() => gatewayOrigin(origin));
  }
});

test(
  "authenticated portal routes two devices, streams files, survives reconnect and restart, and isolates owners",
  { timeout: 45_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "agent-portal-"));
    let site = await portal({
      directory: dir,
      origin: "http://127.0.0.1:8080",
    });
    const origin = await site.app.listen({ port: 0, host: "127.0.0.1" });
    const port = Number(new URL(origin).port);
    const local = Fastify();
    await local.register(multipart, { limits: { fileSize: 2_000_000 } });
    const files = new Map<string, Buffer>(),
      receipts = new Map<string, number>();
    let loseResponse = () => {};
    local.get("/api/projects", () => ({ projects: ["A"] }));
    local.post("/api/uploads", async (req) => {
      assert.equal(req.headers["x-codex-web"], "1");
      const f = await req.file(),
        id = randomUUID();
      files.set(id, await f!.toBuffer());
      return { id };
    });
    local.get<{ Params: { id: string } }>("/api/files/:id", (req, res) =>
      res
        .type("application/octet-stream")
        .header("content-disposition", "attachment; filename*=UTF-8''test.txt")
        .send(files.get(req.params.id)),
    );
    local.post<{ Body: { id: string } }>("/api/actions", async (req) => {
      receipts.set(req.body.id, 1);
      loseResponse();
      await delay(60);
      return { state: "confirmed" };
    });
    local.get<{ Params: { id: string } }>("/api/actions/:id", (req) => ({
      state: receipts.has(req.params.id) ? "confirmed" : "missing",
    }));
    const localPort = Number(
      new URL(await local.listen({ port: 0, host: "127.0.0.1" })).port,
    );
    const agents: ReturnType<typeof connectDevice>[] = [];
    t.after(async () => {
      for (const a of agents) a.close();
      await site.app.close();
      await local.close();
      await rm(dir, { recursive: true, force: true });
    });
    function req(path: string, cookie = "", body?: unknown, deviceToken?: string) {
      const form = body instanceof FormData;
      return fetch(origin + "/api/" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          cookie,
          ...(deviceToken && { authorization: "Bearer " + deviceToken }),
          "x-codex-web": "1",
          ...(body !== undefined && !form
            ? { "content-type": "application/json" }
            : {}),
        },
        body: form ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(9000),
      }).catch((e) => {
        throw new Error("Request failed at " + path, { cause: e });
      });
    }
    const secret = "test-only-password";
    const admin = await site.store.createUser("admin", secret, true);
    const login = await req("login", "", {
      name: admin.name,
      password: secret,
    });
    assert.equal(login.status, 200);
    const manager = login.headers.get("set-cookie")!.split(";")[0];
    assert.equal((await req("users", manager, { name: "userA", password: secret })).status, 200);
    const a = (await req("login", "", { name: "userA", password: secret })).headers.get("set-cookie")!.split(";")[0];
    const selfRoute = "account/password";
    const change = { currentPassword: secret, newPassword: secret + "-updated" };
    assert.equal((await req(selfRoute, "", change)).status, 401);
    const otherSession = (await req("login", "", { name: "userA", password: secret })).headers.get("set-cookie")!.split(";")[0];
    assert.equal((await req(selfRoute, a, { ...change, currentPassword: "incorrect" })).status, 400);
    assert.equal((await req(selfRoute, a, { ...change, newPassword: "short" })).status, 400);
    assert.equal((await req("session", otherSession)).status, 200);
    const competing = await Promise.all([req(selfRoute, a, { ...change, id: admin.id }), req(selfRoute, a, change)]);
    assert.equal(competing.filter(r => r.status === 200).length, 1);
    assert.equal((await req("session", otherSession)).status, 401);
    assert.equal((await req("session", a)).status, 200);
    assert.equal((await req("login", "", { name: "userA", password: secret })).status, 401);
    assert.equal((await req("login", "", { name: "userA", password: change.newPassword })).status, 200);
    assert.equal((await req("login", "", { name: admin.name, password: secret })).status, 200);
    assert.equal((await req("codes", manager, {})).status, 403);
    assert.equal((await req("devices", manager)).status, 403);
    assert.equal((await req("users", manager)).status, 200);
    assert.equal((await req("users", a)).status, 403);
    assert.equal((await req("client-package/macos-arm64",a)).status,404);
    assert.equal((await req("client-package/linux", a)).status, 404);
    const route = "client-package/windows";
    assert.equal((await req(route)).status, 401);
    assert.equal((await req(route, manager)).status, 403);
    const download = await req(route, a);
    if (download.status === 200) {
      assert.equal(download.headers.get("content-disposition"), 'attachment; filename="codex-hub-client-windows-' + clientVersion + '.zip"');
      const { unzipSync } = await import("fflate");
      const zip = unzipSync(new Uint8Array(await download.arrayBuffer()));
      assert.equal(Buffer.from(zip["app/portal-origin.txt"]).toString().trim(), "http://127.0.0.1:8080");
      assert.ok(zip["Codex Hub Client.exe"] && zip.LICENSE);
    } else assert.equal(download.status, 503);
    const managed=await (await req("users",manager,{name:"managed",password:secret})).json();
    const old=(await req("login","",{name:"managed",password:secret})).headers.get("set-cookie")!.split(";")[0];
    const issued=await (await req("codes",old,{})).json();
    const bound=await (await req("enroll","",{tool:"codex",code:issued.code,name:"test PC"})).json();
    const recode = await (await req("codes", old, {})).json();
    assert.deepEqual(await (await req("enroll", "", {tool:"codex",code: recode.code, name: "hostname"}, bound.token)).json(), bound);
    assert.equal(site.store.devices(managed.id).length, 1);
    assert.equal(site.store.devices(managed.id)[0].name, "test PC");
    assert.equal((await req("enroll", "", {tool:"codex",code: recode.code, name: "hostname"}, bound.token)).status, 400);
    const otherCode = await (await req("codes", a, {})).json();
    const otherDevice = await (await req("enroll", "", {tool:"codex",code: otherCode.code, name: "test PC"}, bound.token)).json();
    assert.notEqual(otherDevice.id, bound.id);
    assert.notEqual(otherDevice.token, bound.token);
    site.store.revoke(site.store.authenticate(otherDevice.token)!.owner, otherDevice.id);
    const unused=await (await req("codes",old,{})).json();
    const resetRoute="users/"+managed.id+"/reset-password", deleteRoute="users/"+managed.id+"/delete";
    assert.equal((await req(resetRoute,old,{password:secret+"new"})).status,403);
    assert.equal((await req(deleteRoute,old,{})).status,403);
    assert.equal((await req("users/"+admin.id+"/delete",manager,{})).status,404);
    assert.equal((await req("users/"+admin.id+"/reset-password",manager,{password:secret})).status,404);
    assert.equal((await req(resetRoute,manager,{password:"short"})).status,400);
    assert.equal((await req(resetRoute,manager,{password:secret+"new"})).status,200);
    assert.equal((await req("session",old)).status,401);
    assert.equal((await req("login","",{name:"managed",password:secret})).status,401);
    assert.equal((await req("enroll","",{tool:"codex",code:unused.code,name:"stale"})).status,400);
    assert.ok(site.store.authenticate(bound.token));
    const fresh=(await req("login","",{name:"managed",password:secret+"new"})).headers.get("set-cookie")!.split(";")[0];
    const managedSummary = async () => (await (await req("users",manager)).json()).users.find((u:any)=>u.id===managed.id);
    const summary=await managedSummary();
    assert.equal(summary.deviceCount,1);assert.ok(summary.createdAt && summary.lastLogin);
    assert.equal(summary.onlineDeviceCount,0);
    assert.equal(summary.hash,undefined);
    const afterReset=await (await req("codes",fresh,{})).json();
    let ready = false;
    const tool: Parameters<typeof connectDevice>[1][string] = {
      status: () => ({ online: ready, lastSync: Date.now(), revision: 1, tools: [], error: "" }),
      async request() { return new Response(null, { status: 404 }); },
    };
    const connected=connectDevice({...bound,origin},{codex:tool});
    try {
      for(let i=0;i<60 && !site.relay.peers.get(bound.id)?.tools.codex;i++) await delay(25);
      assert.equal(site.relay.peers.get(bound.id)?.tools.codex?.online,false);
      assert.equal((await managedSummary()).onlineDeviceCount,0);
      ready = true;
      connected.announce();
      for(let i=0;i<60 && !site.relay.peers.get(bound.id)?.tools.codex?.online;i++) await delay(25);
      assert.equal((await managedSummary()).onlineDeviceCount,1);
      assert.equal((await managedSummary()).deviceCount,1);
      assert.equal((await req(deleteRoute,manager,{})).status,200);
      assert.equal(site.relay.peers.has(bound.id),false);
    } finally {connected.close();}
    assert.equal(site.store.authenticate(bound.token),undefined);
    assert.equal((await req("session",fresh)).status,401);
    assert.equal((await req("enroll","",{tool:"codex",code:afterReset.code,name:"stale"})).status,400);
    assert.equal((await req("login","",{name:"managed",password:secret+"new"})).status,401);
    assert.equal((await req(deleteRoute,manager,{})).status,404);
    const staleCode = "ABCDABCDABCDABCD";
    site.store.db.prepare("INSERT INTO codes VALUES (?,?,?)").run(digest(staleCode), admin.id, Date.now() + 60000);
    assert.equal((await req("enroll", "", {tool:"codex", code: staleCode, name: "old" })).status, 400);
    assert.equal(
      (await req("users", manager, { name: "userB", password: secret })).status,
      200,
    );
    const b = (
      await req("login", "", { name: "userB", password: secret })
    ).headers
      .get("set-cookie")!
      .split(";")[0];
    assert.equal(
      (await req("users", b, { name: "other", password: secret })).status,
      403,
    );
    async function pair(name: string) {
      const { code } = await (await req("codes", a, {})).json();
      const response = await req("enroll", "", {tool:"codex", name, code });
      assert.equal(response.status, 200);
      assert.equal((await req("enroll", "", {tool:"codex", name, code })).status, 400);
      return { ...(await response.json()), origin };
    }
    const expired = await (await req("codes", a, {})).json();
    site.store.db
      .prepare("UPDATE codes SET expires=0 WHERE hash=?")
      .run(digest(expired.code.replaceAll("-", "")));
    assert.equal(
      (await req("enroll", "", {tool:"codex", name: "expired", code: expired.code })).status,
      400,
    );
    const first = await pair("家"),
      second = await pair("公司");
    assert.equal((await req("devices/" + first.id + "/tools/codex/projects", manager)).status, 403);
    assert.equal((await req("devices/" + first.id + "/rename", manager, { name: "wrong" })).status, 403);
    assert.equal((await req("devices/" + first.id + "/revoke", manager, {})).status, 403);
    const health = {
      online: true,
      revision: 2,
      lastSync: Date.now(),
      tools: ["read_thread"],
      error: "",
    };
    const startA = () =>
      connectDevice(first, { codex: codexTool(localPort, () => health) });
    agents.push(
      startA(),
      connectDevice(second, {
        codex: {
          status: () => health,
          request: async () => Response.json({ projects: ["B"] }),
        },
      }),
    );
    const prefix = (id: string) => "devices/" + id + "/tools/codex/";
    async function online() {
      for (let i = 0; i < 80; i++) {
        const response = await req("devices", a).catch(() => null);
        if (!response) {
          await delay(90);
          continue;
        }
        const { devices } = await response.json();
        if (devices.length === 2 && devices.every((d: any) => d.ready)) return;
        await delay(90);
      }
      assert.fail("agents did not reconnect");
    }
    await online();
    assert.deepEqual(
      await (await req(prefix(first.id) + "projects", a)).json(),
      { projects: ["A"] },
    );
    assert.deepEqual(
      await (await req(prefix(second.id) + "projects", a)).json(),
      { projects: ["B"] },
    );
    const eventAbort = new AbortController();
    const events = await fetch(origin + "/api/" + prefix(first.id) + "events", {
      headers: { cookie: a },
      signal: eventAbort.signal,
    });
    assert.match(
      new TextDecoder().decode((await events.body!.getReader().read()).value),
      /"online":true/,
    );
    eventAbort.abort();
    health.online = false;
    agents[0].announce();
    await delay(30);
    const waiting = (await (await req("devices", a)).json()).devices.find(
      (d: any) => d.id === first.id,
    );
    assert.equal(waiting.connected, true);
    assert.equal(waiting.ready, false);
    health.online = true;
    agents[0].announce();
    const original = Buffer.alloc(860_000, 68);
    const form = new FormData();
    form.append("file", new Blob([original]), "test.txt");
    const upload = await req(prefix(first.id) + "uploads", a, form);
    assert.equal(upload.status, 200);
    const { id } = await upload.json();
    const file = await req(prefix(first.id) + "files/" + id, a);
    assert.match(file.headers.get("content-disposition")!, /test.txt/);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), original);
    for (const route of ["projects", "events", "files/" + id])
      assert.equal((await req(prefix(first.id) + route, b)).status, 404);
    assert.equal(
      (await req(prefix(first.id) + "actions", b, { id: randomUUID() })).status,
      404,
    );
    assert.equal(
      (await req("devices/" + first.id + "/revoke", b, {})).status,
      404,
    );
    assert.equal(
      (await req(prefix(first.id) + "subscriptions", a, {})).status,
      404,
    );
    assert.equal(
      (await req("devices/" + first.id + "/rename", a, { name: "家庭电脑" }))
        .status,
      200,
    );
    const action = randomUUID();
    loseResponse = () => agents[0].close();
    assert.equal(
      (await req(prefix(first.id) + "actions", a, { id: action })).status,
      503,
    );
    assert.equal((await req(prefix(first.id) + "projects", a)).status, 503);
    agents.push(startA());
    await online();
    const reconnected = (await (await req("devices", a)).json()).devices;
    assert.equal(reconnected.find((d: any) => d.id === first.id).name, "家庭电脑");
    assert.deepEqual(
      await (await req(prefix(first.id) + "actions/" + action, a)).json(),
      { state: "confirmed" },
    );
    assert.equal(receipts.size, 1);
    await site.app.close();
    site = await portal({ directory: dir, origin: "http://127.0.0.1:8080" });
    await site.app.listen({ port, host: "127.0.0.1" });
    await online();
    assert.equal(
      (await req("devices/" + first.id + "/revoke", a, {})).status,
      200,
    );
    assert.equal(site.store.authenticate(first.token), undefined);
    assert.equal(site.relay.peers.has(first.id), false);
    assert.equal((await req(prefix(first.id) + "projects", a)).status, 404);
    assert.equal((await req("logout", a, {})).status, 200);
    assert.equal((await req("devices", a)).status, 401);
  },
);
