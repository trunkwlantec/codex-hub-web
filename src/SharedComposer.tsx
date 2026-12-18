import { tr } from "./i18n.ts";
import { useEffect, useRef, useState } from "react";
import { useVisibleEffect } from "./foreground";
import { pasteAttachments } from "./clipboard";
import { Folder } from "lucide-react";
import { ComposerBar, ComposerInput, composerTurn, matchingItems, type MessagePreview } from "./WorkbenchChrome";
import { DraftAttachments, storeDraftFiles, useDraftUpload, type DraftFile } from "./DraftAttachments";
import { api, requestId, isConnectionError, type FileRef, type Turn } from "./api";

type Submission = { id: string; prompt: string; attachments: string[]; project?: string; preview?: MessagePreview };
export type SharedOutgoing = { preview: MessagePreview; pending: boolean; busy: boolean };
type Receipt = { state: "pending" | "confirmed" | "rejected"; threadId?: string; message?: string };

export function SharedComposer({ base, account, turns, running = false, canAppend, onOutgoing, onSent, create = false, project, ownerName }: {
  ownerName?: string;
  base: string; account: string; turns?: Turn[]; running?: boolean; canAppend?: boolean;
  onOutgoing?: (value: SharedOutgoing | null) => void; onSent?: (thread: string) => void; create?: boolean; project?: string;
}) {
  const { waiting: blocked, placeholder } = composerTurn(running, !!canAppend);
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
  const [edited, setEdited] = useState(() => sessionStorage.getItem(key + ":edited") === pending?.id);
  const sending = useRef<AbortController | null>(null);
  useEffect(() => () => sending.current?.abort(), []);
  useEffect(() => {
    if (pending?.preview) onOutgoing?.({ preview: pending.preview, pending: true, busy });
  }, [pending, busy, onOutgoing]);
  useEffect(() => { sessionStorage.setItem(key + ":draft", draft); }, [key, draft]);
  useEffect(() => { storeDraftFiles(key + ":files", files); }, [key, files]);

  function remember(submission: Submission | null) {
    if (submission) sessionStorage.setItem(key + ":pending", JSON.stringify(submission));
    else {
      sessionStorage.removeItem(key + ":pending");
      sessionStorage.removeItem(key + ":edited");
    }
    setPending(submission); setMissing(false);
  }
  function finish(receipt: Receipt, sent: Submission) {
    if (receipt.state === "pending") {
      if (!sent.preview) setNotice(tr("等待 Codex 确认提交"));
      return;
    }
    const changed = sessionStorage.getItem(key + ":edited") === sent.id;
    remember(null);
    setNotice("");
    if (receipt.state === "rejected") {
      onOutgoing?.(null);
      if (changed) setDraft(next => sent.prompt + (next ? "\n" + next : ""));
      setError(tr(receipt.message || "Codex 未接收消息"));
      return;
    }
    if (!changed) {
      sessionStorage.removeItem(key + ":draft");
      setDraft("");
    }
    setFiles(list => list.filter(file => !sent.attachments.includes(file.id)));
    setError("");
    if (sent.preview) onOutgoing?.({ preview: sent.preview, pending: false, busy: false });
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
    const { preview, ...body } = submission;
    try {
      const receipt = await api<Receipt>("actions", body, base, AbortSignal.any([life.signal, AbortSignal.timeout(35_000)]));
      if (!life.signal.aborted) finish(receipt, submission);
    } catch (e) {
      if (life.signal.aborted) return;
      if (isConnectionError(e)) setNotice(tr("连接中断，正在核对原提交"));
      else finish({ state: "rejected", message: e instanceof Error ? e.message : tr("发送失败") }, submission);
    } finally { sending.current = null; setBusy(false); }
  }
  async function attach(selection: File[]) {
    if (!selection.length || (pending && !pending.preview)) return;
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
  const visibleFiles = pending?.preview ? files.filter(file => !pending.attachments.includes(file.id)) : files;
  const canSend = !!draft.trim() && !uploading && !busy && !pending && !blocked;
  function send() {
    if (!canSend) return;
    setEdited(false);
    const attachments = files.map(file => file.id);
    const preview = turns && { text: draft, files: attachments, names: files.map(file => file.name),
      previous: matchingItems({ turns }, draft) };
    void dispatch({ id: requestId(), prompt: draft.trim(), attachments, project, preview });
  }
  return <footer>
    <div className="composer sharedComposer">
      <DraftAttachments files={visibleFiles} uploadingImage={uploadingImage} disabled={uploading || (!!pending && !pending.preview)}
        remove={id => setFiles(list => list.filter(file => file.id !== id))} />
      <ComposerInput send={send} aria-label={create ? tr("新会话消息") : tr("协作消息")} value={pending?.preview && !edited ? "" : draft} maxLength={64000}
        aria-describedby={blocked ? "composer-running" : undefined}
        onPaste={e => pasteAttachments(e, attach, setError)}
        disabled={!!pending && !pending.preview} placeholder={create ? tr("输入第一条消息") : placeholder}
        onChange={e => {
          if (pending) {
            setEdited(true);
            sessionStorage.setItem(key + ":edited", pending.id);
          }
          setDraft(e.target.value);
        }} />
      {blocked && <p id="composer-running" className="composerRunning" role="status">{canAppend === false ? tr("更新接入端后可在任务处理中发送消息") : tr("此会话有任务正在处理，草稿会保留。")}</p>}
      <ComposerBar attach={attach} uploading={uploading} disableUpload={!!pending && !pending.preview}
        busy={!!pending} waiting={!!blocked} canSend={canSend} send={send}
        sendLabel={create ? tr("新建会话") : tr("发送消息")}>
        {ownerName && <button type="button" disabled className="projectSelect" title={ownerName}>
          <Folder size={14} /><span>{ownerName}</span>
        </button>}
      </ComposerBar>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {pending && missing && <button type="button" className="subtle" disabled={busy}
        onClick={() => void dispatch(pending)}>{tr("重试原提交")}</button>}
    </div>
  </footer>;
}
