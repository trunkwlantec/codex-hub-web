import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, realpath, rm, symlink } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createAuthorizer } from "../server/auth.ts";
import { normalizeUsage } from "../server/usage.ts";
import { liveTurn, pendingQuestions, pendingTool } from "../server/live-tool.ts";
import type { Turn } from "../src/api.ts";

const temp = await mkdtemp(path.join(os.tmpdir(), "codex-web-test-"));
process.env.CODEX_WEB_DATA = path.join(temp, "data");
const { db } = await import("../server/store.ts");
const {
  upload,
  outputs,
  download,
  attachmentPrompt,
  imagePreview,
  messageAttachments,
} = await import("../server/files.ts");
const { Hub, projectFor } = await import("../server/hub.ts");
const { AppServerCodex } = await import("../server/app-server-codex.ts");
const { sharedHistory } = await import("../server/share-history.ts");
const { DesktopHistory } = await import("../server/desktop-history.ts");
const { notify, notifications, subscribe } =
  await import("../server/notify.ts");
after(async () => {
  db.close();
  await rm(temp, { recursive: true, force: true });
});
test("desktop read state follows native changes and writes only the viewed revision", async () => {
  const id = randomUUID(), turnId = randomUUID();
  const thread = {id, kind:"codex", hostId:"local", title:"fixture", status:"idle", updatedAt:1};
  let current = {firstUnread: null as null | {type:string;turnId:string}, revision:"read"};
  let updates = 0, batches = 0;
  const history = new DesktopHistory({
    close() {},
    async call(method, params) {
      if (method === "thread/list") {
        if (params.includedThreadIds) {
          batches++;
          assert.deepEqual(params.includedThreadIds, [id]);
        }
        return { data:[thread], readStates:{ [id]: current } };
      }
      if (method === "thread/goal/get") return {goal:null};
      assert.equal(method, "thread/readState/update");
      updates++;
      assert.deepEqual(params, {threadId:id, operation:{type:"read"}, expectedRevision:"unread"});
      current = {firstUnread:null,revision:"synced"};
      return { readState:current };
    },
  }, temp);
  const hub = new Hub({caller:"",tools:new Map(),modelFields:{},ready:true,async call(name) {
    if (name === "list_projects") return {projects:[]};
    if (name === "read_thread") return {thread,turns:[{id:turnId,status:"completed",items:[]}]};
    return {threads:[thread]};
  }},history);
  await hub.sync();
  assert.deepEqual(hub.threads[0].readState, {unread:false,revision:"read"});
  current = {firstUnread:{type:"turn",turnId},revision:"unread"};
  await hub.sync();
  assert.equal(batches,1);
  assert.deepEqual((await hub.detail(id)).thread.readState, {unread:true,revision:"unread"});
  await assert.rejects(hub.markRead(id,"read"), {statusCode:409});
  await assert.rejects(hub.markRead(randomUUID(),"unread"), {statusCode:404});
  assert.equal(updates,0);
  await hub.markRead(id,"unread");
  assert.equal(updates,1);
  assert.deepEqual(hub.threads[0].readState, {unread:false,revision:"synced"});
  await assert.rejects(hub.markRead(id,"unread"), {statusCode:409});
});
test("native Codex reports waiting states and clears them without changing the current turn", async t => {
  const id = randomUUID(), turn = randomUUID();
  t.after(() => db.prepare("DELETE FROM events WHERE thread=?").run(id));
  let flags: unknown[] = ["waitingOnUserInput"];
  const thread = { id, title: "Current conversation", kind: "codex", hostId: "local",
    status: { type: "active" }, updatedAt: Math.floor(Date.now() / 1000) };
  const hub = new Hub({ caller: "", tools: new Map(), modelFields: {}, ready: true, async call(name) {
    if (name === "list_projects") return { projects: [] };
    if (name === "list_threads") return { threads: [thread] };
    if (name === "read_thread") return { thread: { ...thread, status: { ...thread.status, activeFlags: flags } },
      turns: [{ id: turn, status: "inProgress", items: [] }] };
    throw Error(name);
  } });
  await hub.sync();
  assert.equal(hub.threads[0].attention, "input");
  assert.equal((await hub.detail(id)).thread.attention, "input");
  assert.ok(notifications().some(event => event.thread === id && event.state === "等待输入"));
  flags = [{ type: "waitingOnApproval" }];
  await hub.sync();
  assert.equal(hub.threads[0].attention, "approval");
  assert.ok(notifications().some(event => event.thread === id && event.state === "等待审批"));
  flags = [];
  const revision = hub.revision;
  await hub.sync();
  assert.equal(hub.threads[0].attention, null);
  assert.equal((await hub.detail(id)).thread.attention, null);
  assert.ok(hub.revision > revision);
});

test("account usage prefers all current buckets, preserves missing values and filters private fields", () => {
  const old = {
    limitId: "codex",
    planType: "pro",
    primary: { usedPercent: 98 },
  };
  const data = normalizeUsage({
    accountId: "private",
    rateLimits: old,
    rateLimitsByLimitId: {
      reviews: { limitName: "Reviews", primary: { usedPercent: 101 } },
      codex: {
        planType: "pro",
        primary: {
          usedPercent: 0,
          windowDurationMins: 300,
          resetsAt: 2000000000,
        },
        secondary: {
          usedPercent: null,
          windowDurationMins: 10080,
          resetsAt: null,
        },
        credits: { balance: "private" },
      },
    },
  });
  assert.equal(data.plan, "pro");
  assert.deepEqual(data.buckets, [
    {
      id: "codex",
      name: null,
      windows: [
        { minutes: 300, usedPercent: 0, resetsAt: 2000000000 },
        { minutes: 10080, usedPercent: null, resetsAt: null },
      ],
    },
    {
      id: "reviews",
      name: "Reviews",
      windows: [{ minutes: null, usedPercent: 100, resetsAt: null }],
    },
  ]);
  assert.ok(!JSON.stringify(data).includes("private"));
  assert.equal(
    normalizeUsage({ rateLimitsByLimitId: {}, rateLimits: old }).buckets[0]
      .windows[0].usedPercent,
    98,
  );
  assert.deepEqual(normalizeUsage({ rateLimits: null }).buckets, []);
});
test("concurrent clients share a single read-only usage request and an unavailable desktop is reported", async () => {
  const h = new Hub();
  await assert.rejects(h.usage(), { statusCode: 503 });
  h.online = true;
  await assert.rejects(h.usage(), { statusCode: 501 });
  h.desktop.tools.set("get_usage_limits", "codex_app");
  let calls = 0;
  h.desktop.call = async (name, args) => {
    calls++;
    assert.equal(name, "get_usage_limits");
    assert.deepEqual(args, {});
    return {
      rateLimits: {
        planType: "pro",
        primary: { usedPercent: 87, windowDurationMins: 10080 },
      },
    };
  };
  const [a, b] = await Promise.all([h.usage(), h.usage()]);
  assert.deepEqual(a, b);
  assert.deepEqual(await h.usage(), a);
  assert.equal(calls, 1);
  h.online = false;
  await assert.rejects(h.usage(), { statusCode: 503 });
});
test("standalone workbench does not grant LAN access by subnet", async () => {
  const allow = createAuthorizer(4317, "", "");
  for (const remoteAddress of ["127.0.0.1", "192.168.1.10", "10.0.0.20", "203.0.113.9"]) {
    const local = remoteAddress === "127.0.0.1";
    const host = local ? "localhost:4317" : "192.168.1.11:4317";
    const socket = { localAddress: local ? remoteAddress : "192.168.1.11", remoteAddress, remotePort: 15000 };
    assert.equal(await allow({ method: "GET", headers: {host}, socket }), local);
    assert.equal(await allow({ method: "POST", headers: {host, origin: "http://" + host, "x-codex-web":"1"}, socket }), local);
    assert.equal(await allow({ method: "POST", headers: {host}, socket }), false);
  }
});

