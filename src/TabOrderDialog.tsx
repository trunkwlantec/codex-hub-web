import { tr } from "./i18n.ts";
import { useState } from "react";
import { ArrowDown, ArrowUp, Eye, EyeOff, Globe, Inbox } from "lucide-react";
import { Modal } from "./Modal";
import { api } from "./api";

export type PortalTab = { key: string; label: string; icon?: string; tool: string; shared?: boolean };

export function sortTabs<T extends PortalTab>(tabs: T[], order: string[]) {
  const positions = new Map(order.map((key, i) => [key, i]));
  return [...tabs].sort((a, b) => (positions.get(a.key) ?? order.length) - (positions.get(b.key) ?? order.length));
}

export function TabOrderDialog({ tabs, hiddenTabs, close, save }: {
  tabs: PortalTab[]; hiddenTabs: string[]; close: () => void; save: (order: string[], hidden: string[]) => void;
}) {
  const [rows, setRows] = useState(tabs);
  const [hidden, setHidden] = useState(hiddenTabs);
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
      const nextHidden = order.filter(key => hidden.includes(key));
      await api("account/tab-order", { order, hiddenTabs: nextHidden });
      save(order, nextHidden);
    } catch (e) { setError(e instanceof Error ? e.message : tr("保存失败")); }
    finally { setBusy(false); }
  }
  return <Modal title={tr("调整标签顺序")} className="portalModal tabOrderDialog" close={() => { if (!busy) close(); }}>
    {rows.length === 0 ? <p className="muted">{tr("暂无可排序的标签。")}</p> : <ol>
      {rows.map((row, i) => {
        const off = hidden.includes(row.key);
        const toggle = off ? tr("显示 {0}", row.label) : tr("隐藏 {0}", row.label);
        return <li key={row.key} data-hidden={off || undefined}>
          {row.key === "inbox" ? <Inbox size={18} aria-hidden="true" /> :
            row.icon ? <img src={row.icon} alt="" width="18" height="18" /> : <Globe size={18} aria-hidden="true" />}
          <span>{row.label}<small>{row.tool}{row.shared ? tr(" · 共享") : ""}{off && tr(" · 已隐藏")}</small></span>
          <button type="button" className="icon tabVisibility" disabled={busy} aria-label={toggle} title={toggle}
            onClick={() => setHidden(keys => off ? keys.filter(key => key !== row.key) : [...keys, row.key])}>
            {off ? <EyeOff /> : <Eye />}
          </button>
          <button type="button" className="icon" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={tr("上移 {0}", row.label)}><ArrowUp /></button>
          <button type="button" className="icon" disabled={busy || i === rows.length - 1} onClick={() => move(i, 1)} aria-label={tr("下移 {0}", row.label)}><ArrowDown /></button>
        </li>;
      })}
    </ol>}
    {error && <p role="alert">{error}</p>}
    <div className="passwordActions">
      <button className="plainButton" disabled={busy} onClick={close}>{tr("取消")}</button>
      <button className="portalButton" disabled={busy || !rows.length} onClick={() => void submit()}>{busy ? tr("正在保存…") : tr("保存")}</button>
    </div>
  </Modal>;
}
