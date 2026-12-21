import { tr } from "./i18n.ts";
import { useEffect, useRef, useState } from "react";
import { useVisibleEffect } from "./foreground";
import { pasteAttachments } from "./clipboard";
import { ComposerBar, ComposerInput } from "./WorkbenchChrome";
import { DraftAttachments, storeDraftFiles, useDraftUpload, type DraftFile } from "./DraftAttachments";
import { api, requestId, isConnectionError, type FileRef } from "./api";

type Submission = { id: string; prompt: string; attachments: string[]; project?: string };
type Receipt = { state: "pending" | "confirmed" | "rejected"; threadId?: string; message?: string };

// Only the initial prompt for legacy project grants uses this form.
// All existing conversations, including project grants, open in Workbench.
export function SharedProjectStart({base, account, onSent, project}: {
  base:string; account:string; onSent:(thread:string) => void; project?:string;
}) {
  const key = "portal:" + account + ":collaboration:" + base;
  const [draft, setDraft] = useState(() => sessionStorage.getItem(key + ":draft") || "");
  const [files, setFiles] = useState<DraftFile[]>(() => JSON.parse(sessionStorage.getItem(key + ":files") || "[]"));
  const { withPreview, uploadingImage } = useDraftUpload(key);
  const [pending, setPending] = useState<Submission | null>(() => JSON.parse(sessionStorage.getItem(key + ":pending") || "null"));
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const sending = useRef<AbortController | null>(null);
  useEffect(() => () => sending.current?.abort(), []);
  useEffect(() => { sessionStorage.setItem(key + ":draft", draft); }, [key, draft]);
  useEffect(() => { storeDraftFiles(key + ":files", files); }, [key, files]);

  function remember(submission: Submission | null) {
    if (submission) sessionStorage.setItem(key + ":pending", JSON.stringify(submission));
    else {
      sessionStorage.removeItem(key + ":pending");
    }
    setPending(submission); setMissing(false);
  }
  function finish(receipt: Receipt, sent: Submission) {
    if (receipt.state === "pending") {
      setNotice(tr("等待 Codex 确认提交"));
      return;
    }
    remember(null);
    setNotice("");
    if (receipt.state === "rejected") {
      setError(tr(receipt.message || "Codex 未接收消息"));
      return;
    }
    if (draft.trim() === sent.prompt) {
      sessionStorage.removeItem(key + ":draft");
      setDraft("");
    }
    setFiles(list => list.filter(file => !sent.attachments.includes(file.id)));
    setError("");
    if (receipt.threadId) onSent(receipt.threadId);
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
        finish(result, pending!);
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
    if (sending.current) return;
    const life = new AbortController();
    sending.current = life;
    setBusy(true); setError(""); setNotice("");
    remember(submission);
    try {
      const receipt = await api<Receipt>("actions", submission, base, AbortSignal.any([life.signal, AbortSignal.timeout(35_000)]));
      if (!life.signal.aborted) finish(receipt, submission);
    } catch (e) {
      if (life.signal.aborted) return;
      if (isConnectionError(e)) setNotice(tr("连接中断，正在核对原提交"));
      else finish({ state: "rejected", message: e instanceof Error ? e.message : tr("发送失败") }, submission);
    } finally { sending.current = null; setBusy(false); }
  }
  async function attach(selection: File[]) {
    if (!selection.length || pending) return;
    if (uploading) { setError(tr("正在上传附件，请稍后再试")); return; }
    if (selection.length + files.length > 6) { setError(tr("每条消息最多附带 6 个文件")); return; }
    if (selection.some(file => file.size > 20 * 1024 * 1024)) { setError(tr("单个附件上限 20 MB")); return; }
    setUploading(true); setError("");
    try {
      for (const file of selection) {
        const form = new FormData();
        form.append("file", file);
        const added = await withPreview(file, api<FileRef>("uploads", form, base, AbortSignal.timeout(45_000)));
        setFiles(list => [...list, added]);
      }
    } catch (e) { setError(e instanceof Error ? e.message : tr("上传失败")); }
    finally { setUploading(false); }
  }
  const canSend = !!draft.trim() && !uploading && !busy && !pending;
  function send() {
    if (!canSend) return;
    const attachments = files.map(file => file.id);
    void dispatch({ id: requestId(), prompt: draft.trim(), attachments, project });
  }
  return <footer>
    <div className="composer sharedComposer">
      <DraftAttachments files={files} uploadingImage={uploadingImage} disabled={uploading || !!pending}
        remove={id => setFiles(list => list.filter(file => file.id !== id))} />
      <ComposerInput send={send} aria-label={tr("新会话消息")} value={draft} maxLength={64000}
        onPaste={e => pasteAttachments(e, attach, setError)}
        disabled={!!pending} placeholder={tr("输入第一条消息")}
        onChange={e => setDraft(e.target.value)} />
      <ComposerBar attach={attach} uploading={uploading} disableUpload={!!pending}
        busy={!!pending} waiting={false} canSend={canSend} send={send} sendLabel={tr("新建会话")} />
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {pending && missing && <button type="button" className="subtle" disabled={busy}
        onClick={() => void dispatch(pending)}>{tr("重试原提交")}</button>}
    </div>
  </footer>;
}
