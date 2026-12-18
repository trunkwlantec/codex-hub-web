import { tr } from "./i18n.ts";
import { useState } from "react";
import { ArrowDown, ArrowUp, Globe } from "lucide-react";
import { Modal } from "./Modal";
import { api } from "./api";

export type PortalTab = { key: string; label: string; icon?: string; tool: string; shared?: boolean };

export function sortTabs<T extends PortalTab>(tabs: T[], order: string[]) {
  const positions = new Map(order.map((key, i) => [key, i]));
  return [...tabs].sort((a, b) => (positions.get(a.key) ?? order.length) - (positions.get(b.key) ?? order.length));
}

export function TabOrderDialog({ tabs, close, save }: {
  tabs: PortalTab[]; close: () => void; save: (order: string[]) => void;
}) {
  const [rows, setRows] = useState(tabs);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function move(index: number, offset: number) {
    setRows(list => {
      const next = [...list];
      [next[index], next[index + offset]] = [next[index + offset], next[index]];
      return next;
    });
  }
  async function submit() {
    setBusy(true); setError("");
    try {
      const order = rows.map(row => row.key);
      await api("account/tab-order", { order });
      save(order);
    } catch (e) { setError(e instanceof Error ? e.message : tr("保存失败")); }
    finally { setBusy(false); }
  }
  return <Modal title={tr("调整标签顺序")} className="portalModal tabOrderDialog" close={() => { if (!busy) close(); }}>
    {rows.length === 0 ? <p className="muted">{tr("暂无可排序的标签。")}</p> : <ol>
      {rows.map((row, i) => <li key={row.key}>
        {row.icon ? <img src={row.icon} alt="" width="18" height="18" /> : <Globe size={18} aria-hidden="true" />}
        <span>{row.label}<small>{row.tool}{row.shared ? tr(" · 共享") : ""}</small></span>
        <button type="button" className="icon" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={tr("上移 {0}", row.label)}><ArrowUp /></button>
        <button type="button" className="icon" disabled={busy || i === rows.length - 1} onClick={() => move(i, 1)} aria-label={tr("下移 {0}", row.label)}><ArrowDown /></button>
      </li>)}
    </ol>}
    {error && <p role="alert">{error}</p>}
    <div className="passwordActions">
      <button className="plainButton" disabled={busy} onClick={close}>{tr("取消")}</button>
      <button className="portalButton" disabled={busy || rows.length < 2} onClick={() => void submit()}>{busy ? tr("正在保存…") : tr("保存顺序")}</button>
    </div>
  </Modal>;
}