test("direct Tailscale uses the socket peer identity and Serve trusts only loopback", async () => {
  const verify = async (peer: string, port: number) =>
    peer === "100.100.0.1" && port === 23000;
  const allow = createAuthorizer(
    4317,
    "me@example.net",
    "https://dev.example.net",
    verify,
  );
  const check = (
    localAddress: string,
    remoteAddress: string,
    host: string,
    origin: string,
    extra = {},
  ) =>
    allow({
      method: "POST",
      headers: { host, origin, "x-codex-web": "1", ...extra },
      socket: { localAddress, remoteAddress, remotePort: 23000 },
    });
  for (const local of ["100.90.0.1", "100.90.0.2", "192.168.1.35"]) {
    const host = local + ":4317";
    assert.ok(await check(local, "100.100.0.1", host, "http://" + host));
    assert.equal(
      await check(local, "100.100.0.2", host, "http://" + host),
      false,
    );
  }
  const proxy = { "tailscale-user-login": "me@example.net" };
  assert.ok(
    await check(
      "127.0.0.1",
      "127.0.0.1",
      "dev.example.net",
      "https://dev.example.net",
      proxy,
    ),
  );
  assert.equal(
    await check(
      "127.0.0.1",
      "127.0.0.1",
      "dev.example.net",
      "https://dev.example.net",
    ),
    false,
  );
  assert.equal(
    await check(
      "192.168.1.35",
      "192.168.1.8",
      "dev.example.net",
      "https://dev.example.net",
      proxy,
    ),
    false,
  );
});

test("project fallback respects nested directory boundaries and explicit IDs", () => {
  const projects = [
    { projectId: "parent", path: "C:/work" },
    { projectId: "child", path: "C:/work/app" },
  ];
  assert.equal(projectFor({ cwd: "c:/WORK/app/views" }, projects), "child");
  assert.equal(projectFor({ cwd: "C:/workers" }, projects), null);
  assert.equal(
    projectFor({ cwd: "C:/work/app", projectId: "remote" }, projects),
    "remote",
  );
});
test("desktop goal reads follow the visible thread without taking control or exposing goal actions", async () => {
  const id = randomUUID(), turn = randomUUID(), other = randomUUID();
  const goal = { objective: "Check build", status: "active", tokensUsed: 23, tokenBudget: null, timeUsedSeconds: 42 };
  const calls: string[] = [];
  let result: any = { ...goal, threadId: id };
  const history = new DesktopHistory({
    close() {},
    async call(method, params) {
      calls.push(method);
      assert.deepEqual(params, { threadId: id });
      if (result instanceof Error) throw result;
      return { goal: result };
    },
  });
  const hub = new Hub({
    caller: randomUUID(), ready: true, tools: new Map(), modelFields: {},
    async call(method) {
      assert.equal(method, "read_thread");
      return { turns: [{ id: turn, status: "completed", items: [] }] };
    },
  }, history);
  hub.online = true;
  hub.threads = [{ id, kind: "codex", hostId: "local", status: { type: "idle" } }];
  assert.equal(hub.status().tools.includes("web_thread_goal"), false);
  assert.deepEqual((await hub.detail(id)).goal, goal);
  await hub.detail(id, "older");
  await hub.detail(id, undefined, "items");
  assert.deepEqual(calls, ["thread/goal/get"]);
  result.status = "paused";
  assert.equal((await hub.detail(id, undefined, undefined, turn)).goal?.status, "paused");
  assert.equal("goal" in await sharedHistory(hub, id, {}), false);
  result.threadId = other;
  assert.equal((await hub.detail(id)).goal, undefined);
  result = null;
  assert.equal((await hub.detail(id)).goal, null);
  result = new Error("unsupported");
  const failed = await hub.detail(id);
  assert.ok(failed.goalError);
  assert.equal(failed.turns[0].id, turn);
  await assert.rejects(hub.write({ id: randomUUID(), action: "goalClear", threadId: id }), { statusCode: 409 });
  assert.ok(calls.every(method => method === "thread/goal/get"));
});
test("desktop supplements old-provider history without changing native actions or loading archives ahead of time", async () => {
  const home = await mkdtemp(path.join(temp, "legacy-"));
  const [caller, native, old, missing, archived, fork, foreign] = Array.from({ length: 7 }, () => randomUUID());
  const cache = new DatabaseSync(path.join(home, "state_5.sqlite"));
  cache.exec(`CREATE TABLE threads (id TEXT, title TEXT, cwd TEXT, archived INTEGER, source TEXT,
    updated_at INTEGER, created_at INTEGER, creator_user_id TEXT, creator_account_id TEXT)`);
  const insert = cache.prepare("INSERT INTO threads VALUES (?, ?, 'C:/work', ?, 'vscode', 1, 1, 'owner', ?)");
  for (const [id, title] of [[caller, "Control"], [missing, "Indexed title"], [foreign, "Foreign"]])
    insert.run(id, title, 0, id === foreign ? "other" : "account");
  cache.close();
  let forked = false;
  const historyQueries: boolean[] = [];
  const row = (id: string, title: string) => ({
    id, title, name: title, cwd: "C:/work", updatedAt: 1, createdAt: 1,
    hostId: "local", kind: "codex", status: { type: "idle" },
  });
  const history = new DesktopHistory({
    close() {},
    async call(method, params) {
      if (method === "thread/list") {
        assert.deepEqual(params.modelProviders, []);
        historyQueries.push(params.archived);
        return { data: params.archived ? [row(archived, "Old archive")]
          : [row(old, "Old provider"), row(native, "Supplementary title"), row(foreign, "Foreign App Server row")] };
      }
      if (method === "thread/goal/get") return { goal: null };
      if (method === "thread/fork") {
        assert.equal(params.threadId, old);
        forked = true;
        return { thread: { id: fork } };
      }
      assert.equal(method, "thread/turns/list");
      if (params.threadId === missing) throw Error("rollout unavailable");
      return { data: [{ id: randomUUID(), status: "completed", items: [{ id: randomUUID(), type: "userMessage",
        content: [{ type: "text", text: "Old prompt" }] }] }] };
    },
  }, home);
  const hub = new Hub({
    caller, ready: true, tools: new Map(), modelFields: {},
    async call(method) {
      if (method === "list_projects") return { projects: [{ projectId: "work", path: "C:/work", label: "Work", hostId: "local", projectKind: "local" }] };
      if (method === "list_archived_threads") return { threads: [] };
      assert.equal(method, "list_threads");
      return { threads: [row(native, "Desktop title"), ...(forked ? [row(fork, "New provider")] : [])] };
    },
  }, history);
  await hub.sync();
  assert.deepEqual(historyQueries, [false]);
  assert.equal(hub.threads.length, 3);
  assert.equal(hub.threads.find(t => t.id === native)?.title, "Desktop title");
  assert.equal(hub.threads.find(t => t.id === native)?.historyOnly, undefined);
  assert.deepEqual(hub.threads.filter(t => t.historyOnly).map(t => t.projectId), ["work", "work"]);
  assert.equal((await hub.detail(old)).turns[0].items[0].text, "Old prompt");
  assert.equal((await hub.detail(missing)).historyUnavailable, true);
  await assert.rejects(hub.write({ id: randomUUID(), action: "send", threadId: old, prompt: "hello" }), { statusCode: 409 });
  assert.equal((await hub.archivePage(50)).threads[0].id, archived);
  const request = { id: randomUUID(), action: "forkHistory", threadId: old };
  assert.equal((await hub.write(request)).threadId, fork);
  assert.equal((await hub.write(request)).threadId, fork);
  assert.equal(hub.threads.find(t => t.id === fork)?.historyOnly, undefined);
  assert.equal(hub.threads.find(t => t.id === old)?.historyOnly, true);
});
test("uploaded files have separate IDs and content checks; only linked regular outputs are downloadable", async () => {
  const f = await upload("a.txt", Buffer.from("hello"));
  assert.ok(attachmentPrompt([f.id], randomUUID(), "Read").includes("a.txt"));
  await assert.rejects(upload("../a.txt", Buffer.from("abc")));
  await assert.rejects(upload("fake.pdf", Buffer.from("not a pdf")));
  const dir = path.join(temp, "project");
  await mkdir(dir);
  await writeFile(path.join(dir, "result.md"), "OK");
  await writeFile(path.join(dir, ".env"), "not for download");
  const linked = await outputs(
    "thread",
    dir,
    "[result](result.md) [secret](.env) [outside](../data/web.sqlite)",
  );
  assert.equal(linked.length, 1);
  await assert.rejects(download(linked[0].id, "other-thread"), { statusCode: 404 });
  const out = await download(linked[0].id, "thread");
  const chunks = [];
  for await (const chunk of out.stream) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), "OK");
});
test("download revalidates the original workspace when its path is an alias", async () => {
  const project = path.join(temp, "alias-project");
  const alias = path.join(temp, "project-link");
  const another = path.join(temp, "different-project");
  await mkdir(project);
  await mkdir(another);
  await writeFile(path.join(project, "report.md"), "report");
  await symlink(project, alias, "junction");
  const [file] = await outputs("alias-thread", alias, "[report](report.md)");
  const result = await download(file.id, "alias-thread");
  const chunks = [];
  for await (const chunk of result.stream) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), "report");
  await rm(alias);
  await symlink(another, alias, "junction");
  await assert.rejects(download(file.id, "alias-thread"), { statusCode: 403 });
});
test("shared history filters internal metadata and binds pagination to the source conversation", async () => {
  const calls: Array<{ thread: string; cursor?: string }> = [];
  const fake = {
    async detail(thread: string, cursor?: string) {
      calls.push({ thread, cursor });
      return {
        thread: { title: "Example", cwd: "C:/private", status: { type: "active", activeFlags: ["waitingOnUserInput"] } },
        nextCursor: "native-cursor", questions: [{ token: "private" }],
        turns: [{
          id: randomUUID(), status: "completed", currentActivity: "private",
          items: [
            { id: "1", role: "user", text: "raw attachment envelope", displayText: "Visible request", files: [] },
            { id: "2", role: "tool", text: "private command", files: [] },
          ],
        }],
      };
    },
  } as unknown as InstanceType<typeof Hub>;
  const id = randomUUID();
  const page = await sharedHistory(fake, id, {});
  assert.ok("turns" in page);
  assert.equal(page.title, "Example");
  assert.equal(page.attention, "input");
  assert.deepEqual(page.turns[0].items.map(item => item.text), ["Visible request"]);
  assert.doesNotMatch(JSON.stringify(page), /private|raw attachment envelope/);
  await assert.rejects(sharedHistory(fake, randomUUID(), { cursor: page.nextCursor! }), { statusCode: 409 });
  await assert.rejects(sharedHistory(fake, id, { itemCursor: page.nextCursor! }), { statusCode: 409 });
  await sharedHistory(fake, id, { cursor: page.nextCursor! });
  assert.deepEqual(calls, [{ thread: id, cursor: undefined }, { thread: id, cursor: "native-cursor" }]);
});
test("turn transitions and Web Push subscriptions are validated and deduplicated", () => {
  assert.equal(notify("thread", "turn", "等待审批"), true);
  assert.equal(notify("thread", "turn", "等待审批"), false);
  assert.equal(notify("thread", "turn", "任务完成"), true);
  assert.equal(notifications().length, 2);
  assert.throws(() =>
    subscribe({ endpoint: "http://localhost:4000", keys: {} }),
  );
});
test("chat history preserves messages, paginates activity and counts complete edit hunks", async () => {
  const hub = new Hub(),
    id = randomUUID();
  const row = { id, cwd: "C:\\project" };
  hub.threads = [row];
  const items = [
    {
      id: "q",
      type: "userMessage",
      content: [{ type: "text", text: "查一下" }],
    },
    { id: "hidden", type: "reasoning" },
    {
      id: "progress",
      type: "agentMessage",
      phase: "commentary",
      text: "正在查看",
    },
    {
      id: "edit",
      type: "fileChange",
      status: "completed",
      changes: [
        {
          path: "C:\\project\\src\\one.ts",
          kind: { type: "update" },
          diff: {
            text: "--- one\n+++ one\n@@ -1 +1,2 @@\n-old\n+first\n+second\n",
            truncated: false,
          },
        },
        {
          path: "two.ts",
          kind: { type: "update" },
          diff: { text: "@@\n+partial", truncated: true },
        },
      ],
    },
    { id: "a", type: "agentMessage", text: "**好了**" },
  ];
  hub.desktop.call = async (_name, args) =>
    args?.itemCursor
      ? { items: items.slice(0, 3) }
      : {
          thread: row,
          turns: [
            {
              id: "turn",
              status: "completed",
              startedAt: 100,
              completedAt: 115,
              items: items.slice(2),
              nextItemCursor: "previous",
            },
          ],
        };
  const turn: Turn = (await hub.detail(id)).turns![0];
  assert.equal(turn.durationMs, 15000);
  assert.equal(turn.nextItemCursor, undefined);
  assert.deepEqual(
    turn.items.map((i) => i.role),
    ["user", "progress", "tool", "assistant"],
  );
  assert.deepEqual(turn.items.find((i) => i.id === "edit")?.changes, [
    { path: "src/one.ts", added: 2, removed: 1 },
    { path: "two.ts" },
  ]);
  assert.deepEqual(
    (await hub.detail(id, undefined, "previous")).items,
    turn.items.slice(0, 2),
  );
  assert.deepEqual(
    turn.fileSummary,
    turn.items.find((i) => i.id === "edit")?.changes,
  );
});

