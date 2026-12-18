import { tr } from "./i18n.ts";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import { flushSync } from "react-dom";
import { ArrowDown, History, LoaderCircle, RotateCw } from "lucide-react";
import type { Detail, Item } from "./api";
import { useWorkspace } from "./workspace";

interface PageRequest { cursor: string; turn?: string }
interface Boundary { turn: string; count: number }

export function ConversationViewport({ thread, scroll, stick, onBottom, children }: {
  thread: string | null;
  scroll: RefObject<HTMLDivElement | null>;
  stick: RefObject<boolean>;
  onBottom?: () => void;
  children: ReactNode;
}) {
  const [away, setAway] = useState(false);
  const acknowledge = useEffectEvent(() => onBottom?.());
  useLayoutEffect(() => {
    const el = scroll.current;
    setAway(false);
    if (!thread || !el) return;
    stick.current = true;
    const sync = () => {
      // Allow for fractional scrollTop at non-integer zoom levels.
      stick.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 2;
      setAway(!stick.current);
      if (stick.current) acknowledge();
    };
    const resize = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
      sync();
    });
    resize.observe(el);
    if (el.firstElementChild) resize.observe(el.firstElementChild);
    el.addEventListener("scroll", sync, { passive: true });
    return () => {
      resize.disconnect();
      el.removeEventListener("scroll", sync);
    };
  }, [thread, scroll, stick]);

  function jumpToLatest() {
    const el = scroll.current;
    if (!el) return;
    stick.current = true;
    el.scrollTop = el.scrollHeight;
    setAway(false);
    onBottom?.();
  }

  return <>
    <div className="content" tabIndex={thread ? 0 : undefined} ref={scroll}>{children}</div>
    {thread && away && (
      <div className="jumpToLatest">
        <button type="button" aria-label={tr("回到最新消息")} title={tr("回到最新消息")} onClick={jumpToLatest}>
          <ArrowDown size={23} strokeWidth={1.6} aria-hidden="true" />
        </button>
      </div>
    )}
  </>;
}

export function useConversationHistory(
  id: string | null, detail: Detail | null, setDetail: Dispatch<SetStateAction<Detail | null>>,
  scroll: RefObject<HTMLDivElement | null>, stick: RefObject<boolean>,
) {
  const { api } = useWorkspace();
  const current = useRef(detail);
  const request = useRef<PageRequest | null>(null);
  const itemRequest = useRef<PageRequest | null>(null);
  const visited = useRef(new Map<string, { next: string; cursors: Set<string> }>());
  const prefetched = useRef(false);
  const [pending, setPending] = useState<PageRequest | null>(null);
  const [itemPending, setItemPending] = useState<PageRequest | null>(null);
  const [itemErrors, setItemErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [failed, setFailed] = useState<PageRequest | null>(null);
  const [boundary, setBoundary] = useState<Boundary | null>(null);

  useLayoutEffect(() => { current.current = detail; }, [detail]);
  useLayoutEffect(() => {
    prefetched.current = false;
    visited.current.clear();
    setItemPending(null);
    setItemErrors(new Map());
    setPending(null);
    setFailed(null);
    setBoundary(null);
    return () => { request.current = null; itemRequest.current = null; };
  }, [id]);

  const load = useCallback(async (cursor: string, turn?: string, button?: HTMLButtonElement, initial = false) => {
    const slot = turn ? itemRequest : request;
    const setBusy = turn ? setItemPending : setPending;
    if (!id || slot.current) return;
    const op = { cursor, turn };
    slot.current = op;
    setBusy(op);
    if (!turn) setFailed(null);
    if (!initial) stick.current = false;
    try {
      const query = turn ? "itemCursor=" : "view=recent&cursor=";
      const page = await api<Detail | { items: Item[]; nextItemCursor?: string }>(
        "threads/" + id + "?" + query + encodeURIComponent(cursor),
      );
      if (slot.current !== op) return;
      const old = current.current;
      if (!old || old.thread.id !== id) return;
      const target = turn ? old.turns.find(t => t.id === turn) : null;
      if ((turn ? target?.nextItemCursor : old.nextCursor) !== cursor) return;

      if (turn ? !("items" in page) : !("turns" in page)) throw Error(tr("历史分页格式无效"));
      if (turn && "items" in page) {
        const chain = visited.current.get(turn);
        const cursors = chain?.next === cursor ? chain.cursors : new Set<string>();
        cursors.add(cursor);
        if (page.nextItemCursor && cursors.has(page.nextItemCursor)) throw Error(tr("历史分页重复"));
        if (page.nextItemCursor) visited.current.set(turn, { next: page.nextItemCursor, cursors });
        else visited.current.delete(turn);
      }
      const olderTurns = "turns" in page ? page.turns : [];
      const known = new Set(old.turns.map(t => t.id));
      const added = olderTurns.filter(t => !known.has(t.id)).length;

      // Measure at arrival so scrolling during a slow request is respected.
      const el = scroll.current;
      const viewport = el?.getBoundingClientRect();
      const anchor = el && viewport && !stick.current
        ? Array.from(el.querySelectorAll<HTMLElement>(".message, .workLog, .timeLabel")).find(node =>
          node.getBoundingClientRect().bottom > viewport.top && node.getBoundingClientRect().height > 0)
        : undefined;
      const before = anchor?.getBoundingClientRect().top;
      const restoreFocus = button && document.activeElement === button;
      // Commit and compensate in one frame, before the new messages can paint.
      flushSync(() => {
        setDetail(latest => {
          if (!latest || latest.thread.id !== id) return latest;
          if ("items" in page) return {
            ...latest,
            turns: latest.turns.map(t => t.id !== turn || t.nextItemCursor !== cursor ? t : {
              ...t,
              items: [...new Map([...page.items, ...t.items].map(i => [i.id, i])).values()],
              nextItemCursor: page.nextItemCursor,
            }),
          };
          if (latest.nextCursor !== cursor) return latest;
          const turns = new Map(latest.turns.map(t => [t.id, t]));
          for (const t of page.turns) if (!turns.has(t.id)) turns.set(t.id, t);
          return { ...latest, turns: [...turns.values()], nextCursor: page.nextCursor };
        });
        if (!initial && !turn && added && old.turns.length)
          setBoundary({ turn: old.turns[old.turns.length - 1].id, count: added });
      });
      if (el && anchor?.isConnected && before !== undefined) {
        el.scrollTop += anchor.getBoundingClientRect().top - before;
      }
      if (restoreFocus && !turn && added)
        el?.querySelector<HTMLElement>(".historyBoundary")?.focus({ preventScroll: true });
    } catch {
      if (slot.current === op) {
        if (turn) setItemErrors(previous => new Map(previous).set(turn, cursor));
        else setFailed(op);
      }
    } finally {
      if (slot.current === op) {
        slot.current = null;
        setBusy(null);
      }
    }
  }, [api, id, scroll, setDetail, stick]);

  useEffect(() => {
    if (!detail || detail.thread.id !== id || detail.turns.length !== 1 ||
        !detail.nextCursor || prefetched.current || request.current) return;
    prefetched.current = true;
    // Paint the newest turn first, then fetch one eight-turn history page.
    void load(detail.nextCursor, undefined, undefined, true);
  }, [detail, id, load, pending]);

  // The desktop pages tool calls and user messages together. Fill visible turns
  // after the recent reply paints, including turns reached by scrolling back.
  useEffect(() => {
    const root = scroll.current;
    if (!root || !detail || detail.thread.id !== id || itemPending) return;
    const turns = new Map(detail.turns.filter(t =>
      t.nextItemCursor && itemErrors.get(t.id) !== t.nextItemCursor
    ).map(t => [t.id, t]));
    if (!turns.size) return;
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (!active || itemRequest.current) return;
      for (const entry of entries.reverse()) {
        const turn = turns.get((entry.target as HTMLElement).dataset.turnId!);
        if (entry.isIntersecting && turn?.nextItemCursor) {
          void load(turn.nextItemCursor, turn.id, undefined, true);
          break;
        }
      }
    }, { root, rootMargin: "160px 0px" });
    for (const node of root.querySelectorAll<HTMLElement>("[data-turn-id]")) {
      if (turns.has(node.dataset.turnId!)) observer.observe(node);
    }
    return () => { active = false; observer.disconnect(); };
  }, [detail, id, itemPending, itemErrors, load, scroll]);

  const cursor = detail?.thread.id === id ? detail?.nextCursor : null;
  useLoadAtTop(scroll, !!cursor && !request.current && !(failed?.cursor === cursor && !failed.turn),
    () => { if (cursor) void load(cursor); });
  return { load, pending, itemPending, failed, itemErrors, boundary };
}

