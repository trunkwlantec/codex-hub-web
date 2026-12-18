export const toolIds = ["codex"] as const;
export type ToolId = typeof toolIds[number];
export const toolLabels = { codex: "Codex" } satisfies Record<ToolId, string>;
export const toolIcons = { codex: "/mark.svg?v=3" } satisfies Record<ToolId, string>;
export function isToolId(value: unknown): value is ToolId {
  return value === "codex";
}
