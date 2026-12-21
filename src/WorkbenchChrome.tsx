import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Check, ListChecks, Paperclip, Target, X, ArrowUp, FileText, Folder, FolderOpen, LoaderCircle, Menu, PanelLeft, Plus, Search } from "lucide-react";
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

type ModeOptions = {
  value: string; plan: boolean; goal: boolean; disabled: boolean;
  select: (value: string) => void;
};

function ComposerMenu({ modes, pick, uploading, disableUpload }: {
  modes?: ModeOptions; pick: () => void; uploading: boolean; disableUpload: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = () => Array.from(root.current?.querySelectorAll<HTMLButtonElement>(".composeMenu button:enabled") ?? []);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  const options = [
    { value: "plan", label: tr("计划模式"), close: tr("关闭计划模式"), icon: ListChecks, enabled: modes?.plan },
    { value: "goal", label: tr("目标模式"), close: tr("关闭目标模式"), icon: Target, enabled: modes?.goal },
  ];
  const current = options.find(item => item.value === modes?.value);
  return <>
    <div className="composeAdd" ref={root} onKeyDown={event => {
      if (event.key === "Escape" && open) {
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
      if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
      event.preventDefault();
      const step = event.key === "ArrowUp" ? -1 : 1;
      setOpen(true);
      requestAnimationFrame(() => {
        const buttons = items();
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[index < 0 ? (step > 0 ? 0 : buttons.length - 1) : (index + step + buttons.length) % buttons.length]?.focus();
      });
    }}>
      <button ref={trigger} type="button" className="icon" aria-label={tr("添加附件或选择模式")}
        title={tr("添加附件或选择模式")} aria-expanded={open} onClick={() => setOpen(!open)}>
        {uploading ? <LoaderCircle className="spin" /> : <Plus />}
      </button>
      {open && <div className="composeMenu" role="group" aria-label={tr("消息工具")}>
        <button type="button" disabled={uploading || disableUpload}
          title={tr("添加附件，也可在输入框粘贴图片或文件。最多 6 个，每个 20 MB")}
          onClick={() => { setOpen(false); trigger.current?.focus(); pick(); }}>
          <Paperclip size={17}/>{tr("附件")}
        </button>
        {modes && options.filter(item => item.enabled).map(({value, label, icon: Icon}) =>
          <button key={value} type="button" aria-pressed={modes.value === value} disabled={modes.disabled}
            onClick={() => { setOpen(false); modes.select(modes.value === value ? "default" : value); }}>
            <Icon size={17}/>{label}{modes.value === value && <Check size={15}/>}
          </button>)}
      </div>}
    </div>
    {current && modes && <span className="composeMode">
      <current.icon size={15}/>{current.label}
      <button type="button" aria-label={current.close} title={current.close} disabled={modes.disabled}
        onClick={() => modes.select("default")}><X size={14}/></button>
    </span>}
  </>;
}

export function ComposerBar({ attach, uploading, disableUpload, busy, waiting, canSend, send, children, sendLabel, modes }: {
  modes?: ModeOptions;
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
    <ComposerMenu modes={modes} pick={() => picker.current?.click()} uploading={uploading} disableUpload={disableUpload}/>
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
