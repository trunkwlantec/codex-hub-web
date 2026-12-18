import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { portal } from "../gateway/app.ts";
import { tunnelListeners } from "../gateway/tunnel.ts";

function port(server: Server) {
  const address = server.address();
  assert(address && typeof address !== "string");
  return address.port;
}

test("tunnel accepts only its configured hostname and rejects cleartext upgrades", async t => {
  const directory = await mkdtemp(join(tmpdir(), "gateway-edge-"));
  const origin = "https://127.0.0.1";
  const site = await portal({directory, origin});
  const edge = tunnelListeners(site.app, origin);
  t.after(async () => {
    await site.app.close();
    await rm(directory, {recursive:true, force:true});
  });
  await site.app.listen({host:"127.0.0.1", port:0});
  await edge.listen("127.0.0.1", 0);
  const url = (server: Server) => "http://127.0.0.1:" + port(server);
  const path = "/api/devices?tab=a%20b&x=1";
  const tunnel = url(edge.tunnel);
  const get = (server: Server, host: string, route = "/healthz") => new Promise<number | undefined>((resolve,reject) => {
    request(url(server) + route, {headers:{host}}, res => {
      res.resume();
      resolve(res.statusCode);
    }).on("error",reject).end();
  });
  assert.equal(await get(edge.tunnel, "127.0.0.1"), 200);
  assert.equal(await get(edge.tunnel, "other.example.com", "/"), 421);
  const foreign = new WebSocket(tunnel.replace("http:", "ws:") + "/connect", {
    headers: {host:"other.example.com"}, handshakeTimeout:3000,
  });
  assert.match((await once(foreign,"error"))[0].message, /response: 421/);
  assert.equal((await fetch(tunnel + path)).status, 401);
  const response = await fetch(tunnel + path, {method:"POST", redirect:"manual", headers:{"x-forwarded-proto":"http"}});
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("location"), origin + path);
  const insecure = new WebSocket(tunnel.replace("http:", "ws:") + "/connect", {
    headers: {"x-forwarded-proto":"http"}, handshakeTimeout:3000,
  });
  assert.match((await once(insecure,"error"))[0].message, /response: 403/);
  const owner = await site.store.createUser("edge-test", randomUUID());
  const binding = site.store.enroll(site.store.issue(owner.id).code, "test");
  for (const [base, route] of [[tunnel,"/connect"]]) {
    const ws = new WebSocket(base.replace("http:", "ws:") + route, {
      headers:{authorization:"Bearer " + binding.token}, handshakeTimeout:3000,
    });
    await once(ws, "open");
    assert.equal(site.relay.peers.get(binding.id)?.upgradeRequired, route.endsWith("app-server"));
    ws.close();
    await once(ws, "close");
  }
});