test("review pages through historical edits in order and keeps protected patch bodies private", async () => {
  const hub = new Hub(),
    id = randomUUID(),
    turnId = randomUUID();
  hub.threads = [{ id, cwd: path.join(temp, "project") }];
  const tool = (id: string, paths: string[]) => ({
    id,
    type: "fileChange",
    status: "completed",
    changes: paths.map((file) => ({
      path: file,
      kind: { type: "update" },
      diff: { text: id, truncated: true },
    })),
  });
  let status = "completed";
  hub.desktop.call = async (_name, args) => {
    if (args?.itemCursor)
      return { items: [tool("first", ["src/app.ts", ".env", "../other.txt"])] };
    if (args?.cursor)
      return {
        turns: [
          {
            id: turnId,
            status,
            items: [tool("last", ["src/app.ts"])],
            nextItemCursor: "edits",
          },
        ],
      };
    return { turns: [], page: { nextCursor: "older" } };
  };
  const { edits } = await hub.turnChanges(id, turnId);
  assert.deepEqual(
    edits.map((e) => e.text),
    ["first", undefined, undefined, "last"],
  );
  assert.equal(edits[0].truncated, true);
  status = "inProgress";
  await assert.rejects(hub.turnChanges(id, turnId), /本轮结束/);
});

test("file summary removes superseded lines from later revisions of the same file", async () => {
  const { summarizeEdits } = await import("../server/turn-changes.ts");
  const edit = (patch: string) => ({
    path: "x.ts",
    kind: { type: "update" },
    diff: patch,
  });
  assert.deepEqual(
    summarizeEdits(
      [
        edit("@@ -1 +1,2 @@\n-old\n+intermediate\n+keep\n"),
        edit("@@ -1,2 +1,2 @@\n-intermediate\n+old\n keep\n"),
      ],
      "",
    ),
    [{ path: "x.ts", added: 1, removed: 0 }],
  );
});

