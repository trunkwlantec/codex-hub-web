import type { AppServer } from "../bridge/stdio.ts";
import type { Thread } from "../src/api.ts";
import { problem } from "./store.ts";

export type ReadState = NonNullable<Thread["readState"]>;

export function readState(raw: any): ReadState | undefined {
  if (!raw || typeof raw.revision !== "string" || !raw.revision || raw.revision.length > 256) return;
  if (raw.firstUnread !== null && raw.firstUnread?.type !== "threadStart" &&
      !(raw.firstUnread?.type === "turn" && typeof raw.firstUnread.turnId === "string")) return;
  return { unread: raw.firstUnread !== null, revision: raw.revision };
}

export async function markThreadRead(rpc: Pick<AppServer, "call">, threadId: string, expectedRevision: string) {
  const result = await rpc.call("thread/readState/update", {
    threadId, operation: { type: "read" }, expectedRevision,
  });
  const state = readState(result.readState);
  if (!state || state.unread) throw problem("桌面已读状态已变化", 409);
  return state;
}
