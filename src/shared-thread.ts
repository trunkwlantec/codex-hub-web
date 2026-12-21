import { api, type Detail, type SharedInput, type Turn } from "./api";
import { tr } from "./i18n";
import type { ShareRole } from "../shared/collaboration";
import type { CodexAttention } from "../shared/codex-attention";

type Access = SharedInput & {
  role: ShareRole; canOperate: boolean; standard?: boolean; online?: boolean;
  canSendWhileRunning?: boolean; attention?: CodexAttention | null;
  controls?: Pick<Detail, "mode" | "questions" | "goal" | "goalError"> & {
    tools: string[]; model?: string; reasoningEffort?: string; planItems?: string[];
  };
};
export type LegacyGrant = Pick<Access, "role" | "canOperate"> & { base:string; checkThreadAccess?:boolean };
export type SharedDetail = Detail & {
  latest?: string | null;
  access?: Pick<Access, "role" | "canOperate" | "standard">;
  tools?: string[];
};
type History = Pick<SharedDetail,"turns"|"nextCursor"|"latest"|"incremental"|"historyUnavailable"> & {
  title:string; attention?: CodexAttention | null;
};

// The shared API exposes a grant ID and signed cursors, never the private
// workspace index. Adapt that transport to the normal workbench contract.
export function forThreadShare(account:string, id:string, legacy?:LegacyGrant) {
  const base = legacy?.base ?? "/api/shared-codex/" + encodeURIComponent(id) + "/";
  const request = async <T = any>(url:string, body?:unknown, _base?:string, signal?:AbortSignal): Promise<T> => {
    const [route, search] = url.split("?");
    if (route === "threads/" + id && !body) {
      const query = new URLSearchParams(search);
      query.delete("view");
      const path = "history" + (query.size ? "?" + query : "");
      if (query.has("itemCursor") || query.has("cursor")) return api<T>(path, undefined, base, signal);
      const [page, access] = await Promise.all([
        api<History>(path, undefined, base, signal),
        legacy && !legacy.checkThreadAccess ? legacy :
          api<Access>(legacy ? "access" : "access?checkInput=1&workbench=1", undefined, base, signal),
      ]);
      const detail = asDetail(id, page, access);
      return detail as T;
    }
    if (route === "actions" || /^actions\/[\da-f-]+$/i.test(route)) {
      const payload = body as {action?:string; threadId?:string} | undefined;
      if (payload?.threadId && payload.threadId !== id) throw Error(tr("共享会话不存在"));
      const path = payload?.action && payload.action !== "send" ? "commands" : route;
      const result = await api(path, body, base, signal);
      return { ...result, threadId:id } as T;
    }
    if (route === "uploads" || (!legacy && route === "models")) return api<T>(url,body,base,signal);
    throw Error(tr("此共享不支持该操作"));
  };
  return { api:request, base, label:tr("共享会话"), device:id, grantId:id, singleThread:!legacy,
    prefix:"portal:" + account + ":collaboration:" + base + ":" };
}

function asDetail(id:string, page: History, access: Access): SharedDetail {
  const head: Turn | undefined = page.turns[0];
  const writable = access.role === "operate" && access.canOperate && !page.historyUnavailable;
  const sameTurn = !!head && access.questionTurn === head.id && access.questionStatus === head.status;
  const controls = writable ? access.controls : undefined;
  const tools = [...(controls?.tools ?? [])];
  if (writable && access.canSendWhileRunning) tools.push("web_send_while_running");
  if (sameTurn && controls?.planItems?.length)
    for (const item of head.items) if (controls.planItems.includes(item.id)) item.proposedPlan = true;
  const attention = page.attention ?? (!access.questionTurn || sameTurn ? access.attention : null);
  return {
    ...page, tools, access:{role:access.role,canOperate:writable,standard:access.standard},
    thread:{id, title:page.title, status:head?.status ?? "idle", attention, projectId:null,
      archived:false, pinned:-1, updatedAt:0, cwd:"", model:controls?.model, reasoningEffort:controls?.reasoningEffort},
    mode:controls?.mode, goal:controls?.goal, goalError:controls?.goalError,
    questions:sameTurn ? controls?.questions : undefined,
    desktopQuestions:sameTurn && writable && attention !== "approval" ? access.desktopQuestions : undefined,
  };
}