test("live footer follows public activity across item pages, parallel steps and completion", async () => {
  const h = new Hub(),
    id = randomUUID(),
    thread = { id, cwd: temp };
  h.threads = [thread];
  const goal = {
    id: "goal",
    type: "mcpToolCall",
    server: "codex_app",
    tool: "update_running_summary",
    status: "completed",
    arguments: { labels: ["Checking", "Checked", "the layout"] },
  };
  const command = {
    id: "cmd",
    type: "commandExecution",
    status: "inProgress",
    command:
      '"C:\\tools\\pwsh.exe" -Command \'$env:CODEX_WEB_TEST_ORIGIN="http://localhost"; npm.cmd run test:ui\'',
  };
  const toolbar = {
    id: "browser",
    type: "mcpToolCall",
    server: "cua_repl",
    tool: "js",
    status: "inProgress",
    arguments: { title: "Checking the mobile layout", code: "…" },
  };
  let status = "inProgress";
  let recent: Record<string, unknown>[] = [
    {
      id: "internal",
      type: "reasoning",
      summary: ["hidden"],
      content: ["hidden"],
    },
  ];
  h.desktop.call = async (_name, args) =>
    args?.itemCursor
      ? { items: [goal] }
      : {
          thread,
          turns: [
            { id: "turn", status, items: recent, nextItemCursor: "older" },
          ],
        };
  const activity = async () => (await h.detail(id)).turns![0].currentActivity;
  assert.equal(await activity(), "Checking the layout");
  recent.push(command);
  assert.equal(await activity(), "Testing desktop UI flows");
  recent.push(toolbar);
  assert.equal(await activity(), "Checking the mobile layout");
  toolbar.status = "completed";
  assert.equal(await activity(), "Testing desktop UI flows");
  command.status = "completed";
  assert.equal(await activity(), "已完成 · Checking the mobile layout");
  recent = [
    {
      ...command,
      id: "next",
      status: "inProgress",
      command: "npm.cmd run build",
    },
  ];
  assert.equal(await activity(), "构建项目");
  recent.push({ id: "next-user", type: "userMessage", content: [] });
  assert.equal(await activity(), undefined);
  status = "completed";
  recent = [toolbar];
  assert.equal(await activity(), undefined);
});

