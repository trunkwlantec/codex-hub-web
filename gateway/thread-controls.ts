import { createHash } from "node:crypto";
import type { Detail, InputRequest } from "../src/api.ts";
import { idPattern } from "../shared/link.ts";
import { fault } from "./store.ts";

// Grant-scoped handles can only be redeemed against a still-pending question
// on this thread. Never expose native request tokens or secret prompts.
function handle(grant: string, request: InputRequest) {
  return createHash("sha256").update(JSON.stringify([grant, request.turnId, request.token])).digest("hex");
}

function pending(detail: Detail) {
  return detail.questions?.filter(request =>
    request.threadId === detail.thread.id && request.turnId === detail.turns[0]?.id &&
    idPattern.test(request.token) && request.questions.length &&
    request.questions.every(q => !q.isSecret)) ?? [];
}

export function threadControls(grant: string, detail: Detail, tools: string[]) {
  const head = detail.turns[0], goal = detail.goal;
  return {
    tools: tools.filter(t => ["web_plan_mode","web_thread_goal","web_goal_mode"].includes(t)),
    model: detail.thread.model, reasoningEffort: detail.thread.reasoningEffort,
    mode: detail.mode, planItems: head?.items.filter(item => item.proposedPlan).map(item => item.id),
    goal: goal && { objective:goal.objective, status:goal.status, tokensUsed:goal.tokensUsed,
      tokenBudget:goal.tokenBudget, timeUsedSeconds:goal.timeUsedSeconds },
    goalError: detail.goalError ? "暂时无法读取会话目标" : undefined,
    questions: pending(detail).map(request => ({
      threadId:grant, turnId:request.turnId, token:handle(grant, request),
      questions:request.questions.map(({id,header,question,isOther,options}) => ({
        id, header, question, isOther, options:options?.map(({label,description}) => ({label,description})),
      })),
    })),
  };
}

export function sharedCommand(grant: string, detail: Detail, tools: string[], body: Record<string, unknown>) {
  const {action, token, answers, planTurn, objective, tokenBudget} = body;
  const head = detail.turns[0];
  if (detail.thread.historyOnly || detail.thread.archived || detail.historyUnavailable)
    throw fault(409, "该会话只支持查看历史");
  if (action === "answer") {
    const current = pending(detail).find(request => handle(grant, request) === token);
    if (!current) throw fault(409, "问题已更新，请核对后再回答");
    if (!answers || typeof answers !== "object" || Array.isArray(answers) ||
        Object.keys(answers).length !== current.questions.length ||
        !current.questions.every(q => Object.hasOwn(answers,q.id) && typeof Reflect.get(answers,q.id) === "string"))
      throw fault(400, "回答格式无效");
    return { action, token:current.token, answers };
  }
  if (action === "executePlan") {
    if (!tools.includes("web_plan_mode") || head?.status !== "completed" || !head.items.some(i => i.proposedPlan) ||
        !idPattern.test(head.id) || head.id !== planTurn || body.id !== head.id)
      throw fault(409, "当前计划已变化，请刷新后再执行");
    return {action, planTurn:head.id};
  }
  if (tools.includes("web_thread_goal")) {
    if (action === "goalStart" && typeof objective === "string") return {action, objective, tokenBudget};
    if (action === "goalResume") return {action, tokenBudget};
    if (action === "goalPause" || action === "goalClear") return {action};
  }
  throw fault(403, "此共享不支持该操作");
}
