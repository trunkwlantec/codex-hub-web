import { tr, locale } from "./i18n.ts";
import { codexThreadRunning, type CodexAttention } from "../shared/codex-attention";

export interface Project {
  projectId: string;
  label: string;
  path: string;
}
export interface Thread {
  id: string;
  readState?: { unread: boolean; revision: string };
  title: string;
  projectId: string | null;
  updatedAt: number;
  pinned: number;
  archived: boolean;
  historyOnly?: boolean;
  status: string | { type: string; activeFlags?: unknown };
  activeFlags?: unknown;
  attention?: CodexAttention | null;
  cwd: string;
  model?: string;
  reasoningEffort?: string;
}
export interface FileRef {
  imageOffset?: number;
  id: string;
  name: string;
}
export interface ModelOption {
  id: string;
  name: string;
  efforts: string[];
  defaultEffort?: string;
}
export interface Item {
  proposedPlan?: boolean;
  id: string;
  role: "user" | "assistant" | "progress" | "tool";
  text: string;
  displayText?: string;
  detail?: string;
  attachments?: ChatAttachment[];
  changes?: ChangedFile[];
  files: FileRef[];
}
export interface ChatAttachment {
  name: string;
  preview?: string;
}
export interface ChangedFile {
  path: string;
  added?: number;
  removed?: number;
}
export interface RecordedEdit {
  path: string;
  kind: "add" | "delete" | "update";
  text?: string;
  truncated?: boolean;
}
export interface TurnIssue {
  kind: "timeout" | "connection" | "unavailable" | "auth" | "rateLimit" | "context" | "other";
  retrying: boolean;
}
export interface Turn {
  id: string;
  status: string;
  currentActivity?: string;
  issue?: TurnIssue;
  durationMs?: number | null;
  startedAt?: number;
  fileSummary?: ChangedFile[];
  items: Item[];
  nextItemCursor?: string;
}
export interface Detail {
  historyUnavailable?: boolean;
  mode?: "default" | "plan";
  questions?: InputRequest[];
  desktopQuestions?: DesktopQuestion[];
  goal?: ThreadGoal | null;
  goalError?: string;
  incremental?: boolean;
  thread: Thread;
  turns: Turn[];
  nextCursor: string | null;
}
export interface SharedInput {
  questionTurn?: string;
  questionStatus?: string;
  desktopQuestions?: DesktopQuestion[];
}
export interface DesktopQuestion {
  title: string;
  options: string[];
}
export interface ThreadGoal {
  objective: string;
  status: string;
  tokensUsed: number;
  tokenBudget: number | null;
  timeUsedSeconds?: number;
}
export interface InputRequest {
  token: string;
  threadId: string;
  turnId: string;
  questions: { id: string; header: string; question: string; isOther?: boolean; isSecret?: boolean;
    options?: {label: string; description: string}[] | null }[];
}
export interface Health {
  online: boolean;
  error: string;
  lastSync: number;
  revision: number;
  tools: string[];
}
export interface UsageWindow {
  minutes: number | null;
  usedPercent: number | null;
  resetsAt: number | null;
}
export interface UsageBucket {
  id: string;
  name: string | null;
  windows: UsageWindow[];
}
export interface PlanUsage {
  plan: string | null;
  buckets: UsageBucket[];
  updatedAt: number;
}
export interface Notice {
  id: number;
  thread: string;
  turn: string;
  state: string;
  created: number;
}
export async function api<T = any>(
  url: string,
  body?: unknown,
  base = "/api/",
  signal?: AbortSignal,
): Promise<T> {
  const form = body instanceof FormData;
  const res = await fetch(
    base + url,
    body === undefined
      ? { signal }
      : {
          method: "POST",
          signal,
          headers: {
            "x-codex-web": "1",
            ...(!form ? { "content-type": "application/json" } : {}),
          },
          body: form ? body : JSON.stringify(body),
        },
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new Error(tr(data.error || "请求失败")), {
      status: res.status,
    });
  }
  return res.json();
}
export function isConnectionError(error: unknown) {
  const failure = error as { status?: number; name?: string } | null;
  const status = failure?.status ?? 0;
  return error instanceof TypeError || failure?.name === "TimeoutError" || status === 408 || status >= 500;
}
export function threadPage(archived: boolean, cursor: string | null, request = api) {
  return request<{ threads: Thread[]; nextCursor: string | null }>(
    "threads?limit=100&archived=" + archived + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
  );
}
export async function allThreads(archived: boolean, request = api, keepReading = () => true) {
  const rows = new Map<string, Thread>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await threadPage(archived, cursor, request);
    page.threads.forEach((t) => rows.set(t.id, t));
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error(tr("会话列表分页无效"));
    if (cursor) seen.add(cursor);
  } while (cursor && keepReading());
  return [...rows.values()];
}
export function running(t?: Thread) {
  return codexThreadRunning(t);
}
export function when(n: number) {
  const d = new Date(n > 1e12 ? n : n * 1000);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(locale(), { month: "short", day: "numeric" });
}
export function requestId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}
export async function enablePush(publicKey: string) {
  if (!window.isSecureContext)
    throw new Error(
      tr("当前通过私有 IP 访问，任务消息会显示在站内。锁屏推送需要 HTTPS。"),
    );
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  )
    throw new Error(tr("此浏览器不支持推送。iPhone 请先将网页添加到主屏幕。"));
  if ((await Notification.requestPermission()) !== "granted")
    throw new Error(tr("请在系统设置中允许通知"));
  const reg = await navigator.serviceWorker.ready;
  const bytes = Uint8Array.from(
    atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")),
    (c) => c.charCodeAt(0),
  );
  const sub =
    (await reg.pushManager.getSubscription()) ||
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: bytes,
    }));
  await api("subscriptions", sub.toJSON());
}
