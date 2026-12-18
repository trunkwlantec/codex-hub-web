import { tr } from "./i18n.ts";
import { useEffect, useState, type FormEvent } from "react";
import { useVisibleEffect } from "./foreground";
import { Monitor, Plus, Share2 } from "lucide-react";
import { fullAgentScope, shareRoleLabel, wholeAgentScope, type ShareRole } from "../shared/collaboration";
import { api } from "./api";
import { Modal } from "./Modal";
import { SharedComposer } from "./SharedComposer";
import { SharedCodexConversation } from "./SharedCodex";
import { toolLabels, type ToolId } from "../shared/tools";

type Project = { id: string; label: string };
type Thread = { id: string; title: string };
type Grant = { id: string; label: string; project: string; role: ShareRole };
export type IncomingAgentGrant = Grant & { device: string; tool: ToolId; name: string; ownerName: string; canOperate: boolean; online: boolean; connected: boolean };
type ManageData = { grants: (Grant & { name: string })[] };
const errorText = (e: unknown) => e instanceof Error ? e.message : tr("请求失败");

export function ManageAgentShare({ device, name, tool, close }: { device: string; name: string; tool: ToolId; close: () => void }) {
  const path = "devices/" + device + "/collaboration";
  const queryTool = "?tool=" + tool;
  const [data, setData] = useState<ManageData>();
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<ManageData["grants"][number]>();
  useEffect(() => {
    const life = new AbortController();
    api<ManageData>(path + queryTool, undefined, "/api/", life.signal).then(value => {
      if (life.signal.aborted) return;
      setData(value);
    }).catch(e => { if (!life.signal.aborted) setError(errorText(e)); });
    return () => life.abort();
  }, [path, queryTool]);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(""); setMessage("");
    try { await action(); } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  async function grant(e: FormEvent) {
    e.preventDefault();
    if (!data || !username.trim()) return;
    await run(async () => {
      await api(path + queryTool, { username: username.trim(), access: "workbench" });
      setData(await api(path + queryTool));
      setUsername(""); setMessage(tr("已共享此 Codex"));
    });
  }
  return <Modal title={tr("共享 Codex")} className="portalModal agentShareDialog" close={() => { if (!busy) close(); }}>
    <p className="muted"><strong>{name} · {toolLabels[tool]}</strong></p>
    <p className="agentShareScope" role="note"><strong>{tr("完整权限 · 仅限可信账号")}</strong><br />{tr("接收者可以查看和管理此 Codex 的所有会话、访问附件和发送指令。这些操作可能修改主机文件。若只需查看，请单独共享一条只读会话。")}</p>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {!data && !error && <p className="muted">{tr("正在读取共享权限…")}</p>}
    {data &&
      <form className="portalForm" onSubmit={grant}>
        <label>{tr("接收者账号")}<input value={username} onChange={e => setUsername(e.target.value)} maxLength={48} disabled={busy} required /></label>
        <button className="portalButton" disabled={busy || !username.trim()}>{tr("共享某个 Codex")}</button>
      </form>}
    <h3>{tr("已授权的接收者")}</h3>
    {data?.grants.length ? <ul className="codexShareRows">{data.grants.map(row => <li key={row.id}>
      <div><strong>{row.name}</strong><small>{row.project === fullAgentScope ? tr("此 Codex 的完整权限") : tr("旧共享 · ") + row.label + " · " + tr(shareRoleLabel[row.role])}</small></div>
      <div className="codexShareRowActions">
        {row.project !== fullAgentScope && <button type="button" disabled={busy} onClick={() => setUsername(row.name)}>{tr("重新授权")}</button>}
        <button type="button" disabled={busy} onClick={() => setPending(row)}>{tr("取消共享")}</button>
      </div>
    </li>)}</ul> : data && <p className="muted">{tr("暂无接收者")}</p>}
    {pending && <div className="agentShareConfirm">
      <p>{tr("取消将「{0}」共享给 {1}？", pending.project === fullAgentScope ? name : pending.label, pending.name)}</p>
      <button className="plainButton" disabled={busy} onClick={() => setPending(undefined)}>{tr("保留共享")}</button>
      <button className="portalButton danger" disabled={busy} onClick={() => void run(async () => {
        await api(path + "/grants/" + pending.id + "/revoke" + queryTool, {});
        setData(old => old && { ...old, grants: old.grants.filter(row => row.id !== pending.id) });
        setPending(undefined); setMessage(tr("已取消共享"));
      })}>{tr("确认取消")}</button>
    </div>}
  </Modal>;
}

