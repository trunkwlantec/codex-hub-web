import { DatabaseSync } from "node:sqlite";
import { open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { commandTitle } from "./activity.ts";
import type { DesktopQuestion } from "../src/api.ts";

// The desktop may add a command to read_thread only after its process exits.
// The public tool-call event precedes execution; the matching output ends it.
function startedTool(p: Record<string, any>) {
  if (
    p.type === "function_call" &&
    ["exec_command", "shell_command", "shell"].includes(p.name)
  ) {
    const args =
      typeof p.arguments === "string" ? JSON.parse(p.arguments) : p.arguments;
    return commandTitle(args?.cmd ?? args?.command);
  }
  if (p.type !== "custom_tool_call") return;
  if (p.name === "apply_patch") return "编辑文件";
  if (p.name !== "exec" || typeof p.input !== "string") return;
  // Only a direct invocation with a literal command is descriptive. Never
  // evaluate code or guess an action by searching incidental strings in it.
  const source = p.input.replace(/^\s*\/\/ @exec:[^\n]*\n/, "").trim();
  const direct =
    /^(?:(?:const|let)\s+\w+\s*=\s*|text\(\s*)?await\s+tools\.exec_command\(\s*\{\s*cmd\s*:\s*(?:"((?:\\.|[^"\\\r\n])*)"|'((?:\\.|[^'\\\r\n])*)')\s*[,}]/.exec(
      source,
    );
  if (direct) return commandTitle(direct[1] ?? direct[2]);
  if (/^(?:text\(\s*)?await\s+tools\.apply_patch\(/.test(source))
    return "编辑文件";
}

export function pendingTool(lines: string[], turnId: string) {
  const pending = new Map<string, string>();
  let current = false;
  for (const line of lines) {
    try {
      const { type, payload: p } = JSON.parse(line);
      if ((type === "turn_context" || type === "event_msg") && p.turn_id) {
        const matches = p.turn_id === turnId && p.type !== "task_complete";
        if (current !== matches) pending.clear();
        current = matches;
      }
      if (!current || type !== "response_item" || typeof p.call_id !== "string")
        continue;
      if (
        p.type === "custom_tool_call_output" ||
        p.type === "function_call_output"
      )
        pending.delete(p.call_id);
      else {
        const label = startedTool(p);
        if (label) pending.set(p.call_id, label);
      }
    } catch {
      /* Ignore partial or unfamiliar events in the tail. */
    }
  }
  return [...pending.values()].at(-1);
}

// A human can answer a whole batch from the desktop composer instead of using
// the question controls. Agent-to-agent messages must not dismiss that batch.
function directReply(p: Record<string, any>) {
  const metadata = p.internal_chat_message_metadata_passthrough?.content_item_metadata;
  return p.content.some((part: any, index: number) => {
    const source = metadata?.[index]?.provenance?.type;
    if (source && source !== "user") return false;
    if (part?.type !== "input_text" || typeof part.text !== "string") return false;
    const text = part.text.trim();
    return !!text && !/^<[\w-]+(?:\s|>)/.test(text) && !text.startsWith("# AGENTS.md instructions");
  });
}

// The web composer sends one numbered answer message through the desktop
// controller. Require the actual question titles, in order, in the input.
function webReply(output: unknown, questions: DesktopQuestion[]) {
  if (!questions.length || typeof output !== "string") return false;
  const input = /^<codex_delegation>[\s\S]*?<input>([\s\S]*)<\/input>\s*<\/codex_delegation>$/.exec(output.trim())?.[1]?.trim();
  if (!input) return false;
  let cursor = 0;
  for (const [i, q] of questions.entries()) {
    const header = (i ? "\n\n" : "") + (i + 1) + ". " + q.title + "\n回答：";
    const start = input.indexOf(header, cursor);
    if (start < 0 || (i === 0 ? start !== 0 : !input.slice(cursor, start).trim())) return false;
    cursor = start + header.length;
  }
  return !!input.slice(cursor).trim();
}

export function pendingQuestions(lines: string[], turnId: string, includeCompleted = false): DesktopQuestion[] {
  const calls = new Map<string, { accepted: boolean; questions: Map<number, DesktopQuestion> }>();
  const remaining = () => [...calls.values()].flatMap(call => call.accepted ? [...call.questions.values()] : []);
  const dismiss = () => {
    for (const call of calls.values()) if (call.accepted) call.questions.clear();
  };
  let current = false;
  for (const line of lines) {
    if (!/turn_context|task_started|task_complete|turn_aborted|request_user_input_async|function_call_output|"role"\s*:\s*"user"/.test(line)) continue;
    try {
      const { type, payload: p } = JSON.parse(line);
      if (type === "turn_context" || (type === "event_msg" &&
          ["task_started", "task_complete", "turn_aborted"].includes(p.type))) {
        current = p.turn_id === turnId && p.type !== "turn_aborted" && (includeCompleted || p.type !== "task_complete");
        if (!current) calls.clear();
        continue;
      }
      if (!current || type !== "response_item") continue;
      if (p.type === "function_call" && p.name === "request_user_input_async" && typeof p.call_id === "string") {
        const args = typeof p.arguments === "string" ? JSON.parse(p.arguments) : p.arguments;
        if (!Array.isArray(args?.questions)) continue;
        const questions = new Map<number, DesktopQuestion>();
        for (const [index, q] of args.questions.entries()) {
          if (typeof q?.title !== "string" || !q.title.trim()) continue;
          questions.set(index, { title: q.title, options: Array.isArray(q.options)
            ? q.options.filter((o: unknown) => typeof o === "string") : [] });
        }
        calls.set(p.call_id, { accepted: false, questions });
      } else if (p.type === "function_call_output" && calls.has(p.call_id)) {
        const output = typeof p.output === "string" ? JSON.parse(p.output) : p.output;
        calls.get(p.call_id)!.accepted = output?.accepted === true;
      } else if (p.type === "function_call_output" && p.namespace === "codex_app" &&
          p.name === "send_message_to_thread" && webReply(p.output, remaining())) {
        dismiss();
      } else if (p.type === "message" && p.role === "user" && Array.isArray(p.content)) {
        if (!line.includes("<send_user_message_question_reply>") && directReply(p)) {
          dismiss();
          continue;
        }
        for (const part of p.content) {
          if (part?.type !== "input_text" || typeof part.text !== "string") continue;
          const match = /^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>$/.exec(part.text.trim());
          if (!match) continue;
          for (const reply of JSON.parse(match[1])) {
            const identity = JSON.parse(reply.questionItemId);
            if (Array.isArray(identity) && identity[0] === "request_user_input_async")
              calls.get(identity[1])?.questions.delete(identity[2]);
          }
        }
      }
    } catch { /* Ignore partial or unfamiliar records. */ }
  }
  return remaining();
}

type LiveTurn = { tool?: string; questions: DesktopQuestion[] };
const recent = new Map<string, { stamp: string; result: LiveTurn }>();
function matchesRollout(file: string, threadId: string) {
  const name = path.basename(file).replace(/_[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.jsonl$/i, ".jsonl");
  return name.endsWith("-" + threadId + ".jsonl");
}
function startsTurn(line: string, turnId: string) {
  if (!line.includes("task_started") || !line.includes(turnId)) return false;
  try {
    const r = JSON.parse(line);
    return r.type === "event_msg" && r.payload?.type === "task_started" && r.payload.turn_id === turnId;
  } catch { return false; }
}
export async function liveTurn(threadId: string, turnId: string, includeCompleted = false): Promise<LiveTurn | undefined> {
  const root = process.env.CODEX_HOME || path.join(homedir(), ".codex");
  try {
    const db = new DatabaseSync(path.join(root, "state_5.sqlite"), {
      readOnly: true,
    });
    let file;
    try {
      file = db
        .prepare("SELECT rollout_path FROM threads WHERE id=?")
        .get(threadId)?.rollout_path;
    } finally {
      db.close();
    }
    if (typeof file !== "string" || !matchesRollout(file, threadId)) return;
    const [sessions, actual] = await Promise.all([
      realpath(path.join(root, "sessions")),
      realpath(file),
    ]);
    const rel = path.relative(sessions, actual);
    if (path.isAbsolute(rel) || rel.startsWith(".." + path.sep) || !matchesRollout(actual, threadId)) return;
    const handle = await open(actual, "r");
    try {
      const { size, mtimeMs } = await handle.stat();
      const stamp = JSON.stringify([actual, turnId, size, mtimeMs, includeCompleted]);
      const cached = recent.get(threadId);
      if (cached?.stamp === stamp) return cached.result;
      // Questions can precede long command outputs. Walk back to this turn's start
      // in bounded blocks, retaining only events needed for the live indicators.
      const blocks: string[][] = [];
      let offset = size;
      let partial = Buffer.alloc(0);
      while (offset > 0 && size - offset < 16 * 1024 * 1024) {
        const length = Math.min(offset, 512 * 1024);
        offset -= length;
        const chunk = Buffer.alloc(length);
        const { bytesRead } = await handle.read(chunk, 0, length, offset);
        if (bytesRead !== length) return;
        const buf = Buffer.concat([chunk, partial]);
        const start = offset ? buf.indexOf(10) + 1 : 0;
        if (offset && !start) {
          partial = buf.length <= 1024 * 1024 ? buf : Buffer.alloc(0);
          continue;
        }
        partial = buf.subarray(0, start);
        const lines = buf.toString("utf8", start).split("\n").filter(line =>
          /turn_context|task_started|turn_aborted|task_complete|function_call|custom_tool_call|"role"\s*:\s*"user"/.test(line));
        blocks.unshift(lines);
        if (lines.some(line => startsTurn(line, turnId))) break;
      }
      const lines = blocks.flat();
      const result = { tool: includeCompleted ? undefined : pendingTool(lines, turnId),
        questions: pendingQuestions(lines, turnId, includeCompleted) };
      if (recent.size >= 16) recent.delete(recent.keys().next().value!);
      recent.set(threadId, { stamp, result });
      return result;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  } // Older installations can use pipe activity alone.
}
