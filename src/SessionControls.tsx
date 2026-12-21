import { tr, locale } from "./i18n.ts";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowUp, Check, ChevronRight, Clock3, Pause, Play, Target, X } from "lucide-react";
import { QuestionCard } from "./QuestionCard";
import type { Detail, InputRequest } from "./api";
import { codexThreadRunning } from "../shared/codex-attention";
import { Modal } from "./Modal";

type Act = (action: string, extra?: Record<string, unknown>) => Promise<boolean | undefined>;
const statusNames: Record<string, string> = {
  active: "进行中的目标", paused: "已暂停的目标", blocked: "目标已停滞", complete: "已达成目标",
  usageLimited: "目标使用受限", budgetLimited: "已达目标预算",
};
function briefDuration(seconds: number) {
  const parts = [Math.floor(seconds / 60) % 60, Math.floor(seconds % 60)];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
  return parts.map(n => String(n).padStart(2, "0")).join(":");
}
function tokens(value: number, compact = false) {
  return value.toLocaleString(locale(), compact && value >= 10000
    ? { notation: "compact", maximumFractionDigits: 1 } : {});
}
function duration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  return [hours && hours + tr(" 小时"), minutes && minutes + tr(" 分钟"),
    (seconds % 60 || seconds === 0) && seconds % 60 + tr(" 秒")].filter(Boolean).join(" ");
}
export function SessionGoal({ detail, act, disabled, readOnly }: {
  detail: Detail; act: Act; disabled: boolean; readOnly: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [objective, setObjective] = useState("");
  const [budget, setBudget] = useState("");
  const goal = detail.goal;
  if (readOnly && !goal) return null;
  const active = goal?.status === "active";
  // A successful goal write only confirms the objective was saved. Read back
  // the live thread and newest turn, including for pre-existing desktop goals.
  const waiting = active && !codexThreadRunning(detail.thread) && detail.turns[0]?.status !== "inProgress";
  const status = goal && (detail.goalError ? tr("同步中断") : waiting ? tr("等待启动") :
    tr(statusNames[goal.status] ?? goal.status));
  const canControl = !readOnly && !detail.goalError;
  const limited = goal?.status === "budgetLimited";
  const resumable = goal && ["paused", "blocked", "usageLimited", "budgetLimited"].includes(goal.status);
  const controlLabel = waiting ? tr("重新激活目标") : active ? tr("暂停目标") : tr("继续目标");
  const usage = (compact = false) => goal && (tokens(goal.tokensUsed, compact) +
    (goal.tokenBudget != null ? " / " + tokens(goal.tokenBudget, compact) : ""));
  const usageLabel = tr(goal?.tokenBudget == null ? "已用 Token" : "已用 / 预算（Token）");
  const GoalIcon = goal?.status === "complete" ? Check : Target;
  async function submit(action: string, data?: Record<string, unknown>) {
    if (await act(action, data)) { setOpen(false); setObjective(""); setBudget(""); }
  }
  return <>
    {goal ? <div className="goalStrip" data-status={detail.goalError ? "error" : waiting ? "waiting" : goal.status}>
      <button className="goalButton" type="button" onClick={() => setOpen(true)} aria-haspopup="dialog"
        title={goal.objective} aria-label={tr("会话目标 · ") + status + " · " + goal.objective}>
        <span className="goalMark"><GoalIcon size={18} aria-hidden="true" /></span>
        <span className="goalSummary">
          <span className="goalMetrics">
            <strong aria-live="polite">{status}</strong>
            {goal.timeUsedSeconds != null && <span title={duration(goal.timeUsedSeconds)}>
              <Clock3 size={12} aria-hidden="true" />{briefDuration(goal.timeUsedSeconds)}
            </span>}
            <span className="goalUsage" title={usageLabel + " · " + usage()}>{usage(true)} Token</span>
          </span>
          <span className="goalObjective">{goal.objective}</span>
        </span>
        <ChevronRight className="goalMore" size={15} aria-hidden="true" />
      </button>
      {canControl && (active || resumable) && <button className="goalControl" type="button"
        disabled={disabled} title={controlLabel} aria-label={controlLabel}
        onClick={() => limited ? setOpen(true) : void submit(active && !waiting ? "goalPause" : "goalResume")}>
        {active && !waiting ? <Pause size={16} /> : <Play size={16} />}
      </button>}
    </div> : <button className="goalSetup" onClick={() => setOpen(true)} aria-label={tr("设置目标")}>
      <Target size={15}/>{detail.goalError ? tr("同步中断") : tr("设置目标")}
    </button>}
    {open && <Modal title={tr("会话目标")} close={() => setOpen(false)}>
      {detail.goalError && <p role="status">{tr(detail.goalError)}{goal && tr("，显示上次同步的内容。")}</p>}
      {goal ? <div className="goalForm">
        <strong className="goalFullText">{goal.objective}</strong>
        <dl className="goalStats">
          <div><dt>{tr("状态")}</dt><dd>{status}</dd></div>
          <div><dt>{usageLabel}</dt><dd>{usage()}</dd></div>
          {goal.tokenBudget != null && goal.tokenBudget > 0 &&
            <div><dt className="goalMeter"><progress aria-label={usageLabel} max={goal.tokenBudget}
              value={Math.min(goal.tokensUsed, goal.tokenBudget)} /></dt>
              <dd>{Math.floor(100 * goal.tokensUsed / goal.tokenBudget)}%</dd></div>}
          {goal.timeUsedSeconds != null && <div><dt>{tr("已用时间")}</dt><dd>{duration(goal.timeUsedSeconds)}</dd></div>}
        </dl>
        {waiting && !detail.goalError && <small className="muted">{tr("目标已保存，尚未检测到正在执行的任务。")}</small>}
        {readOnly ? <small className="muted">{tr("已从 Codex 桌面端同步，请在桌面端管理目标。")}</small> : !detail.goalError && <>
        {goal.status === "budgetLimited" && <label>{tr("新的 Token 总预算")}<input type="number" step="1"
          min={goal.tokensUsed + 1} value={budget} onChange={e => setBudget(e.target.value)}/></label>}
        <div className="modeActions">
          {waiting && <button disabled={disabled} onClick={() => void submit("goalResume")}>{controlLabel}</button>}
          {active && <button disabled={disabled} onClick={() => void submit("goalPause")}>{tr("暂停目标")}</button>}
          {resumable &&
            <button disabled={disabled || (goal.status === "budgetLimited" &&
              (!Number.isSafeInteger(Number(budget)) || Number(budget) <= goal.tokensUsed))}
              onClick={() => void submit("goalResume", goal.status === "budgetLimited" ? {tokenBudget:Number(budget)} : {})}>{tr("继续目标")}</button>}
          <button disabled={disabled} onClick={() => { if (window.confirm(tr("清除这个会话的目标？"))) void submit("goalClear"); }}>{tr("清除目标")}</button>
        </div>
        </>}
      </div> : !readOnly && !detail.goalError && <form className="goalForm" onSubmit={e => {
        e.preventDefault(); void submit("goalStart", { objective: objective.trim(), ...(budget ? { tokenBudget: Number(budget) } : {}) });
      }}>
        <label>{tr("目标")}<textarea autoFocus required maxLength={4000} rows={3} value={objective} onChange={e => setObjective(e.target.value)} /></label>
        <label>{tr("Token 预算（可选）")}<input type="number" min="1" max={Number.MAX_SAFE_INTEGER} step="1" value={budget} onChange={e => setBudget(e.target.value)} /></label>
        <button className="primary" disabled={disabled || !objective.trim()}>{tr("开始目标")}</button>
      </form>}
    </Modal>}
  </>;
}

export function PlanDecision({ feedbackKey, disabled, implement, revise, dismiss }: {
  feedbackKey: string; disabled: boolean; implement: () => void; revise: (text: string) => void; dismiss: () => void;
}) {
  const [feedback, setFeedback] = useState(() => sessionStorage.getItem(feedbackKey) || "");
  const [adjust, setAdjust] = useState(!!feedback);
  const editor = useRef<HTMLTextAreaElement>(null);
  const blocked = disabled || (adjust && !feedback.trim());
  function chooseAdjustment(value: boolean) {
    // Focus during the tap so mobile browsers can open the keyboard.
    flushSync(() => setAdjust(value));
    if (value) editor.current?.focus();
  }
  return <form className="composer planDecision" onSubmit={event => {
    event.preventDefault();
    if (blocked) return;
    if (adjust) revise(feedback.trim());
    else implement();
  }}>
    <div className="planHeading">
      <strong id="planDecisionTitle">{tr("实施此计划？")}</strong>
      <button type="button" className="icon" aria-label={tr("关闭")} onClick={dismiss}><X /></button>
    </div>
    <div role="radiogroup" aria-labelledby="planDecisionTitle">
      {[tr("是，实施此计划"), tr("不，告诉 Codex 该如何调整")].map((label, i) =>
        <label key={i}>
          <input type="radio" name="plan-decision" checked={adjust === (i === 1)}
            onChange={() => chooseAdjustment(i === 1)} disabled={disabled} />
          {label}
        </label>)}
    </div>
    <textarea ref={editor} className="planFeedback" hidden={!adjust} rows={2} maxLength={64000}
      aria-label={tr("调整意见")} placeholder={tr("告诉 Codex 该如何调整计划…")}
      value={feedback} readOnly={disabled}
      onChange={event => {
        const text = event.target.value;
        setFeedback(text);
        if (text) sessionStorage.setItem(feedbackKey, text);
        else sessionStorage.removeItem(feedbackKey);
      }}
      onKeyDown={event => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && matchMedia("(pointer:fine)").matches) {
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }
      }} />
    <button className="planSubmit" type="submit" disabled={blocked}>
      {adjust ? tr("发送调整意见") : tr("实施计划")}<ArrowUp size={15} aria-hidden="true" />
    </button>
  </form>;
}

