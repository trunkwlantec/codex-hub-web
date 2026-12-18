import { tr } from "./i18n.ts";
import { useEffect, useState, type FormEvent } from "react";
import { useVisibleEffect } from "./foreground";
import { codexAccept, pasteAttachments } from "./clipboard";
import { Paperclip, Send } from "lucide-react";
import { DraftAttachments, storeDraftFiles, useDraftUpload, type DraftFile } from "./DraftAttachments";
import { api, isConnectionError, type FileRef } from "./api";

type Submission = { id: string; prompt: string; attachments: string[]; project?: string };
type Receipt = { state: "pending" | "confirmed" | "rejected"; threadId?: string; message?: string };

export function SharedComposer({ base, account, blocked, onSent, create = false, project }: {
  base: string; account: string; blocked?: boolean; onSent?: (thread: string) => void; create?: boolean; project?: string;
}) {
  const key = "portal:" + account + ":collaboration:" + base;
  const [draft, setDraft] = useState(() => sessionStorage.getItem(key + ":draft") || "");
  const [files, setFiles] = useState<DraftFile[]>(() => JSON.parse(sessionStorage.getItem(key + ":files") || "[]"));
  const { withPreview, uploadingImage } = useDraftUpload(key);
  const [pending, setPending] = useState<Submission | null>(() => JSON.parse(sessionStorage.getItem(key + ":pending") || "null"));
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => { sessionStorage.setItem(key + ":draft", draft); }, [key, draft]);
  useEffect(() => { storeDraftFiles(key + ":files", files); }, [key, files]);

  function remember(submission: Submission | null) {
    if (submission) sessionStorage.setItem(key + ":pending", JSON.stringify(submission));
    else sessionStorage.removeItem(key + ":pending");
    setPending(submission); setMissing(false);
  }
  function finish(receipt: Receipt) {
    if (receipt.state === "pending") { setNotice(tr("等待 Codex 确认提交")); return; }
    remember(null);
    if (receipt.state === "rejected") {
      setNotice(""); setError(tr(receipt.message || "Codex 未接收消息"));
      return;
    }
    sessionStorage.removeItem(key + ":draft");
    storeDraftFiles(key + ":files", []);
    setDraft(""); setFiles([]); setError(""); setNotice(tr("已发送"));
    if (receipt.threadId) onSent?.(receipt.threadId);
  }
  useVisibleEffect(() => {
    if (!pending || busy) return;
    const life = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const result = await api<Receipt>("actions/" + pending!.id, undefined, base,
          AbortSignal.any([life.signal, AbortSignal.timeout(8000)]));
        if (life.signal.aborted) return;
        setMissing(false);
        finish(result);
        if (result.state !== "pending") return;
      } catch (e) {
        if (life.signal.aborted) return;
        if ((e as { status?: number }).status === 404) setMissing(true);
      }
      timer = setTimeout(check, 2500);
    }
    void check();
    return () => { life.abort(); clearTimeout(timer); };
  }, [base, pending, busy]);

  async function dispatch(submission: Submission) {
    setBusy(true); setError(""); setNotice("");
    remember(submission);
    try {
      finish(await api<Receipt>("actions", submission, base, AbortSignal.timeout(35_000)));
    } catch (e) {
      if (isConnectionError(e)) setNotice(tr("连接中断，正在核对原提交"));
      else { remember(null); setError(e instanceof Error ? e.message : tr("发送失败")); }
    } finally { setBusy(false); }
  }
  async function attach(selection: File[]) {
    if (!selection.length || pending) return;
    if (busy) { setError(tr("正在上传附件，请稍后再试")); return; }
    if (selection.length + files.length > 6) { setError(tr("每条消息最多附带 6 个文件")); return; }
    if (selection.some(file => file.size > 20 * 1024 * 1024)) { setError(tr("单个附件上限 20 MB")); return; }
    setBusy(true); setError("");
    try {
      for (const file of selection) {
        const form = new FormData();
        form.append("file", file);
        const added = await withPreview(file, api<FileRef>("uploads", form, base, AbortSignal.timeout(45_000)));
        setFiles(list => [...list, added]);
      }
    } catch (e) { setError(e instanceof Error ? e.message : tr("上传失败")); }
    finally { setBusy(false); }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!draft.trim() || busy || pending || blocked) return;
    void dispatch({ id: crypto.randomUUID(), prompt: draft.trim(), attachments: files.map(file => file.id), project });
  }
  return <form className="sharedComposer" onSubmit={submit}>
    <DraftAttachments files={files} uploadingImage={uploadingImage} disabled={busy || !!pending}
      remove={id => setFiles(list => list.filter(file => file.id !== id))} />
    <textarea aria-label={create ? tr("新会话消息") : tr("协作消息")} value={draft} maxLength={64000}
      onPaste={e => pasteAttachments(e, attach, setError)}
      disabled={!!pending} placeholder={create ? tr("输入第一条消息") : tr("给 Codex 发送消息…")} onChange={e => setDraft(e.target.value)} />
    <div className="sharedComposerActions">
      <label title={tr("选择附件，也可在输入框粘贴图片或文件")}><Paperclip size={17} />{tr("附件")}
        <input type="file" accept={codexAccept} aria-label={tr("上传附件")} multiple disabled={busy || !!pending} onChange={e => {
          const selected = [...(e.target.files || [])]; e.target.value = ""; void attach(selected);
        }} />
      </label>
      <button type="submit" className="solid" disabled={busy || !!pending || blocked || !draft.trim()}>
        <Send size={16} aria-hidden="true" />{create ? tr("新建会话") : tr("发送")}
      </button>
    </div>
    {blocked && !pending && <p className="muted">{tr("此会话有任务正在处理，草稿会保留。")}</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {pending && missing && <button type="button" className="subtle" disabled={busy}
      onClick={() => void dispatch(pending)}>{tr("重试原提交")}</button>}
  </form>;
}
