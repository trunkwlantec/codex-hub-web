import { tr, locale } from "./i18n.ts";
import { useState } from "react";
import { Target } from "lucide-react";
import type { Detail, InputRequest } from "./api";
import { Modal } from "./Modal";

type Act = (action: string, extra?: Record<string, unknown>) => Promise<boolean | undefined>;
const statusNames: Record<string, string> = {
  active: "进行中", paused: "已暂停", blocked: "遇到阻碍", complete: "已完成",
  usageLimited: "达到用量限制", budgetLimited: "达到预算",
};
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
  const status = goal && (tr(statusNames[goal.status]) || goal.status);
  async function submit(action: string, data?: Record<string, unknown>) {
    if (await act(action, data)) { setOpen(false); setObjective(""); setBudget(""); }
  }
  return <>
    <button className="goalButton" onClick={() => setOpen(true)} title={goal?.objective || tr("会话目标")}
      aria-label={goal ? tr("会话目标 · ") + (detail.goalError ? tr("同步中断") : status) : tr("设置目标")}>
      <Target size={15}/>{detail.goalError ? tr("同步中断") : goal ? status : tr("设置目标")}
    </button>
    {open && <Modal title={tr("会话目标")} close={() => setOpen(false)}>
      {detail.goalError && <p role="status">{tr(detail.goalError)}{goal && tr("，显示上次同步的内容。")}</p>}
      {goal ? <div className="goalForm">
        <strong>{goal.objective}</strong>
        <dl className="goalStats">
          <div><dt>{tr("状态")}</dt><dd>{status}</dd></div>
          <div><dt>{goal.tokenBudget == null ? tr("已用 Token") : tr("已用 / 预算（Token）")}</dt>
            <dd>{goal.tokensUsed.toLocaleString(locale())}{goal.tokenBudget != null && " / " + goal.tokenBudget.toLocaleString(locale())}</dd></div>
          {goal.timeUsedSeconds != null && <div><dt>{tr("已用时间")}</dt><dd>{duration(goal.timeUsedSeconds)}</dd></div>}
        </dl>
        {readOnly ? <small className="muted">{tr("已从 Codex 桌面端同步，请在桌面端管理目标。")}</small> : !detail.goalError && <>
        {goal.status === "budgetLimited" && <label>{tr("新的 Token 总预算")}<input type="number" step="1"
          min={goal.tokensUsed + 1} value={budget} onChange={e => setBudget(e.target.value)}/></label>}
        <div className="modeActions">
          {goal.status === "active" && <button disabled={disabled} onClick={() => void submit("goalPause")}>{tr("暂停目标")}</button>}
          {["paused", "blocked", "usageLimited", "budgetLimited"].includes(goal.status) &&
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

export function PlanQuestions({ request, act, disabled }: { request: InputRequest; act: Act; disabled: boolean }) {
  const [values, setValues] = useState<Record<string, string>>({});
  return <form className="planQuestions" onSubmit={e => {
    e.preventDefault(); void act("answer", { token: request.token, answers: values });
  }}>
    {request.questions.map(q => <fieldset key={q.id} disabled={disabled}>
      <legend>{q.question}</legend>
      {q.options?.map(o => <label className="questionOption" key={o.label}>
        <input type="radio" name={request.token + q.id} checked={values[q.id] === o.label}
          onChange={() => setValues({ ...values, [q.id]: o.label })}/>
        <span>{o.label}{o.description && <small>{o.description}</small>}</span>
      </label>)}
      {(!q.options?.length || q.isOther) && <input aria-label={q.question + tr(" · 自行填写")} type={q.isSecret ? "password" : "text"}
        placeholder={tr("输入你的回答")} maxLength={8000} value={q.options?.some(o => o.label === values[q.id]) ? "" : values[q.id] || ""}
        onChange={e => setValues({ ...values, [q.id]: e.target.value })}/>}
    </fieldset>)}
    <button className="primary" disabled={disabled || request.questions.some(q => !values[q.id]?.trim())}>{tr("提交回答")}</button>
  </form>;
}
