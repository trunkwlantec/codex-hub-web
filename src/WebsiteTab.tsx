import { tr } from "./i18n.ts";
import { useEffect, useState, type FormEvent } from "react";
import { ExternalLink, Globe, Trash2 } from "lucide-react";
import { api } from "./api";
import { Modal } from "./Modal";

export interface Website { id: string; title: string; url: string }

export function WebsiteDialog({ site, close, saved, removed }: {
  site?: Website; close: () => void; saved: (site: Website) => void; removed: (id: string) => void;
}) {
  const [title, setTitle] = useState(site?.title ?? "");
  const [url, setUrl] = useState(site?.url ?? "");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (site && confirm) {
        await api("account/websites/" + site.id + "/remove", {});
        removed(site.id);
      } else {
        saved(await api<Website>("account/websites" + (site ? "/" + site.id : ""), {
          title: title.trim(), url: url.trim(),
        }));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("操作失败，请重试"));
    } finally { setBusy(false); }
  }
  function cancel() {
    if (busy) return;
    if (confirm) { setConfirm(false); setError(""); }
    else close();
  }
  return <Modal title={confirm ? tr("移除网址") : site ? tr("编辑网址") : tr("添加网址")}
    titleIcon={<Globe size={20} />} className="portalModal websiteDialog" close={cancel}>
    <form className="portalForm" onSubmit={submit}>
      {site && confirm ? <p>{tr("确认从标签栏移除「{0}」？", site.title)}</p> : <>
        <label>{tr("标题")}
          <input autoFocus required maxLength={64} autoComplete="off" placeholder={tr("显示在标签页上的名称")}
            value={title} onChange={e => setTitle(e.target.value)} />
        </label>
        <label>{tr("网址")}
          <input required inputMode="url" autoCapitalize="none" spellCheck={false} autoComplete="off"
            maxLength={2048} placeholder="https://example.com" value={url} onChange={e => setUrl(e.target.value)} />
        </label>
        {site && url.trim() === site.url
          ? <a className="websiteExternal" href={site.url} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={15} />{tr("新窗口打开")}
            </a>
          : <p className="websiteHint">{tr("网址将在标签内打开。若网站限制嵌入，可在「设置 → 编辑网址」中选择新窗口打开。")}</p>}
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="passwordActions">
        {site && !confirm && <button type="button" className="plainButton danger" disabled={busy}
          onClick={() => { setConfirm(true); setError(""); }}><Trash2 size={15} />{tr("移除")}</button>}
        <button type="button" className="plainButton" disabled={busy} onClick={cancel}>{tr("取消")}</button>
        <button type="submit" className={confirm ? "portalButton danger" : "portalButton"}
          disabled={busy || (!confirm && (!title.trim() || !url.trim()))}>
          {confirm ? tr("确认移除") : site ? tr("保存修改") : tr("添加网址")}
        </button>
      </div>
    </form>
  </Modal>;
}

export function WebsitePane({ site, active }: { site: Website; active: boolean }) {
  const [opened, setOpened] = useState(active);
  useEffect(() => {
    if (active) setOpened(true);
  }, [active]);
  if (!active && !opened) return null;
  const insecure = location.protocol === "https:" && site.url.startsWith("http:");
  return <div className="websitePane" hidden={!active}>
    {insecure ? <div className="portalEmpty">
      <Globe /><h1>{site.title}</h1><p>{tr("此网址使用 HTTP，请在新窗口打开，或在设置中编辑为 HTTPS 地址。")}</p>
      <a className="websiteExternal" href={site.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} />{tr("新窗口打开")}</a>
    </div> : <iframe title={site.title} src={site.url}
      referrerPolicy="no-referrer" sandbox="allow-forms allow-scripts allow-same-origin" />}
  </div>;
}