test("async desktop questions survive acknowledgement and long outputs, and clear individually", async t => {
  const turn = randomUUID(), id = randomUUID();
  const item = (payload: unknown) => JSON.stringify({ type: "response_item", payload });
  const event = (type: string) => JSON.stringify({ type: "event_msg", payload: { type, turn_id: turn } });
  const ask = (call_id: string, ...titles: string[]) => item({ type: "function_call", name: "request_user_input_async",
    call_id, arguments: JSON.stringify({ questions: titles.map(title => ({ title, options: ["甲", "乙"] })) }) });
  const ack = (call_id: string, accepted = true) => item({ type: "function_call_output", call_id, output: JSON.stringify({ accepted }) });
  const answer = (id: string, index: number) => item({ type: "message", role: "user", content: [{
    type: "input_text", text: "<send_user_message_question_reply>\n" +
      JSON.stringify([{ questionItemId: JSON.stringify(["request_user_input_async", id, index]), answer: "甲" }]) +
      "\n</send_user_message_question_reply>",
  }] });
  const lines = [event("task_started"), ask("a", "第一题", "第二题"), ack("a"), ask("b", "第三题"), ack("b"),
    ask("c", "无效"), ack("c", false), answer("a", 1), "{"];
  const remaining = pendingQuestions(lines, turn);
  assert.deepEqual(remaining.map(q => q.title), ["第一题", "第三题"]);
  assert.deepEqual(remaining[0].options, ["甲", "乙"]);
  assert.deepEqual(pendingQuestions([...lines, answer("b", 0), answer("a", 0)], turn), []);
  assert.deepEqual(pendingQuestions(lines, randomUUID()), []);
  for (const type of ["task_complete", "turn_aborted"])
    assert.deepEqual(pendingQuestions([...lines, event(type)], turn), []);
  assert.deepEqual(pendingQuestions([...lines, event("task_complete")], turn, true), remaining);
  assert.deepEqual(pendingQuestions([...lines, event("turn_aborted")], turn, true), []);
  const direct = (text: string, type = "user") => item({ type: "message", role: "user",
    content: [{type:"input_text", text}],
    internal_chat_message_metadata_passthrough: {content_item_metadata:[{provenance:{type}}]} });
  const forwarded = (text: string) => item({type:"function_call_output", namespace:"codex_app",
    name:"send_message_to_thread", output:"<codex_delegation>\n  <input>" + text + "</input>\n</codex_delegation>"});
  const batch = [event("task_started"), ask("a", "第一题", "第二题"), ack("a"), ask("b", "第三题"), ack("b")];
  assert.equal(pendingQuestions([...batch, direct(" ", "user"), direct("收到", "agent"),
    direct("<environment_context>test</environment_context>"), forwarded("收到")], turn).length, 3);
  const reply = direct("三项都按刚才讨论的方案执行");
  assert.deepEqual(pendingQuestions([...batch, reply], turn), []);
  assert.deepEqual(pendingQuestions([...batch, reply, event("task_complete")], turn, true), []);
  assert.deepEqual(pendingQuestions([...batch, reply, ask("later", "新问题"), ack("later")], turn)
    .map(q => q.title), ["新问题"]);
  assert.deepEqual(pendingQuestions([...lines, forwarded("1. 第一题\n回答：甲\n\n2. 第三题\n回答：另一个方案")], turn), []);
  assert.deepEqual(pendingQuestions([...lines, forwarded("1. 第一题\n回答：甲")], turn), remaining);
  const old = process.env.CODEX_HOME;
  const home = await mkdtemp(path.join(temp, "desktop-prompts-"));
  await mkdir(path.join(home, "sessions"));
  const file = path.join(home, "sessions", "rollout-date-" + id + "_" + randomUUID() + ".jsonl");
  const cache = new DatabaseSync(path.join(home, "state_5.sqlite"));
  cache.exec("CREATE TABLE threads (id TEXT, rollout_path TEXT)");
  cache.prepare("INSERT INTO threads VALUES (?, ?)").run(id, file);
  cache.close();
  const data = [...lines, item({ type:"function_call_output", call_id: "other", output: "x".repeat(610000) })];
  try {
    process.env.CODEX_HOME = home;
    await writeFile(file, data.join("\n"));
    assert.deepEqual((await liveTurn(id, turn))?.questions, remaining);
    const adapter = new AppServerCodex({} as never);
    const hub = new Hub(adapter);
    t.after(() => {
      adapter.close();
      db.prepare("DELETE FROM events WHERE thread=?").run(id);
    });
    const thread = { id, title: "Shared desktop", kind: "codex", hostId: "local",
      status: { type: "active" }, updatedAt: Math.floor(Date.now() / 1000) };
    let status = "inProgress";
    t.mock.method(adapter, "call", async (name: string) => {
      if (name === "list_projects") return { projects: [] };
      if (name === "list_threads") return { threads: [thread] };
      if (name === "read_thread") return { thread, turns: [{ id: turn, status, items: [] }] };
      throw Error(name);
    });
    await hub.sync();
    assert.equal(hub.threads[0].attention, "input");
    assert.equal(hub.questionCounts.get(id), 2);
    assert.ok(notifications().some(event => event.thread === id && event.state === "等待输入"));
    assert.deepEqual((await hub.detail(id, undefined, undefined, turn, true)).desktopQuestions, remaining);
    assert.equal((await hub.detail(id, "older")).desktopQuestions, undefined);
    const native = t.mock.method(adapter, "pendingInputs", () => [
      { token: randomUUID(), threadId: id, turnId: turn, questions: [{ id: "native", header: "问答", question: "第一题" }] }
    ]);
    const page = await hub.detail(id);
    assert.equal(page.questions?.length, 1);
    assert.equal(page.desktopQuestions, undefined);
    native.mock.restore();
    await writeFile(file, [...data, answer("b", 0)].join("\n"));
    assert.deepEqual((await liveTurn(id, turn))?.questions, remaining.slice(0, 1));
    assert.deepEqual((await hub.detail(id)).desktopQuestions, remaining.slice(0, 1));
    status = "completed";
    await writeFile(file, [...data, event("task_complete")].join("\n"));
    assert.deepEqual((await hub.detail(id)).desktopQuestions, remaining);
    status = "interrupted";
    assert.equal((await hub.detail(id)).desktopQuestions, undefined);
    status = "inProgress";
    await writeFile(file, [...data, reply].join("\n"));
    assert.deepEqual((await liveTurn(id, turn))?.questions, []);
    await hub.sync();
    assert.equal(hub.threads[0].attention, null);
    assert.equal(hub.questionCounts.has(id), false);
    assert.equal((await hub.detail(id)).desktopQuestions, undefined);
  } finally {
    if (old === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = old;
  }
});

test("public tool starts match this turn until the corresponding output arrives", () => {
  const line = (type: string, payload: unknown) =>
    JSON.stringify({ type, payload });
  const context = line("turn_context", { turn_id: "this" });
  const testRun = line("response_item", {
    type: "custom_tool_call",
    name: "exec",
    call_id: "test",
    input: 'text(await tools.exec_command({cmd:"npm.cmd run test:ui"}))',
  });
  const build = line("response_item", {
    type: "function_call",
    name: "exec_command",
    call_id: "build",
    arguments: '{"cmd":"npm run build"}',
  });
  const end = line("response_item", {
    type: "function_call_output",
    call_id: "build",
    output: "unused",
  });
  assert.equal(pendingTool([testRun], "this"), undefined);
  assert.equal(
    pendingTool([context, testRun], "this"),
    "Testing desktop UI flows",
  );
  assert.equal(pendingTool([context, testRun, build], "this"), "构建项目");
  assert.equal(
    pendingTool([context, testRun, build, end], "this"),
    "Testing desktop UI flows",
  );
  assert.equal(
    pendingTool(
      [
        context,
        testRun,
        line("response_item", {
          type: "custom_tool_call_output",
          call_id: "test",
        }),
      ],
      "this",
    ),
    undefined,
  );
  assert.equal(
    pendingTool(
      [context, testRun, line("turn_context", { turn_id: "other" })],
      "this",
    ),
    undefined,
  );
  assert.equal(
    pendingTool(
      [
        context,
        line("response_item", {
          type: "custom_tool_call",
          call_id: "other",
          name: "exec",
          input: 'const example = "npm run test:ui";',
        }),
      ],
      "this",
    ),
    undefined,
  );
});

test("model choices reach the create and follow-up tools only on explicit selection", async () => {
  const previousHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = temp;
  try {
    await writeFile(
      path.join(temp, "models_cache.json"),
      JSON.stringify({
        models: [
          {
            slug: "model-a",
            visibility: "list",
            supported_reasoning_levels: [{ effort: "low" }],
          },
          { slug: "hidden", visibility: "hide" },
        ],
      }),
    );
    const h = new Hub(),
      id = randomUUID(),
      turn = randomUUID();
    const row = { id, cwd: temp, status: { type: "idle" } };
    h.online = true;
    h.threads = [row];
    h.sync = async () => {};
    const calls: Record<string, any>[] = [];
    let sent = false;
    for (const name of ["create_thread", "send_message_to_thread"]) {
      h.desktop.tools.set(name, "codex_app");
      h.desktop.modelFields[name] = ["model", "thinking"];
    }
    h.desktop.call = async (name, args = {}) => {
      if (name === "read_thread")
        return {
          thread: row,
          turns: sent
            ? [
                {
                  id: turn,
                  startedAt: Math.floor(Date.now() / 1000),
                  status: "completed",
                  items: [
                    {
                      id: "user",
                      type: "userMessage",
                      content: [{ type: "text", text: "follow" }],
                    },
                  ],
                },
              ]
            : [],
        };
      calls.push({ name, ...args });
      if (name === "send_message_to_thread") sent = true;
      return { threadId: id };
    };
    await h.write({ action: "create", id: randomUUID(), prompt: "inherit" });
    assert.equal("model" in calls[0], false);
    assert.equal("thinking" in calls[0], false);
    for (const action of ["create", "send"]) {
      const request = {
        action,
        id: randomUUID(),
        threadId: id,
        prompt: "follow",
        model: "model-a",
        thinking: "low",
      };
      assert.equal((await h.write(request)).state, "confirmed");
      assert.equal(
        calls.at(-1)?.name,
        action === "send" ? "send_message_to_thread" : "create_thread",
      );
      assert.equal(calls.at(-1)?.model, "model-a");
      assert.equal(calls.at(-1)?.thinking, "low");
    }
    for (const override of [
      { model: "hidden" },
      { model: "model-a", thinking: "ultra" },
    ]) {
      await assert.rejects(
        h.write({
          action: "send",
          id: randomUUID(),
          threadId: id,
          prompt: "bad",
          ...override,
        }),
      );
    }
    assert.equal(calls.length, 3);
  } finally {
    if (previousHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousHome;
  }
});

test("assistant images stay scoped to the project or the exact thread visualization directory", async () => {
  const old = process.env.CODEX_HOME;
  const home = path.join(temp, "image-profile", ".codex");
  const root = path.join(temp, "pictures");
  const thread = randomUUID(), other = randomUUID();
  const day = path.join(home, "visualizations", "2026", "12", "18");
  const dir = path.join(day, thread);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmQAAAABJRU5ErkJggg==","base64");
  const img = (folder: string) => path.join(folder, "sample image.png").replaceAll("\\", "/");
  process.env.CODEX_HOME = home;
  try {
    for (const folder of [root, dir, path.join(day,other), path.join(home,"private")]) {
      await mkdir(folder, { recursive:true });
      await writeFile(img(folder), png);
    }
    const ref = "![desktop](<" + img(dir) + ">)";
    const body = "✅\r\n" + ref + "\n![project](sample%20image.png)\n" + ref;
    const found = await outputs(thread, root, body);
    assert.deepEqual(found.map(f => f.imageOffset), [body.indexOf(ref),body.indexOf("![project]"),body.lastIndexOf(ref)]);
    assert.equal(found[0].id, found[2].id);
    assert.notEqual(found[0].id, found[1].id);
    assert.deepEqual(await outputs(other, root, ref), []);
    assert.deepEqual(await outputs(thread, root,
      "![other](<"+img(path.join(day,other))+">) ![secret](<"+img(path.join(home,"private"))+">) " +
      "[download](<"+img(dir)+">) ![remote](https://example.com/image.png)"), []);
    for (const file of found.slice(0,2)) {
      await assert.rejects(imagePreview(file.id,other), {statusCode:404});
      await assert.rejects(download(file.id,thread), {statusCode:404});
      const preview = await imagePreview(file.id,thread);
      assert.equal(preview.mime,"image/png");
      const chunks = [];
      for await (const c of preview.stream) chunks.push(c);
      assert.deepEqual(Buffer.concat(chunks),png);
    }
    await writeFile(img(dir), "<svg/>");
    await assert.rejects(imagePreview(found[0].id), {statusCode:404});
    await rm(img(dir));
    const { link } = await import("node:fs/promises");
    await link(img(root),img(dir));
    await assert.rejects(imagePreview(found[0].id), {statusCode:404});
  } finally {
    if (old === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = old;
  }
});

test("message previews use a registered raster attachment and keep typed requests intact", async () => {
  const thread = randomUUID(),
    request = randomUUID();
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmQAAAABJRU5ErkJggg==",
    "base64",
  );
  const uploaded = await upload("样图.png", png);
  const raw = attachmentPrompt([uploaded.id], request, "检查这张图");
  db.prepare("UPDATE uploads SET used=? WHERE id=?").run(request, uploaded.id);
  const message = messageAttachments(thread, raw, []);
  assert.equal(message.displayText, "检查这张图");
  const previewId = message.attachments![0].preview!.split("/").pop()!;
  await assert.rejects(imagePreview(previewId, randomUUID()), { statusCode: 404 });
  const preview = await imagePreview(previewId, thread);
  assert.equal(preview.mime, "image/png");
  const chunks = [];
  for await (const part of preview.stream) chunks.push(part);
  assert.deepEqual(Buffer.concat(chunks), png);
  const ordinaryFile = path.join(temp, "outside.png");
  await writeFile(ordinaryFile, png);
  const desktopText =
    "# Files mentioned by the user:\n\n## outside.png: " +
    ordinaryFile +
    "\n\n## My request:\n看图";
  const outside = messageAttachments(thread, desktopText, [
    { type: "localImage", path: ordinaryFile },
  ]);
  assert.equal(outside.displayText, "看图");
  assert.deepEqual(outside.attachments, [{ name: "outside.png" }]);
  await assert.rejects(imagePreview(ordinaryFile), { statusCode: 404 });
  assert.deepEqual(
    messageAttachments(thread, "## My request:\n普通文本", []),
    {},
  );
});
test("pagination, replay after a lost response, archive and restore use desktop state", async () => {
  const h = new Hub(),
    id = randomUUID(),
    other = randomUUID();
  const row = {
    id,
    hostId: "local",
    kind: "codex",
    title: "old",
    status: { type: "idle" },
    updatedAt: 1,
  };
  let archived = false,
    calls = 0,
    lost = true;
  h.desktop.tools.set("set_thread_title", "codex_app");
  h.desktop.tools.set("set_thread_archived", "codex_app");
  h.desktop.call = async (name, args: any = {}) => {
    if (name === "read_thread") return { thread: row, turns: [] };
    if (name === "list_projects") return { projects: [] };
    if (name === "list_archived_threads")
      return { threads: archived ? [row] : [] };
    if (name === "list_threads") {
      if (args.mode === "history" && !args.cursor)
        return { threads: [{ ...row, id: other }], nextCursor: "p2" };
      return { threads: archived ? [] : [row], pinnedThreads: [] };
    }
    if (name === "set_thread_title") {
      calls++;
      row.title = args.title;
      if (lost) {
        lost = false;
        throw Error("transport lost");
      }
      return {};
    }
    if (name === "set_thread_archived") {
      archived = args.archived;
      return {};
    }
    throw Error(name);
  };
  await h.sync();
  assert.equal(h.threads.length, 2);
  const action = {
    id: randomUUID(),
    action: "rename",
    threadId: id,
    title: "new",
  };
  assert.equal((await h.write(action)).state, "pending");
  await h.sync(true);
  assert.equal((await h.write(action)).state, "confirmed");
  assert.equal(calls, 1);
  await assert.rejects(h.write({ ...action, title: "other" }));
  const a = { id: randomUUID(), action: "archive", threadId: id, value: true };
  assert.equal((await h.write(a)).state, "confirmed");
  assert.equal((await h.target(id)).archived, true);
  assert.equal(
    (await h.write({ ...a, id: randomUUID(), value: false })).state,
    "confirmed",
  );
});

test("Shared server honors desktop projects, multiple roots and pinned order without dropping other threads", async (t) => {
  const adapter = new AppServerCodex({} as never);
  t.after(() => adapter.close());
  const first = path.join(temp, "first"), second = path.join(temp, "other-root");
  await Promise.all([first, second, path.join(temp, "second")].map(dir => mkdir(dir, { recursive: true })));
  const p1 = randomUUID(), p2 = randomUUID();
  const thread = (cwd: string) => ({ id: randomUUID(), cwd, status: { type: "idle" }, updatedAt: 1 });
  const unmatched = thread(temp), nested = thread(path.join(second, "sub"));
  const explicit = { ...thread(first), projectId: p2 };
  const pin = { ...thread(first), section: { id: "pins" } };
  const local = (adapter as any).local;
  local.call = async (method: string, params: any) => {
    if (method === "project/list") return params.cursor
      ? { data: [{ id: p2, name: "Second", roots: [{ path: path.join(temp, "second") }] }] }
      : { data: [{ id: p1, name: "First", roots: [{ path: first }, { path: second }] }], nextCursor: "projects" };
    if (method === "threadSection/list") return { data: [{ id: "pins", name: "Pinned" }] };
    if (method === "thread/list") {
      assert.equal(params.archived, false);
      assert.equal(params.currentAccountOnly, true);
      if (params.sectionId) {
        assert.equal(params.sectionId, "pins");
        assert.equal(params.sortKey, "section_position");
        return { data: [pin] };
      }
      assert.equal(params.sortKey, "updated_at");
      return { data: [unmatched, nested, explicit] };
    }
    if (method === "thread/start") {
      assert.equal(params.cwd, first);
      assert.equal(params.projectId, p1);
      return { thread: thread(first) };
    }
    if (method === "turn/start") return { turn: { id: randomUUID() } };
    throw Error(method);
  };
  const hub = new Hub(adapter);
  await hub.sync(true);
  assert.equal(hub.online, true, hub.error);
  assert.deepEqual(hub.projects.map(p => p.projectId), [p1, p2]);
  assert.equal(hub.threads.length, 4);
  const find = (id: string) => hub.threads.find(row => row.id === id)!;
  assert.equal(find(pin.id).pinned, 0);
  assert.equal(find(nested.id).projectId, p1);
  assert.equal(find(explicit.id).projectId, p2);
  assert.equal(find(unmatched.id).projectId, null);
  await adapter.call("create_thread", { target: { projectId: p1 }, prompt: "test" });
});

test("Shared projects omit removed directories without changing archive access or hiding empty folders", async (t) => {
  const adapter = new AppServerCodex({} as never);
  t.after(() => adapter.close());
  const root = await mkdtemp(path.join(temp, "catalog-"));
  const missing = path.join(root, "removed"), empty = path.join(root, "empty");
  await mkdir(empty);
  const removed = randomUUID(), remaining = randomUUID(), archived = randomUUID();
  const local = (adapter as any).local;
  local.call = async (method: string, params: any) => {
    if (method === "project/list") return { data: [
      { id: removed, roots: [{ path: missing }] },
      { id: remaining, roots: [{ path: missing }, { path: empty }] },
    ] };
    if (method === "thread/list" && params.archived)
      return { data: [{ id: archived, cwd: missing, projectId: removed }] };
    throw Error(method);
  };
  const { projects } = await adapter.call("list_projects");
  assert.deepEqual(projects.map((p: any) => p.projectId), [remaining]);
  assert.equal(projects[0].path, empty);
  assert.deepEqual(projects[0].roots, [empty]);
  await assert.rejects(adapter.call("create_thread", { target: { projectId: removed }, prompt: "test" }), /项目不存在/);
  assert.equal((await adapter.call("list_archived_threads")).threads[0].id, archived);
  await mkdir(missing);
  assert.equal((await adapter.call("list_projects")).projects.length, 2);
});

test("Shared sidebar maps pending desktop project migrations without changing cwd or overriding native IDs", async (t) => {
  const home = await mkdtemp(path.join(temp, "desktop-home-"));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  const adapter = new AppServerCodex({} as never);
  t.after(() => {
    adapter.close();
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  });
  const projectId = randomUUID(), native = randomUUID(), id = randomUUID(), cwd = path.join(temp, "renamed");
  const state = new DatabaseSync(path.join(home, ".codex-global-state.sqlite"));
  state.exec("CREATE TABLE settings(scope TEXT, key TEXT, value TEXT)");
  const add = state.prepare("INSERT INTO settings VALUES('global',?,?)");
  add.run("thread-project-assignments", JSON.stringify({ [id]: { projectKind: "local", projectId: "prior" } }));
  add.run("app-server-project-id-by-legacy-project-id-by-host", JSON.stringify({ ["local:" + home]: { prior: projectId } }));
  state.close();
  let assigned: string | null = null;
  t.mock.method(adapter["local"], "call", async (method: string) => {
    if (method === "project/list") return { data: [{ id: projectId, roots: [{ path: home }] }] };
    if (method === "thread/list") return { data: [{ id, cwd, projectId: assigned }] };
    throw Error(method);
  });
  await adapter.call("list_projects");
  const read = async () => (await adapter.call("list_threads", { mode: "history" })).threads[0];
  assert.equal((await read()).projectId, projectId);
  assert.equal((await read()).cwd, cwd);
  assigned = native;
  assert.equal((await read()).projectId, native);
  assigned = null;
  await rm(path.join(home, ".codex-global-state.sqlite"));
  await adapter.call("list_projects");
  assert.equal((await read()).projectId, null);
});

test("Composer goal starts one native goal, checks receipts and never steers a busy turn", async (t) => {
  const adapter = new AppServerCodex();
  t.after(() => adapter.close());
  const hub = new Hub(adapter);
  const thread = { id: randomUUID(), status: { type: "idle" } };
  const created = { ...thread, id: randomUUID() };
  const rpc = adapter["local"];
  rpc.modes = { goals: true, plan: true };
  let busy = false;
  const changes: any[] = [];
  t.mock.method(rpc, "call", async (method: string, params: any) => {
    if (method === "thread/start") return { thread: created };
    if (method === "thread/read" || method === "thread/resume") return { thread };
    if (method === "thread/turns/list") return { data: busy ? [{ id: randomUUID(), status: "inProgress" }] : [] };
    if (method === "thread/goal/get") return { goal: changes.find(g => g.threadId === params.threadId) ?? null };
    assert.equal(method, "thread/goal/set");
    changes.push(params);
    if (params.threadId === created.id) throw Object.assign(Error("lost reply"), { statusCode: 503 });
    return { goal: params };
  });
  hub.threads = [thread];
  hub.online = true;
  assert.ok(hub.status().tools.includes("web_goal_mode"));
  const send = { id: randomUUID(), action: "send", threadId: thread.id, mode: "goal", prompt: "Test objective" };
  busy = true;
  await assert.rejects(hub.write(send), { statusCode: 409 });
  busy = false;
  assert.equal((await hub.write(send)).state, "confirmed");
  assert.equal((await hub.write(send)).state, "confirmed");
  assert.equal((await hub.write({ ...send, id: randomUUID() })).state, "rejected");
  assert.deepEqual(changes, [{ threadId: thread.id, objective: send.prompt, origin: "user", status: "active" }]);
  const create = { id: randomUUID(), action: "create", mode: "goal", prompt: "New objective" };
  assert.equal((await hub.write(create)).state, "pending");
  assert.equal((await hub.write(create)).state, "confirmed");
  assert.equal((await hub.write(create)).threadId, created.id);
  assert.equal(changes.length, 2);
});

test("Goals switch native Plan to Default before activation and can recover an idle goal without a new prompt", async t => {
  const adapter = new AppServerCodex();
  t.after(() => adapter.close());
  const rpc = adapter["local"];
  rpc.modes = {goals:true, plan:true};
  const threadId = randomUUID();
  const thread = {id:threadId, status:{type:"idle"}};
  const calls: string[] = [];
  let goal: any = null;
  let mode = "plan", fail = true;
  t.mock.method(rpc, "call", async (method: string, args: any) => {
    assert.equal(args.threadId, threadId);
    calls.push(method);
    if (method === "thread/resume") return {thread, model:"current-model", reasoningEffort:"high", collaborationMode:{mode}};
    if (method === "thread/goal/get") return {goal};
    if (method === "thread/settings/update") {
      assert.deepEqual(args.collaborationMode, {mode:"default", settings:{
        model:"current-model", reasoning_effort:"high", developer_instructions:null,
      }});
      if (fail) throw Error("unsupported");
      mode = "default";
      return {};
    }
    assert.equal(method, "thread/goal/set");
    assert.equal(mode, "default");
    if (goal) assert.equal(args.objective, undefined);
    goal = {...goal, ...args};
    return {goal};
  });
  const start = () => adapter.updateControl("goalStart", {threadId, objective:"test", tokenBudget:500});
  await assert.rejects(start(), {statusCode:409});
  assert.equal(goal, null);
  fail = false;
  await start();
  assert.deepEqual(calls.slice(-2), ["thread/settings/update", "thread/goal/set"]);
  mode = "plan";
  await adapter.updateControl("goalResume", {threadId});
  assert.deepEqual(calls.slice(-2), ["thread/settings/update", "thread/goal/set"]);
  assert.equal(goal!.tokenBudget, 500);
  assert.equal(goal!.objective, "test");
  thread.status.type = "active";
  await assert.rejects(adapter.updateControl("goalResume", {threadId}), {statusCode:409});
  assert.equal(calls.filter(m => m === "thread/goal/set").length, 2);
});

test("Codex App Server steers the current turn and reconciles a lost reply without resending", async (t) => {
  const adapter = new AppServerCodex();
  const hub = new Hub(adapter);
  const threadId = randomUUID();
  const turnId = randomUUID();
  const thread = { id: threadId, status: { type: "active" } };
  const prompt = "这条消息需要在当前轮收到";
  const userItem = (id: string) => ({ id, type: "userMessage", content: [{ type: "text", text: prompt }] });
  const items = [userItem("old-message")];
  const steers: object[] = [];
  let steerError: Error | undefined;
  const rpc = adapter["local"];
  t.mock.method(rpc, "call", async (method: string, params: object) => {
    if (method === "thread/read") return { thread };
    if (method === "thread/turns/list") return { data: [{ id: turnId, status: "inProgress", items }] };
    assert.equal(method, "turn/steer");
    steers.push(params);
    if (steerError) throw steerError;
    return { turnId };
  });
  hub.threads = [thread];
  hub.online = true;
  assert.ok(hub.status().tools.includes("web_send_while_running"));

  const send = { id: randomUUID(), action: "send", threadId, prompt };
  assert.equal((await hub.write(send)).state, "confirmed");
  assert.equal((await hub.write(send)).state, "confirmed");
  assert.deepEqual(steers, [{ threadId, expectedTurnId: turnId, input: [{ type: "text", text: prompt, text_elements: [] }] }]);

  steerError = Object.assign(new Error("transport lost"), { statusCode: 503 });
  const lost = { ...send, id: randomUUID() };
  assert.equal((await hub.write(lost)).state, "pending");
  assert.equal((await hub.write(lost)).state, "pending");
  items.push(userItem("new-message"));
  assert.equal((await hub.write(lost)).state, "confirmed");
  assert.equal(steers.length, 2);

  steerError = Object.assign(new Error("turn ended"), { statusCode: 409 });
  const file = await upload("notes.txt", Buffer.from("keep for retry"));
  const rejected = await hub.write({ ...send, id: randomUUID(), attachments: [file.id] });
  assert.equal(rejected.state, "rejected");
  assert.match(rejected.message, /刷新会话后重试/);
  assert.equal(db.prepare("SELECT used FROM uploads WHERE id=?").get(file.id)?.used, null);
});

test("collaborative Codex checks isolation, serializes the working directory and reuses receipts", async () => {
  const root = path.join(temp, "collaboration-fixture"), workspace = path.join(root, "team");
  await mkdir(workspace, { recursive: true });
  const canonicalWorkspace = await realpath(workspace);
  const adapter = new AppServerCodex();
  Object.defineProperty(adapter, "collaborationRoot", { value: root });
  const project = adapter["project"](workspace), first = randomUUID(), second = randomUUID();
  const threads = [first, second].map(id => ({ id, cwd: workspace, projectId: project, status: { type: "idle" } }));
  const hub = new Hub(adapter);
  hub.online = true;
  hub.threads = threads;
  hub.projects = [{ projectId: project }];
  const signal = new AbortController().signal;
  const scope = randomUUID();
  const states = new Map<string, string>();
  let calls = 0, allowProfile = false;
  adapter["openScopedWorker"] = () => ({
    call: (...args: Parameters<typeof adapter["local"]["call"]>) => adapter["local"].call(...args),
    close() {},
    turnIssue() { return undefined; },
    modes: { plan: false, goals: false },
  } as unknown as typeof adapter["local"]);
  adapter["local"].call = async (method, arg) => {
    const thread = threads.find(row => row.id === arg.threadId);
    if (method === "mcpServerStatus/list") return { data: [] };
    if (method === "thread/read") return { thread: { ...thread,
      status: { type: states.get(arg.threadId) === "inProgress" ? "active" : "idle" } } };
    if (method === "thread/turns/list") return { data: [{ id: randomUUID(), status: states.get(arg.threadId) ?? "completed", items: [] }] };
    if (method === "thread/resume") {
      const profile = arg.config.default_permissions;
      const policy = arg.config.permissions[profile];
      assert.equal(policy.filesystem[canonicalWorkspace], "write");
      assert.equal(policy.filesystem[":root"], "deny");
      assert.equal(policy.network.enabled, false);
      assert.equal(arg.approvalPolicy, "never");
      return { thread, approvalPolicy: "never", runtimeWorkspaceRoots: [workspace],
        activePermissionProfile: { id: allowProfile ? profile : ":workspace" } };
    }
    assert.equal(method, "turn/start");
    assert.equal(arg.approvalPolicy, "never");
    assert.equal(arg.sandboxPolicy, undefined);
    calls++;
    states.set(arg.threadId, "inProgress");
    return { turn: { id: randomUUID() } };
  };
  const write = (threadId: string, id = randomUUID(), grant = scope, attachments?: string[]) =>
    hub.write({ action: "send", threadId, id, prompt: "work", attachments }, { scope: grant, project, signal });
  assert.equal((await write(first)).state, "rejected");
  assert.equal(calls, 0);
  allowProfile = true;
  const request = randomUUID();
  const privateFile = await upload("notes.txt", Buffer.from("isolated"), "private-scope");
  await assert.rejects(write(first, randomUUID(), scope, [privateFile.id]), /附件失效/);
  assert.equal((await write(first, request)).state, "confirmed");
  assert.equal((await write(first, request)).state, "confirmed");
  await assert.rejects(hub.receipt(request, "other-scope"), /未找到/);
  assert.equal((await write(second)).state, "rejected");
  assert.equal(calls, 1);
  states.set(first, "completed");
  assert.equal((await write(second)).state, "confirmed");
  assert.equal(calls, 2);
  adapter.close();
});

test("desktop Codex forwards messages to a running conversation and keeps it active", async () => {
  const hub = new Hub(), threadId = randomUUID(), turnId = randomUUID();
  const thread = { id: threadId, status: { type: "active" } };
  hub.threads = [thread];
  hub.online = true;
  hub.desktop.tools.set("send_message_to_thread", "codex");
  let sent = 0;
  hub.desktop.call = async (name, args) => {
    if (name === "read_thread") return { thread, turns: [{ id: turnId, status: "inProgress", items: [] }] };
    assert.equal(name, "send_message_to_thread");
    assert.deepEqual(args, { hostId: "local", threadId, prompt: "我的回复" });
    sent++;
    return { threadId };
  };
  const action = { id: randomUUID(), action: "send", threadId, prompt: "我的回复" };
  assert.equal((await hub.write(action)).state, "confirmed");
  assert.equal((await hub.write(action)).state, "confirmed");
  assert.equal(sent, 1);
  assert.equal(thread.status.type, "active");
});

test("App Server follow-ups use the configured connector model unless the composer selects another", async (t) => {
  const previous = process.env.CODEX_WEB_DEFAULT_MODEL;
  process.env.CODEX_WEB_DEFAULT_MODEL = "new-model";
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_WEB_DEFAULT_MODEL;
    else process.env.CODEX_WEB_DEFAULT_MODEL = previous;
  });
  const adapter = new AppServerCodex(), threadId = randomUUID();
  const rpc = adapter["local"];
  rpc.modes.plan = true;
  const starts: Record<string, any>[] = [];
  t.mock.method(rpc, "call", async (method: string, params: Record<string, any>) => {
    if (method === "thread/resume") return { model: "old-model" };
    assert.equal(method, "turn/start");
    starts.push(params);
    return {};
  });
  await adapter.call("send_message_to_thread", { threadId, prompt: "continue", mode: "plan" });
  await adapter.call("send_message_to_thread", { threadId, prompt: "continue", model: "explicit-model" });
  assert.equal(starts[0].model, "new-model");
  assert.equal(starts[0].collaborationMode.settings.model, "new-model");
  assert.equal(starts[1].model, "explicit-model");
});

