import { tr } from "./i18n.ts";
import { useRef, useState, type ReactNode } from "react";
import { useVisibleEffect } from "./foreground";
import { Check, Clock3, ShieldAlert, Terminal, X } from "lucide-react";
import type { ApprovalDecision, CodexApproval } from "../shared/codex-approval";
import { api } from "./api";

const title = { command: "命令执行审批", network: "网络访问审批", files: "文件变更审批" } satisfies Record<CodexApproval["kind"], string>;
const fileKind: Record<string, string> = { add: "新增", update: "修改", delete: "删除" };

export function CodexApprovals({ endpoint, fallback }: { endpoint?: string; fallback: ReactNode }) {
  const [approvals, setApprovals] = useState<CodexApproval[]>([]);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  const generation = useRef(0);
  useVisibleEffect(() => {
    if (!endpoint) { setApprovals([]); return; }
    const life = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const revision = generation.current;
      try {
        const result = await api<{ approvals: CodexApproval[] }>(endpoint!, undefined, "/api/",
          AbortSignal.any([life.signal, AbortSignal.timeout(6000)]));
        if (!life.signal.aborted && revision === generation.current) setApprovals(result.approvals);
      } catch {
        if (!life.signal.aborted && revision === generation.current) setApprovals([]);
      }
      if (!life.signal.aborted) timer = setTimeout(refresh, 1700);
    }
    void refresh();
    return () => { life.abort(); clearTimeout(timer); };
  }, [endpoint]);

  async function decide(approval: CodexApproval, decision: ApprovalDecision) {
    if (!endpoint || busy || approval.submitted) return;
    setBusy(approval.token);
    setError("");
    try {
      await api(endpoint, { token: approval.token, decision }, "/api/", AbortSignal.timeout(9000));
      generation.current++;
      setApprovals(rows => rows.map(row => row.token === approval.token ? { ...row, submitted: true } : row));
    } catch (error) {
      setError(error instanceof Error ? error.message : tr("未确认审批结果，请核对请求状态。"));
    } finally { setBusy(undefined); }
  }

  if (!endpoint || !approvals.length) return fallback;
  return <section aria-label={tr("Codex 待审批请求")} className="codexApprovalQueue">
    {error && <p role="alert" className="codexApprovalError">{error}</p>}
    {approvals.map(approval => <article key={approval.token} className="requestCard codexApprovalCard">
      <h2 className="requestHeader">
        <span className="requestMark"><ShieldAlert size={19} aria-hidden="true" /></span>
        {tr(title[approval.kind])}
        {approval.expiresAt && <time dateTime={new Date(approval.expiresAt).toISOString()}>
          <Clock3 size={14} aria-hidden="true" />{new Date(approval.expiresAt).toLocaleTimeString()}
        </time>}
      </h2>
      <div className="approvalBody">
        {approval.expiresAt && <p className="muted">{tr("仅限本次操作，超时交回桌面。")}</p>}
        {approval.reason && <p>{approval.reason}</p>}
        {approval.cwd && <p className="codexApprovalPath">{tr("工作目录")} <code>{approval.cwd}</code></p>}
        {approval.command && <div className="approvalCommand">
          <Terminal size={16} aria-hidden="true" /><pre aria-label={tr("待审批命令")}>{approval.command}</pre>
        </div>}
        {approval.network && <p className="codexApprovalPath">{tr("目标")} <code>{approval.network.host}{approval.network.port ? `:${approval.network.port}` : ""}</code>
          {approval.network.protocol && <span> · {approval.network.protocol}</span>}</p>}
        {approval.grantRoot && <p className="codexApprovalPath">{tr("请求访问目录")} <code>{approval.grantRoot}</code></p>}
        {!!approval.files?.length && <ul className="codexApprovalFiles">{approval.files.map(file => <li key={file.path + (file.moveTo || "")}>
          {file.kind && <span>{tr(fileKind[file.kind] ?? file.kind)} </span>}<code>{file.path}</code>
          {file.moveTo && <span> → <code>{file.moveTo}</code></span>}
          {file.diff && <details><summary>{tr("查看变更")}</summary><pre>{file.diff}</pre></details>}
        </li>)}</ul>}
        {approval.permissions && <details open><summary>{tr("额外请求的权限")}</summary><pre>{approval.permissions}</pre></details>}
        {!approval.submitted && !approval.canAllow && <p className="muted">{tr("当前请求的详情或允许选项不可用。")}</p>}
      </div>
      {approval.submitted ? <p className="requestActions" role="status">{tr("决定已提交，正在等待 Codex 确认。")}</p> :
        <div className="requestActions">
          {approval.canCancel && <button type="button" className="cancelTurn" title={tr("取消审批并停止当前任务")} disabled={!!busy} onClick={() => void decide(approval, "cancel")}>{tr("取消本轮")}</button>}
          {approval.canDeny && <button type="button" className="denyRequest" disabled={!!busy} onClick={() => void decide(approval, "decline")}><X size={16} aria-hidden="true" />{tr("拒绝")}</button>}
          {approval.canAllow && <button type="button" className="primary" disabled={!!busy}
            onClick={() => void decide(approval, "accept")}><Check size={16} aria-hidden="true" />{tr("允许一次")}</button>}
        </div>
      }
    </article>)}
  </section>;
}
