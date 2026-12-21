import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { portal } from "../gateway/app.ts";

test("website tabs require a title, stay private, and retain order after restart", async t => {
  const directory = await mkdtemp(join(tmpdir(), "portal-sites-"));
  const origin = "https://hub.example.test";
  const options = { directory, origin };
  let site = await portal(options);
  t.after(async () => { await site.app.close(); await rm(directory, {recursive:true, force:true}); });
  async function login(name: string, admin = false) {
    const password = randomUUID();
    await site.store.createUser(name, password, admin);
    return (await site.store.login(name, password)).token;
  }
  const owner = await login("owner"), other = await login("other"), admin = await login("admin", true);
  const request = (token: string, url: string, payload?: object) => site.app.inject({
    method: payload ? "POST" : "GET", url, payload,
    headers: {cookie:"__Host-portal=" + token, "x-codex-web":"1", origin},
  });
  const path = "/api/account/websites";
  const input = {title:"团队文档", url:"docs.example.test/guide?lang=zh#intro"};
  assert.equal((await request("", path, input)).statusCode, 401);
  assert.equal((await request(admin, path, input)).statusCode, 403);
  for (const url of ["", "javascript:alert(1)", "data:text/html,hi", "file:///tmp/file",
    "https://user:pass@example.test/", "//example.test", origin])
    assert.equal((await request(owner, path, {...input, url})).statusCode, 400);
  assert.equal((await request(owner, path, {...input, title:"  "})).statusCode, 400);
  const result = await request(owner, path, input);
  assert.equal(result.statusCode, 200, result.body);
  const saved = result.json();
  assert.deepEqual(saved, {...input, id:saved.id, url:"https://" + input.url});
  assert.equal((await request(owner, path, input)).statusCode, 409);
  const edit = path + "/" + saved.id;
  assert.deepEqual((await request(other, "/api/devices")).json().websites, []);
  assert.equal((await request(other, edit, input)).statusCode, 404);
  assert.equal((await request(other, edit + "/remove", {})).statusCode, 404);
  const order = ["inbox", "web:" + saved.id];
  assert.equal((await request(other, "/api/account/tab-order", {order})).statusCode, 400);
  for (const hiddenTabs of [null, "inbox", ["inbox", "inbox"], ["unknown"], ["web:" + randomUUID()]])
    assert.equal((await request(owner, "/api/account/tab-order", {order, hiddenTabs})).statusCode, 400);
  assert.equal((await request(owner, "/api/account/tab-order", {order, hiddenTabs:order})).statusCode, 200);
  assert.deepEqual((await request(other, "/api/devices")).json().hiddenTabs, []);
  assert.equal((await request(owner, "/api/account/tab-order", {order})).statusCode, 200);
  await site.app.close();
  site = await portal(options);
  const restored = (await request(owner, "/api/devices")).json();
  assert.deepEqual(restored.websites, [saved]);
  assert.deepEqual(restored.tabOrder, order);
  assert.deepEqual(restored.hiddenTabs, order);
  assert.equal((await request(owner, edit, {...input, title:"新标题"})).json().title, "新标题");
  assert.equal((await request(owner, edit + "/remove", {})).statusCode, 200);
  const after = (await request(owner, "/api/devices")).json();
  assert.deepEqual(after.websites, []);
  assert.deepEqual(after.tabOrder, ["inbox"]);
  assert.deepEqual(after.hiddenTabs, ["inbox"]);
  assert.equal((await request(owner, "/api/account/tab-order", {order:["inbox"],hiddenTabs:[]})).statusCode, 200);
  assert.deepEqual((await request(owner, "/api/devices")).json().hiddenTabs, []);
});
