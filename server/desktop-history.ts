import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AppServer } from "../bridge/stdio.ts";
import type { ThreadGoal } from "../src/api.ts";
import { problem, uuid } from "./store.ts";
import { markThreadRead, readState, type ReadState } from "./read-state.ts";

const sources = ["cli", "vscode", "exec", "appServer"];
type Row = Record<string, any>;

export class DesktopHistory {
  private rpc: Pick<AppServer, "call" | "close">;
  private home: string;
  constructor(
    rpc: Pick<AppServer, "call" | "close"> = new AppServer(undefined, true),
    home = process.env.CODEX_HOME || path.join(homedir(), ".codex"),
  ) {
    this.rpc = rpc;
    this.home = home;
  }

  close() { this.rpc.close(); }

  private receipts = new Map<string, ReadState>();
  private supportsReceipts = false;

  markRead(id: string, revision: string) {
    return markThreadRead(this.rpc, id, revision);
  }

  // Reuse the full history scan. Between scans ask only for indexed rows,
  // in batches, so opening the sidebar never loads individual transcripts.
  async readStates(ids: string[], full: boolean) {
    if (full || !this.supportsReceipts) return this.receipts;
    const next = new Map<string, ReadState>();
    try {
      for (let i = 0; i < ids.length; i += 100) {
        const includedThreadIds = ids.slice(i, i + 100);
        const page = await this.rpc.call("thread/list", {
          archived: false, limit: 100, modelProviders: [], sourceKinds: sources, includedThreadIds,
        });
        if (!page.readStates) return this.receipts;
        for (const id of includedThreadIds) {
          const state = readState(page.readStates[id]);
          if (state) next.set(id, state);
        }
      }
      this.receipts = next;
    } catch { /* Keep the last snapshot during a transient App Server outage. */ }
    return this.receipts;
  }

  // The desktop owns the thread. Never resume it to inspect its goal.
  async goal(threadId: string): Promise<{ goal: ThreadGoal | null } | { goalError: string }> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const { goal } = await Promise.race([
        this.rpc.call("thread/goal/get", { threadId }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Goal query timed out")), 400);
        }),
      ]);
      if (goal == null) return { goal: null };
      if ((goal.threadId && goal.threadId !== threadId) || typeof goal.objective !== "string" ||
          typeof goal.status !== "string") throw new Error("Unexpected thread goal");
      return { goal: {
        objective: goal.objective, status: goal.status,
        tokensUsed: goal.tokensUsed ?? 0, tokenBudget: goal.tokenBudget ?? null,
        timeUsedSeconds: goal.timeUsedSeconds,
      } };
    } catch {
      return { goalError: "暂时无法同步桌面目标" };
    } finally {
      clearTimeout(timer);
    }
  }

  async list(archived: boolean, caller: string): Promise<Row[]> {
    const receipts = new Map<string, ReadState>();
    let supported = false;
    const { rows, excluded } = await this.index(archived, caller)
      .catch(() => ({ rows: new Map<string, Row>(), excluded: new Set<string>() }));
    try {
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await this.rpc.call("thread/list", {
          archived, cursor, limit: 100, modelProviders: [], sourceKinds: sources,
        });
        if (page.readStates) supported = true;
        for (const t of page.data) {
          if (!uuid(t.id) || excluded.has(t.id) ||
              /^(aeon|aeon_child|cloud_threads\.)/.test(t.threadSource || "")) continue;
          const state = readState(page.readStates?.[t.id]);
          if (state) receipts.set(t.id, state);
          rows.set(t.id, {
            id: t.id, title: t.name || t.preview?.slice(0, 100) || rows.get(t.id)?.title || "未命名会话",
            cwd: t.cwd, updatedAt: t.updatedAt, createdAt: t.createdAt,
          });
        }
        cursor = page.nextCursor || undefined;
        if (cursor && seen.has(cursor)) break;
        if (cursor) seen.add(cursor);
      } while (cursor);
      if (!archived) {
        this.receipts = receipts;
        this.supportsReceipts = supported;
      }
    } catch {
      // Keep indexed titles available when a local history file or App Server is unavailable.
    }
    return [...rows.values()].map(t => ({
      ...t, hostId: "local", kind: "codex", status: { type: "idle" }, historyOnly: true,
    }));
  }

  private async index(archived: boolean, caller: string) {
    const files = (await readdir(this.home)).filter(name => /^state_\d+\.sqlite$/.test(name));
    files.sort((a, b) => Number(b.match(/\d+/)![0]) - Number(a.match(/\d+/)![0]));
    const rows = new Map<string, Row>();
    const excluded = new Set<string>();
    if (!files[0]) return { rows, excluded };
    const db = new DatabaseSync(path.join(this.home, files[0]), { readOnly: true });
    try {
      const columns = db.prepare("PRAGMA table_info(threads)").all().map(c => c.name);
      const title = columns.includes("name") ? "coalesce(nullif(name, ''), title)" : "title";
      const optional = ["attached_thread_parent_id", "creator_user_id", "creator_account_id", "thread_source"]
        .map(name => columns.includes(name) ? name : "NULL AS " + name).join(", ");
      const owner = db.prepare(`SELECT ${optional} FROM threads WHERE id=?`).get(caller);
      for (const row of db.prepare(
        `SELECT id, substr(${title}, 1, 200) AS title, cwd, archived, ${optional},
          updated_at AS updatedAt, created_at AS createdAt
          FROM threads WHERE source IN (?, ?, ?, ?)`,
      ).iterate(...sources)) {
        const { id, title, cwd, updatedAt, createdAt } = row;
        if (!uuid(id)) continue;
        if (row.attached_thread_parent_id ||
            (row.creator_user_id && row.creator_user_id !== owner?.creator_user_id) ||
            (row.creator_account_id && row.creator_account_id !== owner?.creator_account_id) ||
            /^(aeon|aeon_child|cloud_threads\.)/.test(String(row.thread_source || ""))) {
          excluded.add(id);
        } else if (Boolean(row.archived) === archived) {
          rows.set(id, { id, title: title || "未命名会话", cwd, updatedAt, createdAt });
        }
      }
      return { rows, excluded };
    } finally {
      db.close();
    }
  }

  async read(threadId: string, page: { cursor?: string; turnLimit?: number }) {
    try {
      const result = await this.rpc.call("thread/turns/list", {
        threadId, cursor: page.cursor, limit: page.turnLimit || 8,
        sortDirection: "desc", itemsView: "full",
      });
      return { turns: result.data, page: { nextCursor: result.nextCursor } };
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 503)
        throw problem("本机历史查询服务暂不可用。", 503);
      throw problem("无法读取这条旧会话的本机历史文件。", 404);
    }
  }

  async fork(threadId: string) {
    const { thread } = await this.rpc.call("thread/fork", { threadId, excludeTurns: true });
    if (!uuid(thread?.id)) throw problem("Codex 未返回新会话标识", 503);
    return thread.id;
  }
}
