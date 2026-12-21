import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { AppServer } from "../bridge/stdio.ts";

test("only managed Codex sessions present single-use command, file and network approvals", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "codex-approval-rpc-"));
  const previous = { cwd: process.cwd(), bin: process.env.CODEX_BIN };
  const managed = new AppServer(undefined, false, true);
  const worker = new AppServer();
  t.after(async () => {
    managed.close(); worker.close();
    process.chdir(previous.cwd);
    if (previous.bin === undefined) delete process.env.CODEX_BIN;
    else process.env.CODEX_BIN = previous.bin;
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await writeFile(path.join(directory, "app-server"), String.raw`
const readline = require("node:readline");
const send = data => console.log(JSON.stringify(data));
const decisions = [], threads = new Map();
readline.createInterface({input:process.stdin}).on("line", line => {
  const {id,method,params,result} = JSON.parse(line);
  if (!method) {
    if (result) decisions.push({id, decision: result.decision});
    return;
  }
  if (method === "fixture/queue") {
    const {requestId, threadId, turnId, item, request, details} = params;
    threads.set(requestId, threadId);
    if (item) send({method:"item/started", params:{threadId, turnId, item}});
    send({id:requestId, method:request, params:{threadId, turnId, itemId:item?.id ?? "preview", ...details}});
  }
  if (method === "fixture/resolve") {
    send({method:"serverRequest/resolved",params:{threadId:threads.get(params.id),requestId:params.id}});
  }
  if (method === "fixture/complete") {
    send({method:"turn/completed",params:{threadId:params.threadId,turn:{id:params.turnId,status:"completed"}}});
  }
  if (id !== undefined) send({id,result:method === "fixture/decisions" ? {decisions} : {}});
});`);
  process.chdir(directory);
  process.env.CODEX_BIN = process.execPath;

  const threadId = randomUUID(), turnId = randomUUID(), other = randomUUID();
  const command = { threadId, turnId, requestId: "cmd-1", request: "item/commandExecution/requestApproval",
    item: { id: "preview", type: "commandExecution", command: "echo hello", cwd: directory },
    details: { availableDecisions: ["accept", "acceptForSession", "decline"] } };
  await managed.call("fixture/queue", command);
  const [approval] = managed.approvalsFor(threadId);
  assert.equal(approval.command, "echo hello");
  assert.equal(approval.cwd, directory);
  assert.equal(approval.canAllow, true);
  assert.deepEqual(managed.approvalsFor(other), []);
  assert.deepEqual((await managed.call("fixture/decisions", {})).decisions, []);
  await assert.rejects(managed.decideApproval(other, approval.token, "accept"), { statusCode: 409 });
  await assert.rejects(managed.decideApproval(threadId, approval.token, "acceptForSession" as never), { statusCode: 400 });
  await assert.rejects(managed.decideApproval(threadId, approval.token, "cancel"), { statusCode: 400 });
  await managed.decideApproval(threadId, approval.token, "accept");
  await assert.rejects(managed.decideApproval(threadId, approval.token, "accept"), { statusCode: 409 });
  assert.equal(managed.approvalsFor(threadId)[0].submitted, true);
  assert.deepEqual((await managed.call("fixture/decisions", {})).decisions, [{ id: "cmd-1", decision: "accept" }]);
  await managed.call("fixture/resolve", { id: "cmd-1" });
  assert.deepEqual(managed.approvalsFor(threadId), []);

  await managed.call("fixture/queue", { threadId, turnId, requestId: "file-1", request: "item/fileChange/requestApproval",
    item: { type: "fileChange", id: "file-preview", changes: [{ path: "notes.txt", kind: { type: "update" }, diff: "+new" }] } });
  const [file] = managed.approvalsFor(threadId);
  assert.equal(file.files?.[0].path, "notes.txt");
  assert.equal(file.files?.[0].diff, "+new");
  await managed.decideApproval(threadId, file.token, "decline");
  assert.deepEqual((await managed.call("fixture/decisions", {})).decisions.at(-1), { id: "file-1", decision: "decline" });
  await managed.call("fixture/resolve", { id: "file-1" });

  await managed.call("fixture/queue", { ...command, requestId: "cancel-only",
    details: { availableDecisions: ["accept", { acceptWithExecpolicyAmendment: {} }, "cancel"] } });
  const [cancelOnly] = managed.approvalsFor(threadId);
  assert.equal(cancelOnly.canDeny, false);
  assert.equal(cancelOnly.canCancel, true);
  await assert.rejects(managed.decideApproval(threadId, cancelOnly.token, "decline"), { statusCode: 400 });
  await managed.decideApproval(threadId, cancelOnly.token, "cancel");
  assert.deepEqual((await managed.call("fixture/decisions", {})).decisions.at(-1), { id: "cancel-only", decision: "cancel" });
  await managed.call("fixture/resolve", { id: "cancel-only" });

  await managed.call("fixture/queue", { ...command, requestId: "network-1",
    details: { networkApprovalContext: { host: "example.test", protocol: "https" } } });
  const [network] = managed.approvalsFor(threadId);
  assert.equal(network.kind, "network");
  assert.equal(network.network?.host, "example.test");
  assert.equal(network.command, undefined);
  await managed.call("fixture/complete", { threadId, turnId });
  assert.deepEqual(managed.approvalsFor(threadId), []);
  await assert.rejects(managed.decideApproval(threadId, network.token, "accept"), { statusCode: 409 });

  await managed.call("fixture/queue", { ...command, requestId: "unknown", item: undefined });
  const [incomplete] = managed.approvalsFor(threadId);
  assert.equal(incomplete.canAllow, false);
  await assert.rejects(managed.decideApproval(threadId, incomplete.token, "accept"), { statusCode: 400 });

  await worker.call("fixture/queue", command);
  assert.deepEqual(worker.approvalsFor(threadId), []);
  assert.deepEqual((await worker.call("fixture/decisions", {})).decisions, [{ id: "cmd-1", decision: "decline" }]);
});
