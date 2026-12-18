import type { PlanUsage, UsageBucket, UsageWindow } from "../src/api.ts";

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
}

function label(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 100) || null : null;
}

function readWindow(value: unknown): UsageWindow[] {
  const window = record(value);
  if (!window) return [];
  const { usedPercent, windowDurationMins, resetsAt } = window;
  return [
    {
      usedPercent:
        typeof usedPercent === "number" && Number.isFinite(usedPercent)
          ? Math.max(0, Math.min(100, usedPercent))
          : null,
      minutes:
        typeof windowDurationMins === "number" &&
        Number.isSafeInteger(windowDurationMins) &&
        windowDurationMins > 0
          ? windowDurationMins
          : null,
      resetsAt:
        typeof resetsAt === "number" &&
        Number.isSafeInteger(resetsAt) &&
        resetsAt > 0 &&
        resetsAt <= 8.64e12
          ? resetsAt
          : null,
    },
  ];
}

export function normalizeUsage(value: unknown): PlanUsage {
  const response = record(value);
  if (
    !response ||
    !("rateLimits" in response || "rateLimitsByLimitId" in response)
  )
    throw Error("Unexpected usage response");
  const legacy = record(response.rateLimits);
  const groups = Object.entries(
    record(response.rateLimitsByLimitId) || {},
  ).flatMap(([id, item]) => {
    const bucket = record(item);
    return bucket ? [{ id, bucket }] : [];
  });
  if (!groups.length && legacy)
    groups.push({ id: label(legacy.limitId) || "codex", bucket: legacy });
  groups.sort((a, b) => Number(b.id === "codex") - Number(a.id === "codex"));
  const buckets: UsageBucket[] = groups
    .map(({ id, bucket }) => ({
      id,
      name: label(bucket.limitName),
      windows: [...readWindow(bucket.primary), ...readWindow(bucket.secondary)],
    }))
    .filter((bucket) => bucket.windows.length > 0);
  return {
    plan: label(groups[0]?.bucket.planType) ?? label(legacy?.planType),
    buckets,
    updatedAt: Date.now(),
  };
}