test("Codex shows retry and failure reasons only for the affected turn", async (t) => {
  const adapter = new AppServerCodex(), hub = new Hub(adapter);
  const threadId = randomUUID(), turnId = randomUUID(), earlierTurnId = randomUUID();
  const thread = { id: threadId, status: { type: "active" } };
  const turn = { id: turnId, status: "inProgress", items: [], error: undefined as object | undefined };
  const earlier = { id: earlierTurnId, status: "completed", items: [] };
  const rpc = adapter["local"];
  t.mock.method(rpc, "call", async (method: string) => {
    if (method === "thread/read") return { thread };
    assert.equal(method, "thread/turns/list");
    return { data: [turn, earlier] };
  });
  hub.threads = [thread];
  const read = () => hub.detail(threadId);
  const secret = "test-provider-key";
  const timeout = { message: "TLS connection timeout", additionalDetails: secret };
  const notify = (method: string, params: Record<string, unknown>) =>
    rpc["updateTurnIssue"](method, { threadId, turnId, ...params });

  assert.equal(notify("error", { error: timeout, willRetry: true }), true);
  const retry = await read();
  assert.deepEqual(retry.turns[0].issue, { kind: "timeout", retrying: true });
  assert.equal(retry.turns[1].issue, undefined);
  assert.ok(!JSON.stringify(retry).includes(secret));
  assert.equal(notify("item/completed", { item: { type: "userMessage" } }), false);
  assert.equal(notify("item/agentMessage/delta", { turnId: earlierTurnId }), false);
  assert.equal(notify("item/agentMessage/delta", {}), true);
  assert.equal((await read()).turns[0].issue, undefined);

  const auth = { message: secret, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } };
  notify("error", { error: auth, willRetry: false });
  assert.deepEqual((await read()).turns[0].issue, { kind: "auth", retrying: false });
  notify("turn/completed", { turnId: undefined, turn: { id: turnId, status: "failed" } });
  turn.status = "failed";
  assert.deepEqual((await read()).turns[0].issue, { kind: "auth", retrying: false });
  turn.error = { message: secret, codexErrorInfo: "usageLimitExceeded" };
  const failed = await read();
  assert.deepEqual(failed.turns[0].issue, { kind: "rateLimit", retrying: false });
  assert.ok(!JSON.stringify(failed).includes(secret));
});

