import { useEffect, useState } from "react";
import { Check, Clock3, Copy, Download, Monitor, RefreshCw } from "lucide-react";
import { copyText } from "./clipboard";
import { toolIcons } from "../shared/tools";

export function ClientDownloads() {
  return <div className="pairPackages">
      <a href="/api/client-package/windows" download aria-label="下载 Windows 接入包">
        <Monitor className="pairOs" /><strong>Windows</strong><Download className="pairDownload" />
        <small>双击「AI Hub Client.exe」</small>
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
    catch (e) { setCopied(false); setError(e instanceof Error ? e.message : "请选中文字后手动复制"); }
  }

  return <>
    <p className="pairIntro">在运行 Codex 的主机上打开接入包，输入下方的一次性接入码。</p>
    <div className="pairCodex">
      <img src={toolIcons.codex} alt="" width="24" height="24" />
      <strong>Codex</strong>
      <span>Windows 桌面版</span>
    </div>
    <ClientDownloads />
    <h3>一次性接入码</h3>
    <div className="pairSecret">
      <code className="pairCode">{code?.code || (busy ? "正在生成…" : "暂未生成")}</code>
      <button type="button" className="pairCopy" aria-label="复制接入码" disabled={!code || expired} onClick={copyCode}>
        {copied ? <Check size={15} /> : <Copy size={15} />}
        <span aria-live="polite">{copied ? "已复制" : "复制"}</span>
      </button>
    </div>
    <div className="pairValidity">
      <span role="status"><Clock3 size={14} />{expired ? "接入码已过期" : code ? `有效至 ${new Date(code.expires).toLocaleTimeString()} · 限用一次` : "每个接入码有效 10 分钟"}</span>
      <button onClick={generate} disabled={busy}><RefreshCw size={14} />重新生成</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </>;
}
