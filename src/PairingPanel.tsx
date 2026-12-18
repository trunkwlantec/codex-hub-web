import { tr, locale } from "./i18n.ts";
import { useEffect, useState } from "react";
import { Check, Clock3, Copy, Download, Monitor, RefreshCw } from "lucide-react";
import { copyText } from "./clipboard";
import { toolIcons } from "../shared/tools";

export function ClientDownloads() {
  return <div className="pairPackages">
      <a href="/api/client-package/windows" download aria-label={tr("下载 Windows 接入包")}>
        <Monitor className="pairOs" /><strong>Windows</strong><Download className="pairDownload" />
        <small>{tr("双击「Codex Hub Client.exe」")}</small>
      </a>
    </div>;
}

export function PairingPanel({ code, busy, generate }: {
  code: { code: string; expires: number } | null;
  busy: boolean;
  generate: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!code) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, code.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [code]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2400);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copyCode() {
    if (!code || expired) return;
    try { await copyText(code.code); setError(""); setCopied(true); }
    catch (e) { setCopied(false); setError(e instanceof Error ? e.message : tr("请选中文字后手动复制")); }
  }

  return <>
    <p className="pairIntro">{tr("在运行 Codex 的主机上打开接入包，输入下方的一次性接入码。")}</p>
    <div className="pairCodex">
      <img src={toolIcons.codex} alt="" width="24" height="24" />
      <strong>Codex</strong>
      <span>{tr("Windows 桌面版")}</span>
    </div>
    <ClientDownloads />
    <h3>{tr("一次性接入码")}</h3>
    <div className="pairSecret">
      <code className="pairCode">{code?.code || (busy ? tr("正在生成…") : tr("暂未生成"))}</code>
      <button type="button" className="pairCopy" aria-label={tr("复制接入码")} disabled={!code || expired} onClick={copyCode}>
        {copied ? <Check size={15} /> : <Copy size={15} />}
        <span aria-live="polite">{copied ? tr("已复制") : tr("复制")}</span>
      </button>
    </div>
    <div className="pairValidity">
      <span role="status"><Clock3 size={14} />{expired ? tr("接入码已过期") : code ? tr("有效至 {0} · 限用一次", new Date(code.expires).toLocaleTimeString(locale())) : tr("每个接入码有效 10 分钟")}</span>
      <button onClick={generate} disabled={busy}><RefreshCw size={14} />{tr("重新生成")}</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </>;
}
