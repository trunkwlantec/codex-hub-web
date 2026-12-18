import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Item, Turn } from "../src/api.ts";
import type { Hub } from "./hub.ts";
import { codexAttention } from "../shared/codex-attention.ts";
import { problem } from "./store.ts";

const key = randomBytes(32);
function signature(thread: string, kind: string, value: string) {
  return createHmac("sha256", key).update(JSON.stringify([thread, kind, value])).digest();
}
function cursorFor(thread: string, kind: string, cursor?: string | null) {
  if (!cursor) return null;
  const value = Buffer.from(cursor).toString("base64url");
  return value + "." + signature(thread, kind, value).toString("base64url");
}
function readCursor(thread: string, kind: string, cursor?: string) {
  if (cursor === undefined) return;
  const match = typeof cursor === "string" && /^([a-z0-9_-]{1,4096})\.([a-z0-9_-]{43})$/i.exec(cursor);
  if (!match || !timingSafeEqual(Buffer.from(match[2], "base64url"), signature(thread, kind, match[1])))
    throw problem("历史分页已更新，请刷新会话", 409);
  return Buffer.from(match[1], "base64url").toString();
}
function visibleItems(items: Item[]) {
  return items.filter(item => ["user", "assistant", "progress"].includes(item.role))
    .map(item => ({
      id: item.id, role: item.role, text: item.displayText ?? item.text,
      attachments: item.attachments, files: item.files,
    }));
}
export async function sharedHistory(hub: Hub, threadId: string, query: { cursor?: string; itemCursor?: string; latest?: string }) {
  const cursor = readCursor(threadId, "turns", query.cursor);
  const itemCursor = readCursor(threadId, "items", query.itemCursor);
  const latest = readCursor(threadId, "latest", query.latest);
  if ([cursor, itemCursor, latest].filter(Boolean).length > 1) throw problem("历史分页无效");
  const result = await hub.detail(threadId, cursor, itemCursor, latest);
  if ("items" in result)
    return { items: visibleItems(result.items as Item[]), nextItemCursor: cursorFor(threadId, "items", result.nextItemCursor) };
  return {
    title: result.thread.title || "未命名会话",
    attention: codexAttention(result.thread),
    latest: cursorFor(threadId, "latest", result.turns[0]?.id),
    incremental: result.incremental,
    historyUnavailable: result.historyUnavailable,
    turns: result.turns.map((t: Turn) => ({
      id: t.id, status: t.status, startedAt: t.startedAt, durationMs: t.durationMs,
      items: visibleItems(t.items), nextItemCursor: cursorFor(threadId, "items", t.nextItemCursor) ?? undefined,
    })),
    nextCursor: cursorFor(threadId, "turns", result.nextCursor),
  };
}
