import { Languages } from "lucide-react";
import { selectLanguage, tr, useLanguage } from "./i18n.ts";
import "./language.css";

export function LanguageSwitch() {
  const current = useLanguage();
  return <div className="languageSwitch" role="group" aria-label={tr("语言")}>
    <Languages size={16} aria-hidden="true" />
    <button type="button" lang="zh-CN" aria-pressed={current === "zh-CN"} onClick={() => selectLanguage("zh-CN")}>中文</button>
    <button type="button" lang="en" aria-pressed={current === "en"} onClick={() => selectLanguage("en")}>English</button>
  </div>;
}
