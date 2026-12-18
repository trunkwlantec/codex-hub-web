import type { TurnIssue } from "../src/api.ts";

// Upstream errors can contain request URLs, headers, and response bodies.
export function turnErrorKind(error: unknown): TurnIssue["kind"] {
  if (typeof error !== "object" || error === null) return "other";
  const { codexErrorInfo: info, message, additionalDetails } = error as Record<string, unknown>;
  const structured = typeof info === "object" && info !== null ? Object.entries(info)[0] : undefined;
  const code = structured?.[0] ?? info;
  const status = (structured?.[1] as { httpStatusCode?: number } | undefined)?.httpStatusCode;
  if (code === "unauthorized" || status === 401 || status === 403) return "auth";
  if (code === "usageLimitExceeded" || status === 429) return "rateLimit";
  if (code === "contextWindowExceeded") return "context";
  const text = [message, additionalDetails].filter(part => typeof part === "string").join(" ");
  if (status === 408 || status === 504 || /timed?\s*out|timeout|deadline exceeded/i.test(text)) return "timeout";
  if (typeof status === "number" && status >= 500 && status < 600) return "unavailable";
  if (["httpConnectionFailed", "responseStreamConnectionFailed", "responseStreamDisconnected"].includes(String(code)) ||
      /\b(?:TLS|SSL|DNS)\b|error sending request|stream disconnected|connection (?:reset|refused)/i.test(text)) return "connection";
  return "other";
}
