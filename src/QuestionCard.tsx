import { CheckCircle2, ChevronDown, ChevronRight, CircleHelp, Send } from "lucide-react";
import { useState, type ReactNode } from "react";
import { tr } from "./i18n.ts";

type Props = {
  titles: string[];
  answers: string[];
  disabled: boolean;
  locked: boolean;
  submitLabel: string;
  onSubmit: () => void;
  children: (index: number) => ReactNode;
  className?: string;
  collapsedByDefault?: boolean;
  sent?: boolean;
  status?: ReactNode;
};

export function QuestionCard({ titles, answers, disabled, locked, submitLabel, onSubmit, children,
  className = "", collapsedByDefault = false, sent = false, status }: Props) {
  const [page, setPage] = useState(() => Math.max(0, answers.findIndex(answer => !answer)));
  const total = titles.length;
  const index = Math.min(page, total - 1);
  const count = answers.filter(Boolean).length;
  if (!total) return null;
  return <details className={"requestCard desktopQuestions " + className} open={!collapsedByDefault && !sent} data-sent={sent}>
    <summary className="requestHeader">
      <span className="requestMark" aria-hidden="true">{sent ? <CheckCircle2 size={19} /> : <CircleHelp size={19} />}</span>
      <strong>{sent ? tr("回答已发送到会话") : collapsedByDefault ? tr("本轮已结束 · 查看问题") : tr("请回答以下问题")}</strong>
      {!sent && <span className="answerCount" aria-live="polite">{tr("已答")} {count}/{total}</span>}
      <ChevronDown className="requestChevron" size={17} aria-hidden="true" />
    </summary>
    {sent ? <div className="desktopQuestionList">
      {titles.map((title, i) => <section key={i}><strong>{i + 1}. {title}</strong></section>)}
      <span>{tr("已通过普通消息回答，桌面提问卡片可能仍会显示。")}</span>
    </div> : <>
      <div className="desktopQuestionList" key={index}>
        <fieldset disabled={locked}>
          <legend aria-live="polite">{total > 1 && <span>{index + 1} / {total}</span>}{titles[index]}</legend>
          {children(index)}
        </fieldset>
      </div>
      <div className="requestActions desktopQuestionActions">
        {status}
        {index > 0 && <button type="button" disabled={locked} onClick={() => setPage(index - 1)}>{tr("上一题")}</button>}
        {index < total - 1 ?
          <button type="button" className="primary" disabled={locked || !answers[index]} onClick={() => setPage(index + 1)}>
            {tr("下一题")}<ChevronRight size={16} aria-hidden="true" />
          </button> :
          <button type="button" className="primary" disabled={disabled || locked || count !== total} onClick={onSubmit}>
            <Send size={14} aria-hidden="true" />{submitLabel}
          </button>}
      </div>
    </>}
  </details>;
}
