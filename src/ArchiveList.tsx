import { tr } from "./i18n.ts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Archive } from "lucide-react";
import { threadPage, type Thread } from "./api";
import { useWorkspace } from "./workspace";

export function ArchiveList({ renderRow }: { renderRow: (thread: Thread) => ReactNode }) {
  const { api } = useWorkspace();
  const [rows, setRows] = useState<Thread[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [request, setRequest] = useState<{ cursor: string | null }>({ cursor: null });
  const seen = useRef(new Set<string>());
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    threadPage(true, request.cursor, api).then(page => {
      if (!live) return;
      if (page.nextCursor && seen.current.has(page.nextCursor)) throw new Error(tr("归档列表已变化，请重新打开"));
      if (page.nextCursor) seen.current.add(page.nextCursor);
      setRows(old => [...new Map([...old, ...page.threads].map(t => [t.id, t])).values()]);
      setNext(page.nextCursor);
    }).catch(e => { if (live) setError(e.message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [api, request]);
  return <article className="home">
    <Archive className="heroGlyph" /><h1>{tr("已归档会话")}</h1>
    <div className="list">{rows.map(renderRow)}</div>
    {loading ? <p className="muted" role="status">{tr("正在读取归档会话…")}</p>
      : error ? <p role="alert">{error} <button onClick={() => setRequest({ ...request })}>{tr("重试")}</button></p>
      : next ? <button className="moreNav" onClick={() => setRequest({ cursor: next })}>{tr("加载更多归档会话")}</button>
      : !rows.length && <p className="muted">{tr("还没有归档会话")}</p>}
  </article>;
}
