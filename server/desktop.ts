import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getSetting, setSetting, uuid, problem } from "./store.ts";

import { desktopPipes, pipeRpc } from "../bridge/pipe.ts";
type Arguments = Record<string, unknown>;
const rpc = pipeRpc;
export class Desktop {
  private discover: typeof desktopPipes;
  constructor(discover = desktopPipes) {
    this.discover = discover;
  }
  pipe = "";
  caller = "";
  turn = "";
  tools = new Map<string, string>();
  modelFields: Record<string, string[]> = {};
  ready = false;
  connecting?: Promise<void>;
  async invoke(
    name: string,
    args: Arguments = {},
    caller = this.caller,
    turn = this.turn,
  ) {
    if (!this.tools.has(name)) throw problem("当前桌面版本缺少 " + name, 501);
    const response = await rpc(
      this.pipe,
      "tools/call",
      {
        namespace: this.tools.get(name),
        tool: name,
        arguments: args,
        callerSource: "codex",
        hostId: "local",
        threadId: caller,
        turnId: turn || randomUUID(),
        callId: "codex-web-" + randomUUID(),
      },
      name === "delete_thread" ? 180000 : 20000,
    );
    const text = (response.contentItems || [])
      .filter((i: any) => i.type === "inputText")
      .map((i: any) => i.text)
      .join("\n");
    if (!response.success) throw problem(text || "桌面拒绝了该操作", 409);
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  async call(name: string, args: Arguments = {}) {
    await this.connect();
    try {
      return await this.invoke(name, args);
    } catch (e) {
      if (!(e as any).statusCode) this.ready = false;
      throw e;
    }
  }
  connect() {
    if (this.ready) return Promise.resolve();
    return (this.connecting ??= this.open().finally(() => {
      this.connecting = undefined;
    }));
  }
  private async open() {
    const own = getSetting("controller"),
      marker = getSetting("controller-marker");
    const pipes = await this.discover();
    if (!pipes.length) throw problem("请先打开 Codex 桌面，并完成一次对话", 503);
    let ids = [own, process.env.CODEX_THREAD_ID].filter(uuid);
    if (!own) {
      const index = await readFile(
        path.join(
          process.env.CODEX_HOME || path.join(homedir(), ".codex"),
          "session_index.jsonl",
        ),
        "utf8",
      ).catch(() => "");
      const recent = index
        .trim()
        .split("\n")
        .reverse()
        .flatMap((line) => {
          try {
            return [JSON.parse(line).id];
          } catch {
            return [];
          }
        })
        .filter(uuid);
      ids = [...new Set([...ids, ...recent.slice(0, 8)])];
    }
    let last = "请先打开 Codex 桌面，并完成一次对话";
    for (const pipe of pipes) {
      try {
        const { tools } = await rpc(
          pipe,
          "tools/list",
          { threadStartKind: "all" },
          2500,
        );
        if (!Array.isArray(tools) || !["list_threads","list_projects","read_thread"].every(
          name => tools.some(t => t.name === name))) continue;
        last = own ? "无法读取专用控制会话，请确认 Codex 桌面当前登录的账号。"
          : "请先打开 Codex 桌面，并完成一次对话";
        this.tools = new Map(tools.map((t: any) => [t.name, t.namespace]));
        this.modelFields = Object.fromEntries(
          tools
            .filter((t: any) =>
              ["create_thread", "send_message_to_thread"].includes(t.name),
            )
            .map((t: any) => [
              t.name,
              ["model", "thinking"].filter((k) =>
                Object.hasOwn(t.inputSchema?.properties || {}, k),
              ),
            ]),
        );
        this.pipe = pipe;
      } catch {
        continue;
      }
      for (const id of ids) {
        let result;
        try {
          result = await this.invoke(
            "read_thread",
            {
              threadId: id,
              hostId: "local",
              turnLimit: 1,
              maxOutputCharsPerItem: own ? 4000 : 0,
            },
            id,
            "",
          );
        } catch {
          continue;
        }
        if (result.thread?.hostId !== "local" || !result.turns?.[0]?.id)
          continue;
        this.caller = id;
        this.turn = result.turns[0].id;
        if (own) {
          if (id !== own || !marker) continue;
          if (!(await this.owned(id, marker))) {
            last = "专用控制会话的标记尚未就绪";
            continue;
          }
        } else {
          const key = marker || randomUUID();
          const title = "Codex Hub 控制 · " + key.slice(0, 8);
          let created: string | undefined;
          if (marker) {
            const suffix = key.slice(0, 8);
            const titles = [title, "Codex Web 控制 · " + suffix, "AI Hub Web 控制 · " + suffix];
            const list = await this.invoke("list_threads", { limit: 50 });
            for (const t of [
              ...(list.threads || []),
              ...(list.pinnedThreads || []),
            ])
              if (titles.includes(t.title) && (await this.owned(t.id, key))) {
                created = t.id;
                break;
              }
            if (!created)
              throw problem(
                "控制会话创建结果待核对，请在桌面查看 " + title,
                503,
              );
          } else {
            setSetting("controller-marker", key);
            const reply = await this.invoke("create_thread", {
              title,
              target: { type: "projectless" },
              prompt:
                "这是 Codex Hub 的本机控制会话。管理标识 " +
                key +
                "。仅回复“已就绪”，无需调用工具。",
            });
            created = reply.threadId;
          }
          if (!uuid(created))
            throw problem("桌面正在建立专用会话，请稍后刷新", 503);
          setSetting("controller", created);
          throw problem("正在初始化专用控制会话", 503);
        }
        this.ready = true;
        return;
      }
    }
    throw problem(last, 503);
  }
  private async owned(id: string, marker: string) {
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const page = await this.invoke("read_thread", {
        threadId: id,
        turnLimit: 10,
        includeOutputs: true,
        maxOutputCharsPerItem: 4000,
        ...(cursor ? { cursor } : {}),
      });
      if (
        page.turns?.some((t: any) =>
          t.items?.some(
            (i: any) =>
              (i.type === "userMessage" &&
                JSON.stringify(i.content).includes(marker)) ||
              (i.type === "functionCallOutput" &&
                i.namespace === "codex_app" &&
                i.name === "create_thread" &&
                i.output?.text?.includes(marker)),
          ),
        )
      )
        return true;
      cursor = page.page?.nextCursor;
      if (cursor && seen.has(cursor)) break;
      if (cursor) seen.add(cursor);
    } while (cursor);
    return false;
  }
}