test("archive pages stay off the sync path and bookmarks survive a cold start", async () => {
  const h = new Hub(), first = randomUUID(), last = randomUUID(), turn = randomUUID();
  const row = (id: string) => ({ id, kind:"codex", hostId:"local", title:id, status:{type:"idle"}, updatedAt:1 });
  const calls: string[] = [], reads: number[] = [];
  h.desktop.call = async (name, args: any = {}) => {
    if (name === "list_projects") return {projects:[]};
    if (name === "list_threads") return {threads:[]};
    if (name === "list_archived_threads") {
      calls.push(args.cursor || "first");
      assert(args.limit <= 50);
      return args.cursor ? {threads:[row(last)]} : {threads:[row(first)], nextCursor:"page2"};
    }
    if (name === "read_thread") {
      reads.push(args.turnLimit);
      return {thread:row(args.threadId),turns:[{id:turn,status:"inProgress",items:[]}]};
    }
    throw Error(name);
  };
  await h.sync(); await h.sync(true);
  assert.deepEqual(calls, []);
  const page = await h.archivePage(100);
  assert.equal(page.nextCursor, "page2");
  assert.deepEqual(calls, ["first"]);
  assert.equal((await h.detail(last)).thread.archived, true);
  assert.equal((await h.detail(last, undefined, undefined, turn)).incremental, true);
  assert.deepEqual(reads, [8, 1]);
  assert.deepEqual(calls, ["first", "first", "page2"]);
  await h.sync(true);
  assert.equal(calls.length, 3);
});

