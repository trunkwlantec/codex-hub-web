export type CodexAttention = "input" | "approval";

type CodexThreadState = { status?: unknown; activeFlags?: unknown; attention?: unknown };

const settled = new Set(["idle", "notloaded", "completed", "failed", "interrupted", "systemerror"]);
const approvalFlags = new Set(["waitingonapproval", "waitingforapproval", "needsapproval", "requiresapproval"]);
const inputFlags = new Set(["waitingonuserinput", "waitingforuserinput", "waitingforinput", "needsuserinput", "needsinput", "requiresuserinput"]);

function stateName(value: unknown): string {
  if (typeof value === "string") return value.toLowerCase().replace(/[_-]/g, "");
  if (typeof value === "object" && value && "type" in value) return stateName(value.type);
  return "";
}

export function codexThreadRunning(thread?: CodexThreadState) {
  const state = stateName(thread?.status);
  return !!state && !settled.has(state);
}

export function codexAttention(thread?: CodexThreadState): CodexAttention | null {
  const status = thread?.status;
  if (settled.has(stateName(status))) return null;
  if (thread?.attention === "input" || thread?.attention === "approval") return thread.attention;
  const nested = typeof status === "object" && status && "activeFlags" in status ? status.activeFlags : undefined;
  const flags = [status, ...(Array.isArray(nested) ? nested : []), ...(Array.isArray(thread?.activeFlags) ? thread.activeFlags : [])]
    .map(stateName);
  if (flags.some(flag => approvalFlags.has(flag))) return "approval";
  if (flags.some(flag => inputFlags.has(flag))) return "input";
  return null;
}
