import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { ModelOption } from "../src/api.ts";
import { problem } from "./store.ts";

let cached: { file: string; mtime: number; options: ModelOption[] } | undefined;

export async function desktopModels(): Promise<ModelOption[]> {
  const root = process.env.CODEX_HOME || path.join(homedir(), ".codex");
  const file = path.join(root, "models_cache.json");
  try {
    const { mtimeMs } = await stat(file);
    if (cached?.file === file && cached.mtime === mtimeMs)
      return cached.options;
    const catalog = JSON.parse(await readFile(file, "utf8"));
    const options = modelOptions(catalog);
    cached = { file, mtime: mtimeMs, options };
    return options;
  } catch {
    return [];
  }
}

export function modelOverrides(
  body: Record<string, unknown>,
  catalog: ModelOption[],
  fields: string[] = [],
) {
  if (body.model === undefined && body.thinking === undefined) return {};
  const model = catalog.find((m) => m.id === body.model);
  if (!model || !fields.includes("model"))
    throw problem("模型列表已变化，请重新选择模型");
  if (body.thinking === undefined) return { model: model.id };
  if (
    !fields.includes("thinking") ||
    typeof body.thinking !== "string" ||
    !model.efforts.includes(body.thinking)
  )
    throw problem("此模型不支持所选推理强度");
  return { model: model.id, thinking: body.thinking };
}

export function modelOptions(catalog: {models: any[]}): ModelOption[] {
  return catalog.models
      .filter(
        (m: any) => m?.visibility === "list" && typeof m.slug === "string",
      )
      .map((m: any) => ({
        id: m.slug,
        name: m.display_name || m.slug,
        efforts: (m.supported_reasoning_levels || [])
          .map((r: any) => r.effort)
          .filter((e: unknown) => typeof e === "string"),
        defaultEffort: m.default_reasoning_level,
      }));
}
