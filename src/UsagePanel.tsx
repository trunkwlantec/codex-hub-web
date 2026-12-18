import { tr } from "./i18n.ts";
import { useEffect, useState } from "react";
import { useWorkspace } from "./workspace";
import { type PlanUsage } from "./api";

export function UsagePanel({ online }: { online: boolean }) {
  const { api } = useWorkspace();
  const [data, setData] = useState<PlanUsage>();
  const [error, setError] = useState("");
  useEffect(() => {
    setData(undefined);
    setError("");
    if (!online) return;
    let disposed = false,
      busy = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (busy || disposed || document.hidden) return;
      busy = true;
      clearTimeout(timer);
      let delay = 60_000;
      try {
        const next = await api<PlanUsage>("usage");
        if (disposed) return;
        setData(next);
        setError("");
        const now = Date.now();
        const resets = next.buckets
          .flatMap((b) => b.windows.map((w) => (w.resetsAt ?? 0) * 1000))
          .filter((t) => t > now);
        const age = now - next.updatedAt;
        const cacheDelay = age >= 0 && age < 60_000 ? 60_000 - age : 60_000;
        delay = Math.max(
          1000,
          Math.min(cacheDelay, ...resets.map((t) => t - now)),
        );
      } catch (e) {
        if (disposed) return;
        setData(undefined);
        setError(
          (e as { status?: number }).status === 501
            ? tr("当前桌面版本未提供用量")
            : tr("暂时无法读取用量"),
        );
      } finally {
        busy = false;
        if (!disposed) timer = setTimeout(refresh, delay);
      }
    }
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [online]);

  const used = online
    ? data?.buckets
        .find((b) => b.id === "codex")
        ?.windows.find((w) => w.usedPercent != null)?.usedPercent
    : null;
  const remaining = used == null ? null : Math.round(100 - used);
  const label =
    remaining == null
      ? !online
        ? tr("连接桌面后更新额度")
        : error || (data ? tr("暂无额度数据") : tr("正在读取额度"))
      : tr("套餐剩余额度 ") + remaining + "%";
  return (
    <span className="usageMeter" role="img" aria-label={label} title={label}>
      <span>{tr("剩余额度")}</span><strong>{remaining == null ? "—" : remaining + "%"}</strong>
      <span className="usageTrack" aria-hidden="true">
        {remaining != null && <i style={{ width: remaining + "%" }} />}
      </span>
    </span>
  );
}
