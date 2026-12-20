import { tr } from "./i18n.ts";
import { CheckCircle2, CircleHelp, Copy, Send, ShieldAlert, Smartphone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CodexAttention } from "../shared/codex-attention";
import { requestId, type DesktopQuestion, type Detail, type SharedInput } from "./api";
import { useWorkspace, workspaceIsActive } from "./workspace";
import { Modal } from "./Modal";
import { copyText } from "./clipboard";
import { useVisibleEffect } from "./foreground";

type AnswerReceipt = { state: "pending" | "confirmed" | "rejected"; message: string };
type Draft = { choice?: number; text: string };

export function questionKey(questions: DesktopQuestion[]) {
  return JSON.stringify(questions.map(q => [q.title, q.options]));
}

export function DesktopQuestions({ questions, thread, turn, finished, disabled, refresh, share }: {
  share?: {account: string; base: string};
  questions: DesktopQuestion[]; thread: string; turn: string; finished: boolean;
  disabled: boolean; refresh: () => void;
}) {
  const { api, prefix, device, grantId } = useWorkspace();
  const base = share?.base;
  const key = (share ? "portal:" + share.account + ":" + base : prefix) + "answers:" + thread + ":" + turn + ":" + questionKey(questions);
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
  const [index, setIndex] = useState(() => Math.max(0, answers.findIndex(a => !a)));
  const question = questions[index];
  const draft = drafts[index] || { text: "" };
  const editable = !sent;
  const collapsedByDefault = finished && !share && !grantId;
  const locked = busy || !!pending;
  const active = () => mounted.current && (share
    ? new URLSearchParams(location.search).get("shared") === thread
    : workspaceIsActive(device, "codex", grantId) && new URLSearchParams(location.search).get("thread") === thread);

  function update(value: Draft) {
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
        const result = await api<AnswerReceipt>("actions/" + id, undefined, base,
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
  }, [pending, busy, api, base]);

  async function submit() {
    if (sending.current || locked || disabled || !editable || count !== total || !active()) return;
    sending.current = true;
    setBusy(true);
    setError("");
    const id = requestId();
    try {
      const current: SharedInput = share
        ? await api<SharedInput>("access?checkInput=1", undefined, base, AbortSignal.timeout(10000))
        : await api<Detail>("threads/" + thread + "?view=recent", undefined, undefined, AbortSignal.timeout(10000))
          .then(page => ({ questionTurn: page.thread.id === thread ? page.turns[0]?.id : undefined,
            questionStatus: page.turns[0]?.status, desktopQuestions: page.desktopQuestions }));
      if (!active()) return;
      if (current.questionTurn !== turn || current.questionStatus !== (finished ? "completed" : "inProgress") ||
          questionKey(current.desktopQuestions || []) !== questionKey(questions)) {
        setError(tr("问题已更新，请核对后再回答"));
        refresh();
        return;
      }
      const prompt = questions.map((q, i) => (i + 1) + ". " + q.title + "\n回答：" + answers[i]).join("\n\n");
      sessionStorage.setItem(key + ":pending", id);
      setPending(id);
      const result = await api<AnswerReceipt>("actions", share ? {id, prompt} : { id, threadId: thread, action: "send", prompt }, base);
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

  return <details className="desktopQuestions" open={!collapsedByDefault && !sent} data-sent={sent}>
    <summary>
      {sent ? <CheckCircle2 size={17} /> : <CircleHelp size={17} />}
      <strong aria-live="polite">{sent ? tr("回答已发送到会话") : collapsedByDefault ? tr("本轮已结束 · 查看问题") :
        tr("请回答以下问题")}</strong>
      {editable && <span>{tr("已答")} {count}/{total}</span>}
    </summary>
    {editable ? <>
      <div className="desktopQuestionList" key={index}>
        <fieldset disabled={locked}>
          <legend>{total > 1 && <span>{index + 1} / {total}</span>}{question.title}</legend>
          {question.options.map((option, j) =>
            <label key={j}>
              <input type="radio" name={"answer-" + index} checked={draft.choice === j}
                onChange={() => update({...draft, choice: j})} />{option}
            </label>)}
          <textarea rows={2} maxLength={8000} aria-label={question.title + tr(" · 自行填写")}
            placeholder={question.options.length ? tr("或输入自己的回答…") : tr("输入回答…")}
            value={draft.text} onFocus={() => { if (draft.choice != null) update({text: draft.text}); }}
            onChange={e => update({text: e.target.value})} />
        </fieldset>
      </div>
      <div className="desktopQuestionActions">
        <span role="status" className={error ? "answerError" : ""}>
          {busy ? tr("正在发送…") : pending ? tr("正在核对发送结果…") : error ||
            (finished ? tr("发送回答将在当前会话开启新一轮对话") : tr("问答将合并为一条消息发到当前会话"))}
        </span>
        {index > 0 && <button onClick={() => setIndex(index - 1)}>{tr("上一题")}</button>}
        {index < total - 1 ?
          <button className="primary" disabled={!answers[index]} onClick={() => setIndex(index + 1)}>{tr("下一题")}</button> :
          <button className="primary" disabled={disabled || locked || count !== total} onClick={() => void submit()}>
            <Send size={14} />{tr("发送回答")}
          </button>}
      </div>
    </> : <div className="desktopQuestionList">
      {questions.map((q, i) => <section key={i}><strong>{i + 1}. {q.title}</strong>
        {!sent && q.options.length > 0 && <ul>{q.options.map((option, j) => <li key={j}>{option}</li>)}</ul>}
      </section>)}
      {sent && <span>{tr("已通过普通消息回答，桌面提问卡片可能仍会显示。")}</span>}
    </div>}
  </details>;
}

export function CodexAttentionBadge({ kind }: { kind: CodexAttention }) {
  const label = kind === "approval" ? tr("等待审批") : tr("等待输入");
  const Icon = kind === "approval" ? ShieldAlert : CircleHelp;
  return <span className="codexAttentionBadge" role="img" aria-label={label} title={label}><Icon size={16} aria-hidden="true" /></span>;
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

export function CodexAttentionNotice({ kind, canAnswer = false, shared = false, managedApproval = false, threadTitle }: {
  kind: CodexAttention; canAnswer?: boolean; shared?: boolean; managedApproval?: boolean; threadTitle?: string;
}) {
  const approval = kind === "approval";
  const Icon = approval ? ShieldAlert : CircleHelp;
  const remote = approval && !shared && !managedApproval;
  return <div className="codexAttentionNotice">
    <Icon size={18} aria-hidden="true" />
    <div role="status">
      <strong>{approval ? tr("Codex 正在等待审批") : tr("Codex 正在等待回答")}</strong>
      <span>{approval && managedApproval ? tr("正在同步待审批的操作。") : canAnswer && !approval ? tr("请在下方填写并提交回答。") : shared ?
        tr("请让会话所有者处理原会话中的提示。") : approval ? tr("请在已配对的手机 ChatGPT 或原桌面审批。") : tr("请在运行该会话的 Codex 桌面端回答。")}</span>
    </div>
    {remote && <RemoteApprovalHelp title={threadTitle} />}
  </div>;
}
