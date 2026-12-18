import { tr } from "./i18n.ts";
import type { ClipboardEvent } from "react";

export const codexAccept = ".png,.jpg,.jpeg,.webp,.gif,.doc,.docx,.pdf,.xlsx,.md,.markdown,.txt,.html,.zip";
const extensions = new Set(codexAccept.split(","));

export function pasteAttachments(event: ClipboardEvent<HTMLTextAreaElement>, attach: (files: File[]) => void,
  reportUnsupported?: (message: string) => void) {
  const data = event.clipboardData;
  // Some browsers expose the same screenshot through both lists.
  const files = data.files.length ? Array.from(data.files) : Array.from(data.items || [])
    .map(item => item.kind === "file" ? item.getAsFile() : null)
    .filter((file): file is File => file !== null);
  if (!files.length) return;
  event.preventDefault();
  const normalized = files.map(file => {
    const ext = /^image\/(png|jpe?g|webp|gif)$/i.exec(file.type)?.[1];
    if (!ext || /\.(png|jpe?g|webp|gif)$/i.test(file.name)) return file;
    return new File([file], `image.${ext}`, { type: file.type });
  });
  const selected = reportUnsupported
    ? normalized.filter(file => extensions.has(file.name.slice(file.name.lastIndexOf(".")).toLowerCase()))
    : normalized;
  if (selected.length) attach(selected);
  if (selected.length < files.length) reportUnsupported?.(tr("已跳过 {0} 个不支持的文件，请查看附件选择器中的支持格式。", files.length - selected.length));
}

export async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const field = document.createElement("textarea");
  field.value = text;
  field.style.cssText = "position:fixed;left:-9999px;top:0";
  const previous = document.activeElement;
  (previous?.closest("dialog[open]") ?? document.body).append(field);
  try {
    field.select();
    if (!document.execCommand("copy")) throw Error(tr("请选中文字后手动复制"));
  } finally {
    field.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  }
}
