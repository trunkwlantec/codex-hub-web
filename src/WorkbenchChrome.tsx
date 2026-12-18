import { useRef, type ComponentProps, type ReactNode } from "react";
import { ArrowUp, FileText, Folder, FolderOpen, LoaderCircle, Menu, PanelLeft, Plus, Search } from "lucide-react";
import { CodexAttentionBadge } from "./CodexAttention";
import type { CodexAttention } from "../shared/codex-attention";
import type { Turn } from "./api";
import { tr } from "./i18n";
import { codexAccept } from "./clipboard";

export function SidebarBrand({ search, collapse }: { search: () => void; collapse: () => void }) {
  return <div className="brand">
    <img src="/mark.svg?v=3" alt="" />
    <b>Codex <em>Hub</em></b>
    <button className="icon sidebarSearch" title={tr("搜索会话")} aria-label={tr("搜索会话")} onClick={search}>
      <Search size={16} />
    </button>
    <button className="icon" title={tr("收起侧栏")} aria-label={tr("收起侧栏")} onClick={collapse}>
      <PanelLeft size={17} />
    </button>
  </div>;
}

export function FolderHead({ expanded, toggle, label, children }: {
  expanded: boolean; toggle: () => void; label: string; children?: ReactNode;
}) {
  return <div className="folderHead">
    <button onClick={toggle} aria-expanded={expanded}>
      {expanded ? <FolderOpen size={16} /> : <Folder size={16} />}
      <span title={label}>{label}</span>
    </button>
    {children}
  </div>;
}

export function ChatNav({ selected, open, title, children }: {
  selected: boolean; open: () => void; title: string; children?: ReactNode;
}) {
  return <button className={"chatNav " + (selected ? "selected" : "")} onClick={open}
    aria-current={selected ? "page" : undefined} title={title}>
    <span>{title || tr("未命名会话")}</span>
    {children}
  </button>;
}

export function WorkspaceNav({ slim, expand, menu, home }: {
  slim: boolean; expand: () => void; menu: () => void; home: () => void;
}) {
  return <>
    <button className="icon mobileNav" aria-label={tr("打开导航")} onClick={menu}><Menu /></button>
    {slim && <button className="icon expand" aria-label={tr("展开导航")} onClick={expand}><PanelLeft /></button>}
    <button className="icon workspaceLink" title={tr("返回工作台")} aria-label={tr("返回工作台")} onClick={home}>
      <FolderOpen size={17} />
    </button>
  </>;
}

export function ComposerInput({ send, ...props }: ComponentProps<"textarea"> & { send: () => void }) {
  return <textarea rows={2} {...props} onKeyDown={event => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && matchMedia("(pointer:fine)").matches) {
      event.preventDefault();
      send();
    }
  }} />;
}

export function ComposerBar({ attach, uploading, disableUpload, busy, waiting, canSend, send, children, sendLabel }: {
  attach: (files: File[]) => void; uploading: boolean; disableUpload: boolean;
  busy: boolean; waiting: boolean; canSend: boolean; send: () => void; children?: ReactNode; sendLabel?: string;
}) {
  const picker = useRef<HTMLInputElement>(null);
  return <div className="composeBar">
    <input hidden ref={picker} type="file" multiple accept={codexAccept} onChange={event => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = "";
      attach(files);
    }} />
    <button type="button" className="icon" aria-label={tr("添加附件")}
      title={tr("添加附件，也可在输入框粘贴图片或文件。最多 6 个，每个 20 MB")}
      disabled={uploading || disableUpload} onClick={() => picker.current?.click()}>
      {uploading ? <LoaderCircle className="spin" /> : <Plus />}
    </button>
    <span className="vline" />
    {children}
    <button type="button" className="submit" aria-label={sendLabel || tr("发送消息")}
      aria-describedby={waiting ? "composer-running" : undefined} data-waiting={waiting || undefined}
      disabled={!canSend} onClick={send}>
      {busy || waiting ? <LoaderCircle className="spin" aria-hidden="true" /> : <ArrowUp />}
    </button>
  </div>;
}

export function composerTurn(running: boolean, canAppend: boolean) {
  const waiting = running && !canAppend;
  return { waiting, placeholder: waiting ? tr("可以先写草稿…") :
    running ? tr("给当前会话追加消息…") : tr("给 Codex 发送消息…") };
}

// A prompt may be sent more than once, including within a single active turn.
// Only a new user item can replace the local copy.
export function matchingItems(detail: { turns: Turn[] } | null, text: string) {
  const normalize = (s: string) => s.trim().replace(/\r\n?/g, "\n");
  const target = normalize(text);
  return detail?.turns.flatMap(turn => turn.items
    .filter(i => i.role === "user" && normalize(i.displayText ?? i.text) === target)
    .map(i => turn.id + ":" + i.id)) ?? [];
}

export type MessagePreview = { text: string; files: string[]; names: string[]; previous: string[] };

export function OutgoingMessage({ preview, pending, busy }: {
  preview: MessagePreview; pending: boolean; busy: boolean;
}) {
  return <div className="message user outgoingMessage">
    {preview.names.length > 0 && <div className="messageAttachments">{preview.names.map((name,i) =>
      <span key={preview.files[i]}><FileText size={14}/> {name}</span>)}</div>}
    <div className="bubble">{preview.text}</div>
    <small role="status">{pending ? busy ? tr("发送中…") : tr("等待桌面确认") : tr("已发送 · 正在同步")}</small>
  </div>;
}

export function ThreadActivity({ attention, running }: { attention?: CodexAttention | null; running: boolean }) {
  if (attention) return <CodexAttentionBadge kind={attention} />;
  return running ? <span role="img" aria-label={tr("正在处理")} title={tr("正在处理")} className="processingBadge">
    <LoaderCircle size={15} className="spin" aria-hidden="true" />
  </span> : null;
}
