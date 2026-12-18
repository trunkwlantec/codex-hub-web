import { tr } from "./i18n.ts";
import { useState } from "react";
import type { ModelOption } from "./api";

export type ModelChoice = { model?: string; thinking?: string };
const levels: Record<string, string> = {
  none: "无",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最大",
  ultra: "超高",
};
export const effortLabel = (id?: string) => id && (tr(levels[id]) || id);
export const modelLabel = (name: string) =>
  name.replace(/^(GPT-[\d.]+)-/i, "$1 ");

export function ModelPicker({
  models,
  current,
  choice,
  allowEffort,
  apply,
}: {
  models: ModelOption[];
  current: ModelChoice;
  choice: ModelChoice;
  allowEffort: boolean;
  apply: (value: ModelChoice) => void;
}) {
  const [model, setModel] = useState(choice.model || "");
  const [thinking, setThinking] = useState(choice.thinking || "");
  const selected = models.find((m) => m.id === (model || current.model));
  const currentName =
    models.find((m) => m.id === current.model)?.name || current.model;
  return (
    <form
      className="modelForm"
      onSubmit={(e) => {
        e.preventDefault();
        apply(
          model || thinking
            ? {
                model: model || current.model,
                ...(thinking ? { thinking } : {}),
              }
            : {},
        );
      }}
    >
      <label>
        {tr("模型")}
        <select
          value={model}
          onChange={(e) => {
            const id = e.target.value;
            setModel(id);
            const option = models.find((m) => m.id === id);
            const previous = thinking || current.thinking;
            const effort =
              previous && option?.efforts.includes(previous)
                ? previous
                : option?.defaultEffort;
            setThinking(
              allowEffort && effort && option?.efforts.includes(effort)
                ? effort
                : "",
            );
          }}
        >
          <option value="">
            {currentName ? tr("沿用会话 · ") + modelLabel(currentName) : tr("桌面默认")}
          </option>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {modelLabel(m.name)}
            </option>
          ))}
        </select>
      </label>
      {allowEffort && (
        <label>
          {tr("推理强度")}
          <select
            value={thinking}
            disabled={!selected?.efforts.length}
            onChange={(e) => setThinking(e.target.value)}
          >
            <option value="">
              {!model && current.thinking
                ? tr("沿用会话 · ") + effortLabel(current.thinking)
                : tr("使用默认设置")}
            </option>
            {selected?.efforts.map((x) => (
              <option key={x} value={x}>
                {effortLabel(x)}
              </option>
            ))}
          </select>
        </label>
      )}
      <button className="solid" type="submit">
        {tr("应用到下一条消息")}
      </button>
    </form>
  );
}
