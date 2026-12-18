import { useSyncExternalStore } from "react";
import english from "./en.json" with { type: "json" };

export type Language = "zh-CN" | "en";
const key = "codex-hub.language";
const listeners = new Set<() => void>();

function initialLanguage(): Language {
  try { return localStorage.getItem(key) === "en" ? "en" : "zh-CN"; }
  catch { return "zh-CN"; }
}

let language = initialLanguage();
export const locale = () => language;

function apply(next: Language) {
  if (typeof document !== "undefined") {
    document.documentElement.lang = next;
    if (document.title.startsWith("AI Hub Web · "))
      document.title = next === "en" ? "AI Hub Web · Workspace" : "AI Hub Web · 工作台";
  }
  if (language === next) return;
  language = next;
  listeners.forEach(notify => notify());
}

if (typeof window !== "undefined") {
  apply(language);
  window.addEventListener("storage", e => {
    if (e.key === key || e.key === null) apply(initialLanguage());
  });
}

export function selectLanguage(next: Language) {
  try { localStorage.setItem(key, next); } catch { /* Session-only in private mode. */ }
  apply(next);
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}
export const useLanguage = () => useSyncExternalStore(subscribe, locale);

// Translate application-owned strings only. Interpolated names and content stay verbatim.
export function tr(source: string, ...args: (number | string)[]): string {
  const text = language === "en" && Object.hasOwn(english, source)
    ? english[source as keyof typeof english] : source;
  if (!args.length) return text;
  return text.replace(/\{(\d+)\}/g, (token, i) => String(args[i] ?? token));
}

export function activityText(label: string): string {
  if (language !== "en") return label;
  const [, state, action] = /^(已完成 · |步骤失败 · )?([\s\S]*)$/.exec(label)!;
  const prefix = /^(调用 |运行脚本 )/.exec(action)?.[0];
  return tr(state ?? "") + (prefix ? tr(prefix) + action.slice(prefix.length) : tr(action));
}
