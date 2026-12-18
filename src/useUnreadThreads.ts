import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Notice } from "./api";

interface Inbox {
  cursor: number;
  pending: Record<string, { id: number; turn: string }>;
  seen: Record<string, string>;
}

// Each workbench is mounted for exactly one account and device. Persist only
// IDs, so a result stays unread even after it leaves the event feed.
export function useUnreadThreads(prefix: string, events: Notice[] | null) {
  const key = prefix + "thread-inbox";
  const memory = useRef<Inbox | null>(null);
  const seenBeforeIndex = useRef<Record<string, string>>({});
  const persistent = useRef(true);
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const read = useCallback((): Inbox | null => {
    if (persistent.current) {
      try {
        const raw = localStorage.getItem(key);
        if (raw) return JSON.parse(raw);
      } catch { persistent.current = false; }
    }
    return memory.current;
  }, [key]);
  const save = useCallback((next: Inbox) => {
    memory.current = next;
    setInbox(next);
    if (persistent.current) {
      try { localStorage.setItem(key, JSON.stringify(next)); }
      catch { persistent.current = false; }
    }
  }, [key]);

  useLayoutEffect(() => {
    if (!events) return;
    const old = read();
    const cursor = events.reduce((max, e) => Math.max(max, e.id), old?.cursor ?? 0);
    // Existing history has no read receipts on a browser's first visit.
    if (!old) { save({ cursor, pending: {}, seen: seenBeforeIndex.current }); return; }
    if (cursor === old.cursor) {
      if (!memory.current) { memory.current = old; setInbox(old); }
      return;
    }
    const pending = { ...old.pending };
    for (const e of events) {
      if (e.id > old.cursor && e.id > (pending[e.thread]?.id ?? 0) &&
          (e.state === "任务完成" || e.state === "任务未完成") && old.seen[e.thread] !== e.turn)
        pending[e.thread] = { id: e.id, turn: e.turn };
    }
    save({ ...old, cursor, pending });
  }, [events, read, save]);

  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (e.key !== key) return;
      memory.current = null;
      memory.current = read();
      setInbox(memory.current);
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key, read]);

  const markRead = useCallback((thread: string, through: number, turn: string, finished: boolean) => {
    const current = read();
    if (!current) {
      if (finished) seenBeforeIndex.current[thread] = turn;
      return;
    }
    const item = current?.pending[thread];
    const clear = item && (item.turn === turn ? finished : item.id <= through);
    const remember = finished && current.seen[thread] !== turn;
    if (!clear && !remember) return;
    const pending = { ...current.pending };
    if (clear) delete pending[thread];
    save({ ...current, pending, seen: remember ? { ...current.seen, [thread]: turn } : current.seen });
  }, [read, save]);
  const receipt = useCallback((thread: string) => memory.current?.pending[thread]?.id || 0, []);
  return { pending: inbox?.pending, receipt, markRead };
}