export function useLoadAtTop(scroll: RefObject<HTMLDivElement | null>, enabled: boolean, load: () => void) {
  const onTop = useEffectEvent(load);
  useEffect(() => {
    const el = scroll.current;
    if (!el || !enabled) return;
    let previous = el.scrollTop;
    let touchY = 0;
    let armed = false;
    const checkTop = () => {
      if (!armed || el.scrollTop > 32) return;
      armed = false;
      onTop();
    };
    const onScroll = () => {
      if (el.scrollTop < previous) checkTop();
      previous = el.scrollTop;
    };
    const onWheel = (e: WheelEvent) => {
      armed = e.deltaY < 0;
      if (armed) checkTop();
    };
    const onTouchStart = (e: TouchEvent) => { touchY = e.touches[0].clientY; };
    const onTouchMove = (e: TouchEvent) => {
      armed = e.touches[0].clientY > touchY;
      touchY = e.touches[0].clientY;
      if (armed) checkTop();
    };
    const onPointer = () => { armed = true; };
    const onKey = (e: KeyboardEvent) => {
      armed = ["Home", "PageUp", "ArrowUp"].includes(e.key) || (e.key === " " && e.shiftKey);
      if (armed) checkTop();
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("pointerdown", onPointer);
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("pointerdown", onPointer);
      el.removeEventListener("keydown", onKey);
    };
  }, [enabled, scroll]);
}

export function HistoryPager({ loading, disabled, retry, onLoad }: {
  loading: boolean; disabled: boolean; retry: boolean; onLoad: (button: HTMLButtonElement) => void;
}) {
  const Icon = loading ? LoaderCircle : retry ? RotateCw : History;
  return (
    <div className="historyPager">
      <button type="button" aria-disabled={disabled} aria-busy={loading}
        onClick={e => { if (!disabled) onLoad(e.currentTarget); }}>
        <Icon size={15} className={loading ? "spin" : undefined} aria-hidden="true" />
        {loading ? tr("正在加载较早对话…") : retry ? tr("加载失败，点击重试") : tr("上滑加载更早的对话")}
      </button>
    </div>
  );
}