export function PlanQuestions({ request, act, disabled }: { request: InputRequest; act: Act; disabled: boolean }) {
  // Keep native answers, including secret fields, in memory for this request only.
  const [values, setValues] = useState<Record<string, string>>({});
  const answers = request.questions.map(q => values[q.id]?.trim() || "");
  return <QuestionCard className="planQuestions" titles={request.questions.map(q => q.question)} answers={answers}
    disabled={disabled} locked={disabled} submitLabel={tr("提交回答")}
    onSubmit={() => void act("answer", { token: request.token, answers: values })}>
    {index => {
      const q = request.questions[index];
      return <>
        {q.options?.map(o => <label className="questionOption" key={o.label}>
          <input type="radio" name={request.token + q.id} checked={values[q.id] === o.label}
            onChange={() => setValues({ ...values, [q.id]: o.label })}/>
          <span>{o.label}{o.description && <small>{o.description}</small>}</span>
        </label>)}
        {(!q.options?.length || q.isOther) && <input aria-label={q.question + tr(" · 自行填写")} type={q.isSecret ? "password" : "text"}
          placeholder={tr("输入你的回答")} maxLength={8000} value={q.options?.some(o => o.label === values[q.id]) ? "" : values[q.id] || ""}
          onChange={e => setValues({ ...values, [q.id]: e.target.value })}/>}
      </>;
    }}
  </QuestionCard>;
}
