import type { ToolId } from "./tools.ts";

export const viewRole = "read" as const;
export const operateRole = "operate" as const;
export type ShareRole = typeof viewRole | typeof operateRole;
export const shareRoleLabel = { read: "只读", operate: "可操作" } satisfies Record<ShareRole, string>;
export const collaborationCapability = "web_codex_collaboration";
export const scopedWritesCapability = "web_codex_scoped_writes";
export const wholeAgentCapability = "web_whole_agent_sharing";
export const wholeAgentScope = "~agent";
export const fullAgentScope = "~workbench";
export const projectPattern = /^[a-z\d_-]{1,128}$/i;
export const sharedSessionSource = "[a-f\\d]{8}(?:-[a-f\\d]{4}){3}-[a-f\\d]{12}";
const threadId = new RegExp("^" + sharedSessionSource + "$", "i");
export function sharedThreadId(tool: ToolId, value: unknown) {
  return tool === "codex" && typeof value === "string" && threadId.test(value);
}
