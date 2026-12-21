import { tr } from "./i18n.ts";
import { CircleHelp, Copy, ShieldAlert, Smartphone } from "lucide-react";
import { QuestionCard } from "./QuestionCard";
import { useEffect, useRef, useState } from "react";
import type { CodexAttention } from "../shared/codex-attention";
import { requestId, type DesktopQuestion, type Detail } from "./api";
import { useWorkspace, workspaceIsActive } from "./workspace";
import { Modal } from "./Modal";
import { copyText } from "./clipboard";
import { useVisibleEffect } from "./foreground";

type AnswerReceipt = { state: "pending" | "confirmed" | "rejected"; message: string };
type Draft = { choice?: number; text: string };

export function questionKey(questions: DesktopQuestion[]) {
  return JSON.stringify(questions.map(q => [q.title, q.options]));
}

export function DesktopQuestions({ questions, thread, turn, finished, disabled, refresh }: {
  questions: DesktopQuestion[]; thread: string; turn: string; finished: boolean;
  disabled: boolean; refresh: () => void;
}) {
  const { api, prefix, device, grantId, singleThread } = useWorkspace();
  const key = prefix + "answers:" + thread + ":" + turn + ":" + questionKey(questions);
  const [drafts, setDrafts] = useState<Draft[]>(() => JSON.parse(sessionStorage.getItem(key) || "[]"));
  const [pending, setPending] = useState(() => sessionStorage.getItem(key + ":pending"));
  const [sent, setSent] = useState(() => !!sessionStorage.getItem(key + ":sent"));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const answers = questions.map((q, i) => {
    const draft = drafts[i];
    return draft?.choice == null ? draft?.text.trim() || "" : q.options[draft.choice];
  });
  const total = questions.length;
  const count = answers.filter(Boolean).length;
  const editable = !sent;
  // A short turn may finish while the user is choosing an answer. Only
  // collapse older questions when first opening an already finished turn.
  const [collapsedByDefault] = useState(() => finished && !grantId);
  const locked = busy || !!pending;
  const active = () => mounted.current && (singleThread
    ? new URLSearchParams(location.search).get("shared") === thread
    : workspaceIsActive(device, "codex", grantId) && new URLSearchParams(location.search).get("thread") === thread);

  function update(index: number, value: Draft) {
    const next = [...drafts];
    next[index] = value;
    setDrafts(next);
    sessionStorage.setItem(key, JSON.stringify(next));
    setError("");
  }

  function accept(result: AnswerReceipt, id: string) {
    if (sessionStorage.getItem(key + ":pending") !== id || result.state === "pending") return;
    sessionStorage.removeItem(key + ":pending");
    setPending(null);
    if (result.state === "confirmed") {
      sessionStorage.setItem(key + ":sent", "1");
      sessionStorage.removeItem(key);
      setSent(true);
      setError("");
      if (active()) refresh();
    } else {
      setError(tr(result.message || "未能发送，请重试"));
    }
  }

  // Reconcile uncertain delivery with the original request ID. Never auto-resend.
  useVisibleEffect(() => {
    if (!pending || busy) return;
    const life = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let missing = 0;
    async function poll(id: string) {
      try {
        const result = await api<AnswerReceipt>("actions/" + id, undefined, undefined,
          AbortSignal.any([life.signal, AbortSignal.timeout(8000)]));
        if (life.signal.aborted) return;
        accept(result, id);
        if (result.state !== "pending") return;
        missing = 0;
      } catch (e) {
        if (life.signal.aborted) return;
        if ((e as {status?: number}).status === 404 && ++missing >= 3) {
          accept({state: "rejected", message: tr("未找到发送记录，请核对会话后重试")}, id);
          return;
        }
      }
      timer = setTimeout(() => void poll(id), 2500);
    }
    void poll(pending);
    return () => { life.abort(); clearTimeout(timer); };
  }, [pending, busy, api]);

  async function submit() {
    if (sending.current || locked || disabled || !editable || count !== total || !active()) return;
    sending.current = true;
    setBusy(true);
    setError("");
    const id = requestId();
    try {
      const current = await api<Detail>("threads/" + thread + "?view=recent", undefined, undefined, AbortSignal.timeout(10000));
      if (!active()) return;
      if (current.thread.id !== thread || current.turns[0]?.id !== turn ||
          current.turns[0]?.status !== (finished ? "completed" : "inProgress") ||
          questionKey(current.desktopQuestions || []) !== questionKey(questions)) {
        setError(tr("问题已更新，请核对后再回答"));
        refresh();
        return;
      }
      const prompt = questions.map((q, i) => (i + 1) + ". " + q.title + "\n回答：" + answers[i]).join("\n\n");
      sessionStorage.setItem(key + ":pending", id);
      setPending(id);
      const result = await api<AnswerReceipt>("actions", { id, threadId: thread, action: "send", prompt });
      accept(result, id);
    } catch (e) {
      const status = (e as {status?: number}).status;
      const message = e instanceof Error ? e.message : tr("发送失败，请重试");
      if (sessionStorage.getItem(key + ":pending") !== id) setError(message);
      else if (status && status >= 400 && status < 500 && status !== 408)
        accept({state: "rejected", message}, id);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return <QuestionCard titles={questions.map(q => q.title)} answers={answers}
    disabled={disabled} locked={locked} collapsedByDefault={collapsedByDefault} sent={sent}
    submitLabel={tr("发送回答")} onSubmit={() => void submit()}
    status={<span role="status" className={error ? "answerError" : ""}>
      {busy ? tr("正在发送…") : pending ? tr("正在核对发送结果…") : error ||
        (finished ? tr("发送回答将在当前会话开启新一轮对话") : tr("问答将合并为一条消息发到当前会话"))}
    </span>}>
    {index => {
      const question = questions[index];
      const draft = drafts[index] || { text: "" };
      return <>
        {question.options.map((option, j) =>
          <label className="questionOption" key={j}>
            <input type="radio" name={"answer-" + index} checked={draft.choice === j}
              onChange={() => update(index, {...draft, choice: j})} />{option}
          </label>)}
        <textarea rows={2} maxLength={8000} aria-label={question.title + tr(" · 自行填写")}
          placeholder={question.options.length ? tr("或输入自己的回答…") : tr("输入回答…")}
          value={draft.text} onFocus={() => { if (draft.choice != null) update(index, {text: draft.text}); }}
          onChange={e => update(index, {text: e.target.value})} />
      </>;
    }}
  </QuestionCard>;
}

export function CodexAttentionBadge({ kind }: { kind: CodexAttention }) {
  const label = kind === "approval" ? tr("等待审批") : tr("等待输入");
  const Icon = kind === "approval" ? ShieldAlert : CircleHelp;
  return <span className="codexAttentionBadge" data-kind={kind} role="img" aria-label={label} title={label}><Icon size={16} aria-hidden="true" /></span>;
}

function RemoteApprovalHelp({ title }: { title?: string }) {
  const { label } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  async function copyTitle() {
    if (!title) return;
    try {
      await copyText(title);
      setFeedback(tr("已复制"));
    } catch {
      setFeedback(tr("请选中文字后手动复制"));
    }
  }
  return <>
    <button type="button" className="remoteApprovalHelp" onClick={() => { setFeedback(""); setOpen(true); }}>
      <Smartphone size={16} aria-hidden="true" />{tr("如何在手机审批")}
    </button>
    {open && <Modal className="remoteApprovalDialog" title={tr("在手机上处理审批")} close={() => setOpen(false)}>
      <p>{tr("打开手机 ChatGPT 的 Codex 或 Remote，选择对应主机和会话，核对操作后决定是否允许。")}</p>
      <div className="remoteApprovalTarget">
        <small>{tr("当前工作台")}</small>
        <bdi>{label}</bdi>
        {title && <>
          <small>{tr("会话标题")}</small>
          <bdi>{title}</bdi>
          <button type="button" onClick={() => void copyTitle()}>
            <Copy size={14} aria-hidden="true" />{feedback || tr("复制会话标题")}
          </button>
        </>}
      </div>
      <p>{tr("下次想直接在网页审批？在 Windows 接入端开启「网页审批」，再到 Codex 设置 → Hooks 审查并信任。已弹出的请求仍需在原端处理。")}</p>
      <details>
        <summary>{tr("首次使用或找不到主机？")}</summary>
        <p>{tr("在主机的 ChatGPT 桌面端打开「设置 → 连接 → 控制此电脑」，选择设置或添加。用手机扫码，并确认两端使用同一 ChatGPT 账号和工作区。")}</p>
        <a href="https://learn.chatgpt.com/docs/remote-connections" target="_blank" rel="noreferrer">{tr("查看官方配对指南")}</a>
      </details>
      <p className="subtle">{tr("保持主机唤醒并联网。返回后会自动同步，若手机上没有该请求，请在原桌面处理。")}</p>
    </Modal>}
  </>;
}

export function CodexAttentionNotice({ kind, shared = false, managedApproval = false, threadTitle }: {
  kind: CodexAttention; shared?: boolean; managedApproval?: boolean; threadTitle?: string;
}) {
  const approval = kind === "approval";
  const Icon = approval ? ShieldAlert : CircleHelp;
  const remote = approval && !shared && !managedApproval;
  return <div className="codexAttentionNotice" data-kind={kind}>
    <Icon size={18} aria-hidden="true" />
    <div role="status">
      <strong>{approval ? tr("Codex 正在等待审批") : tr("Codex 正在等待回答")}</strong>
      <span>{approval && managedApproval ? tr("正在同步待审批的操作。") : shared ?
        tr("请让会话所有者处理原会话中的提示。") : approval ? tr("请在已配对的手机 ChatGPT 或原桌面审批。") : tr("请在运行该会话的 Codex 桌面端回答。")}</span>
    </div>
    {remote && <RemoteApprovalHelp title={threadTitle} />}
  </div>;
}