test("opening a long conversation reads only its newest turn and leaves older pages available", async () => {
  const hub = new Hub(), id = randomUUID(), row = {id, cwd:path.join(temp,"project")};
  hub.threads = [row];
  const calls: Record<string, any>[] = [];
  hub.desktop.call = async (_name, args = {}) => {
    calls.push(args);
    if (args.itemCursor) return { items:[{id:"q",type:"userMessage",content:[{type:"text",text:"first question"}]}] };
    return {thread:row,turns:[{id:args.cursor ? "older" : "new",status:"completed",
      items:[{id:"a",type:"agentMessage",text:"newest reply"}], nextItemCursor:"earlier-steps"}],page:{nextCursor:args.cursor ? null : "earlier-turns"}};
  };
  const page = await hub.detail(id,undefined,undefined,undefined,true);
  assert.equal(calls.length,1);
  assert.equal(calls[0].turnLimit,1);
  assert.equal(page.nextCursor,"earlier-turns");
  assert.equal(page.turns?.[0].items[0].text,"newest reply");
  assert.equal(page.turns?.[0].nextItemCursor,"earlier-steps");
  assert.equal((await hub.detail(id,undefined,"earlier-steps")).items?.[0].text,"first question");
  assert.equal((await hub.detail(id,"earlier-turns",undefined,undefined,true)).turns?.[0].id,"older");
  assert.equal(calls.length,3);
});
