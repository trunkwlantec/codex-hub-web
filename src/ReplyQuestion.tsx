import { useState } from "react";
import { Check, MessageCircleQuestion, Pencil, X } from "lucide-react";
import { tr } from "./i18n.ts";
import type { InlineQuestion } from "./inline-question";

export function ReplyQuestion({ questions, locked, online, dismiss, send }: {
  questions: InlineQuestion[];
  locked: boolean;
  online: boolean;
  dismiss(): void;
  send(prompt: string): void;
}) {
  const [answers, setAnswers] = useState(() => questions.map(() => ({ choice: -1, text: "" })));
  function edit(index: number, choice: number, text: string) {
    setAnswers(rows => rows.map((row, i) => i === index ? { choice, text } : row));
  }
  const prompt = questions.map((question, i) => {
    const { choice, text } = answers[i];
    const value = question.choices[choice]?.label ?? text.trim();
    return !value || questions.length === 1 ? value : (i + 1) + ". " + question.title + tr("\n回答：") + value;
  }).filter(Boolean).join("\n\n");
  const canSend = !!prompt && online && !locked;
  return <section className="replyPanel" aria-label={tr("问题")} onKeyDown={event => {
    if (event.key === "Escape" && !locked && !event.nativeEvent.isComposing) dismiss();
  }}>
    <div className="replyHead">
      <MessageCircleQuestion size={17} />{tr("问题")}
      <button type="button" className="icon" aria-label={tr("关闭问题")} disabled={locked} onClick={dismiss}>
        <X size={16}/>
      </button>
    </div>
    {questions.map(({ title, choices, recommended }, index) => {
      const { choice, text } = answers[index];
      return <div className="replyGroup" role="group" aria-label={title} key={index}>
        <strong>{title}</strong>
        {choices.map(({ label, description }, i) =>
          <label className="replyChoice" key={i}>
            <input type="checkbox" checked={choice === i} disabled={locked}
              onChange={e => edit(index, e.target.checked ? i : -1, "")} />
            <Check size={16} aria-hidden="true" />
            <span>{label}
              {recommended === i + 1 && <small className="suggested">{tr("推荐")}</small>}
              {description && <span className="optionDetail">{description}</span>}
            </span>
          </label>)}
        <div className="replyActions">
          <label>
            <Pencil size={17} />
            <textarea rows={1} disabled={locked} value={text} placeholder={tr("或自行撰写回复")}
              aria-label={tr("自行撰写回复")} onChange={e => edit(index, -1, e.target.value)}
              onKeyDown={event => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || questions.length > 1) return;
                event.preventDefault();
                if (canSend) send(prompt);
              }} />
          </label>
          {index === questions.length - 1 && <>
            <button type="button" className="replySkip" disabled={locked} onClick={dismiss}>{tr("跳过")}</button>
            <button type="button" className="replySend" disabled={!canSend} onClick={() => send(prompt)}>{tr("发送")}</button>
          </>}
        </div>
      </div>;
    })}
  </section>;
}