export function SharedAgentPanel({ account, grants, grantId, thread, select }: {
  account: string; grants: IncomingAgentGrant[]; grantId: string; thread: string;
  select: (grant: string, thread?: string) => void;
}) {
  const grant = grants.find(item => item.id === grantId) || (!grantId ? grants[0] : undefined);
  const base = grant ? "/api/shared-agents/" + grant.id + "/" : "";
  const whole = grant?.project === wholeAgentScope;
  const canCreate = grant?.role === "operate" && grant.canOperate;
  const [create, setCreate] = useState(false);
  const [archived, setArchived] = useState(false);
  const [projects, setProjects] = useState<Project[]>();
  const [project, setProject] = useState("");
  const [projectError, setProjectError] = useState("");
  useEffect(() => {
    setCreate(false);
  }, [base, thread]);
  useEffect(() => {
    if (!create || !whole || !canCreate || thread) return;
    const life = new AbortController();
    setProjects(undefined); setProjectError("");
    api<{ projects: Project[] }>("projects", undefined, base, AbortSignal.any([life.signal, AbortSignal.timeout(8000)]))
      .then(result => {
        if (life.signal.aborted) return;
        setProjects(result.projects);
        setProject(old => result.projects.some(row => row.id === old) ? old : result.projects[0]?.id || "");
      }).catch(e => { if (!life.signal.aborted) setProjectError(errorText(e)); });
    return () => life.abort();
  }, [base, canCreate, create, thread, whole]);
  if (!grant) return <div className="codexSharedPane"><section className="codexSharedList"><p role="status">{tr("此 Codex 共享已取消或不存在。")}</p></section></div>;
  if (thread) return <SharedCodexConversation key={base + thread} id={thread} account={account} back={() => select(grant.id)}
    agent={{ role: grant.role, canOperate: grant.canOperate, checkThreadAccess: whole,
      base: base + "thread/" + encodeURIComponent(thread) + "/" }} />;
  return <div className="codexSharedPane codexSentPane"><section className="codexSentList">
    <header className="codexSentHeader">
      <span className="codexSentMark"><Share2 size={21} aria-hidden="true" /></span>
      <div><h1>{grant.name}</h1><p>{toolLabels[grant.tool]} · {grant.ownerName} {tr("共享 ·")} {tr(shareRoleLabel[grant.role])}</p></div>
    </header>
    <div className="agentSharedProject">
      {!whole && <label><Monitor size={16} aria-hidden="true" />{tr("共享项目")}
        <select aria-label={tr("共享项目")} value={grant.id} onChange={e => select(e.target.value)}>
          {grants.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>}
      {canCreate && <button className="portalButton" type="button" onClick={() => setCreate(!create)}>
        <Plus size={16} aria-hidden="true" />{create ? tr("收起新会话") : tr("新建会话")}
      </button>}
    </div>
    {create && canCreate && <>
      {whole && <div className="agentSharedProject">
        {projectError ? <p role="alert">{projectError}</p> : !projects ? <p role="status">{tr("正在读取协作工作区…")}</p> :
          projects.length === 0 ? <p role="status">{tr("原主机暂无可操作的协作工作区。")}</p> :
          <label>{tr("新会话项目")}<select value={project} onChange={e => setProject(e.target.value)}>
            {projects.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
          </select></label>}
      </div>}
      {(!whole || projects?.some(row => row.id === project)) && <SharedComposer key={base} base={base} account={account}
        project={whole ? project : undefined} create onSent={id => select(grant.id, id)} />}
    </>}
    {whole && <div className="agentSharedProject">
      <button className="plainButton" type="button" aria-pressed={!archived} onClick={() => setArchived(false)}>{tr("会话")}</button>
      <button className="plainButton" type="button" aria-pressed={archived} onClick={() => setArchived(true)}>{tr("已归档")}</button>
    </div>}
    <SharedAgentThreadList key={base + archived} base={base} archived={archived} open={id => select(grant.id, id)} />
  </section></div>;
}

function SharedAgentThreadList({ base, archived, open }: { base: string; archived: boolean; open: (id: string) => void }) {
  const [threads, setThreads] = useState<Thread[]>();
  const [error, setError] = useState("");
  const [cursor, setCursor] = useState("");
  const [next, setNext] = useState("");
  const [attempt, setAttempt] = useState(0);
  useVisibleEffect(() => {
    const life = new AbortController();
    const query = archived ? "?" + new URLSearchParams({ archived: "1", ...(cursor ? { cursor } : {}) }) : "";
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const result = await api<{ threads: Thread[]; nextCursor?: string | null }>("threads" + query, undefined, base,
          AbortSignal.any([life.signal, AbortSignal.timeout(8000)]));
        if (life.signal.aborted) return;
        setThreads(rows => {
          if (!cursor || !rows) return result.threads;
          const known = new Set(rows.map(row => row.id));
          return [...rows, ...result.threads.filter(row => !known.has(row.id))];
        });
        setNext(result.nextCursor || ""); setError("");
      } catch (e) { if (!life.signal.aborted) setError(errorText(e)); }
      if (!archived && !life.signal.aborted) timer = setTimeout(refresh, 3000);
    }
    void refresh();
    return () => { life.abort(); clearTimeout(timer); };
  }, [archived, attempt, base, cursor]);
  return <>
    {error && <p role="alert">{error}</p>}
    {!threads && !error && <p className="muted" role="status">{tr("正在读取共享会话…")}</p>}
    {threads?.length ? <ul className="codexShareRows">{threads.map(row => <li key={row.id}>
      <button className="codexShareEntry" onClick={() => open(row.id)}>{row.title}</button>
    </li>)}</ul> : threads && !error && <p className="codexSentEmpty">{tr("暂无可查看的共享会话。")}</p>}
    {archived && error ? <button className="plainButton" type="button" onClick={() => {
      setError(""); setAttempt(old => old + 1);
    }}>{tr("重试")}</button> : next && <button className="plainButton" type="button" onClick={() => setCursor(next)} disabled={cursor === next}>{tr("加载更多")}</button>}
  </>;
}
