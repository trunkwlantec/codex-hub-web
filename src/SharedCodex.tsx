import { tr, locale } from "./i18n.ts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useVisibleEffect } from "./foreground";
import { ArrowLeft, ArrowUpRight, CircleAlert, CircleCheck, Eye, MessageSquare, Monitor, Search, Send, Share2, UserPlus, UsersRound } from "lucide-react";
import { api, type Item, type Turn } from "./api";
import { Modal } from "./Modal";
import { ConversationTurn } from "./ConversationTurn";
import { ConversationViewport } from "./ConversationHistory";
import { Workspace } from "./workspace";
import { fullAgentScope, shareRoleLabel, wholeAgentScope, type ShareRole } from "../shared/collaboration";
import { toolIcons, toolLabels, type ToolId } from "../shared/tools";
import { SharedComposer } from "./SharedComposer";
import { CodexAttentionNotice } from "./CodexAttention";
import { codexThreadRunning, type CodexAttention } from "../shared/codex-attention";
import "./shared-codex.css";

type Recipient = { id: string; name: string; role?: ShareRole; writeMode?: "scoped" | "thread" };
type ReceivedShare = { id: string; title: string; ownerName: string; role?: ShareRole };
type SentShare = Recipient & { device: string; deviceName: string; thread: string; title: string; created: number };
export type SentAgent = Recipient & { device: string; deviceName: string; tool: ToolId; label: string; project: string };
type SentGrant = SentShare | SentAgent;
export type SentShareCategory = "agents" | "sessions";
type ShareLists = { shares: ReceivedShare[]; outgoing: SentShare[]; outgoingAgents: SentAgent[] };
type SharedPage = {
  title: string; turns: Turn[]; nextCursor: string | null; latest?: string | null;
  incremental?: boolean; historyUnavailable?: boolean; attention?: CodexAttention | null;
};
type ItemPage = { items: Item[]; nextItemCursor?: string | null };
const ownerPath = (device: string, thread: string) =>
  "codex-shares/" + encodeURIComponent(device) + "/" + encodeURIComponent(thread);
const errorText = (e: unknown) => e instanceof Error ? e.message : tr("请求失败");
const statusCode = (e: unknown) => (e as { status?: number })?.status;
type ShareAccess = { role: ShareRole; canOperate: boolean; attention?: CodexAttention | null };
const threadWrite = { writeMode: "thread" };
const threadWriteNotice = () => tr("接收者可以在此会话发送消息和上传附件。Codex 按原会话的工作区和审批设置执行。");

function revoke(device: string, thread: string, id: string) {
  return api(ownerPath(device, thread) + "/" + encodeURIComponent(id) + "/revoke", {});
}
export function ShareCodexDialog({ device, thread, close }: { device: string; thread: string; close: () => void }) {
  const [recipients, setRecipients] = useState<Recipient[] | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState<ShareRole>("read");
  const [canOperate, setCanOperate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const path = ownerPath(device, thread);
  useEffect(() => {
    const request = new AbortController();
    api<{ recipients: Recipient[] }>(path, undefined, "/api/", request.signal)
      .then(result => setRecipients(result.recipients))
      .catch(e => { if (!request.signal.aborted) setError(errorText(e)); });
    api<{ canOperate: boolean }>(path + "/access?writeMode=thread", undefined, "/api/", request.signal)
      .then(result => setCanOperate(result.canOperate)).catch(() => {});
    return () => request.abort();
  }, [path]);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const recipient = await api<Recipient>(path, { username: name.trim(), role, ...threadWrite });
      setRecipients(rows => [...(rows ?? []), { ...recipient, writeMode: "thread" }]);
      setMessage(tr("已共享给 ") + recipient.name);
      setName("");
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  async function access(recipient: Recipient, next: ShareRole) {
    if (busy || (next === "operate" && !window.confirm(threadWriteNotice()))) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await api(path + "/" + recipient.id + "/role", { role: next, ...threadWrite });
      setRecipients(rows => rows?.map(row => row.id === recipient.id ? { ...row, role: next,
        writeMode: next === "operate" ? "thread" : row.writeMode } : row) ?? []);
      setMessage(tr("已更新 ") + recipient.name + tr(" 的权限"));
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  async function remove(recipient: Recipient) {
    if (busy || !window.confirm(tr("取消共享给 {0}？", recipient.name))) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await revoke(device, thread, recipient.id);
      setRecipients(rows => rows?.filter(row => row.id !== recipient.id) ?? []);
      setMessage(tr("已取消共享"));
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  return <Modal title={tr("共享会话")} titleIcon={<span className="codexShareMark"><Share2 size={19} aria-hidden="true" /></span>}
    close={close} className="codexShareDialog">
    <p className="codexShareAccess"><Eye size={16} aria-hidden="true" />
      <span>{tr("接收者从「别人共享」打开会话。可操作权限包含发送消息和上传附件。")}</span>
    </p>
    <form className="codexShareForm" onSubmit={submit}>
      <label htmlFor="share-username">{tr("对方的用户名")}</label>
      <div className="codexShareFields">
        <input id="share-username" maxLength={48} value={name} onChange={e => setName(e.target.value)}
          autoComplete="off" autoCapitalize="none" spellCheck={false} required />
        <button className="solid codexShareSubmit" disabled={busy || !recipients || !name.trim()}>
          <UserPlus size={16} aria-hidden="true" /> {tr("共享")}
        </button>
      </div>
      <label htmlFor="share-role">{tr("权限")}</label>
      <select id="share-role" value={role} onChange={e => setRole(e.target.value as ShareRole)}>
        <option value="read">{tr("只读")}</option><option value="operate" disabled={!canOperate}>{tr("可操作")}</option>
      </select>
      {!canOperate && <small className="muted">{tr("原智能体在线且会话可续聊时，可以授予操作权限。")}</small>}
      {role === "operate" && <small className="muted">{threadWriteNotice()}</small>}
    </form>
    {error && <p className="codexShareFeedback" role="alert"><CircleAlert size={16} aria-hidden="true" />{error}</p>}
    {message && <p className="codexShareFeedback" role="status"><CircleCheck size={16} aria-hidden="true" />{message}</p>}
    <div className="codexShareRecipients">
      <h3>{tr("已共享给")} {recipients && <span>{recipients.length} {tr("人")}</span>}</h3>
      {recipients?.length ? <ul className="codexShareRows">{recipients.map(person =>
        <li key={person.id}>
          <span className="codexShareAvatar" aria-hidden="true">{Array.from(person.name)[0]?.toUpperCase()}</span>
          <span className="codexShareRecipientName">{person.name}{person.role === "operate" && person.writeMode === "scoped" && <small>{tr("隔离操作")}</small>}</span>
          <select aria-label={person.name + tr(" 的权限")} value={person.role || "read"} disabled={busy}
            onChange={e => void access(person, e.target.value as ShareRole)}>
            <option value="read">{tr("只读")}</option><option value="operate" disabled={!canOperate}>{tr("可操作")}</option>
          </select>
          <button type="button" disabled={busy} onClick={() => void remove(person)}>{tr("取消共享")}</button>
        </li>
      )}</ul> : <p className="codexShareEmpty"><UsersRound size={17} aria-hidden="true" />
        {recipients ? tr("尚未共享") : error ? tr("暂时无法读取名单") : tr("正在读取名单…")}
      </p>}
    </div>
  </Modal>;
}

function useShareLists(refreshKey = 0) {
  const [rows, setRows] = useState<ShareLists | null>(null);
  const [error, setError] = useState("");
  const revision = useRef(0);
  useVisibleEffect(() => {
    const life = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const seq = revision.current;
      try {
        const page = await api<ShareLists>("shared-codex", undefined, "/api/",
          AbortSignal.any([life.signal, AbortSignal.timeout(8000)]));
        if (!life.signal.aborted && seq === revision.current) { setRows(page); setError(""); }
      } catch (e) { if (!life.signal.aborted && seq === revision.current) setError(errorText(e)); }
      if (!life.signal.aborted) timer = setTimeout(refresh, 5000);
    }
    void refresh();
    return () => { life.abort(); clearTimeout(timer); };
  }, [refreshKey]);
  function removeOutgoing(grant: SentGrant) {
    revision.current++;
    setRows(old => old && ("thread" in grant ? { ...old, outgoing: old.outgoing.filter(item => item.id !== grant.id) } :
      { ...old, outgoingAgents: (old.outgoingAgents ?? []).filter(item => item.id !== grant.id) }));
  }
  function changeOutgoingRole(id: string, role: ShareRole) {
    revision.current++;
    setRows(old => old && { ...old, outgoing: old.outgoing.map(item => item.id === id ? { ...item, role,
      writeMode: role === "operate" ? "thread" : item.writeMode } : item) });
  }
  return { rows, error, removeOutgoing, changeOutgoingRole };
}

export function SharedCodexList({ open }: { open: (id: string) => void }) {
  const { rows, error } = useShareLists();
  return <div className="codexSharedPane"><section className="codexSharedList">
    <h1>{tr("别人共享")}</h1>
    {error && <p role="alert">{error}</p>}
    {!rows ? !error && <p className="muted">{tr("正在读取共享会话…")}</p> : <>
      {rows.shares.length ? <ul className="codexShareRows">{rows.shares.map(row =>
        <li key={row.id}><button className="codexShareEntry" onClick={() => open(row.id)}>
          <strong>{row.title}</strong><small>{row.ownerName} · {tr(shareRoleLabel[row.role || "read"])}</small>
        </button></li>
      )}</ul> : <p className="muted">{tr("暂时没有共享给你的会话。")}</p>}
    </>}
  </section></div>;
}

function groupShares(rows: SentGrant[]) {
  const groups = new Map<string, { key: string; item: SentGrant; recipients: SentGrant[] }>();
  for (const row of rows) {
    const key = row.device + "/" + ("thread" in row ? row.thread : row.tool);
    const group = groups.get(key);
    if (group) group.recipients.push(row);
    else groups.set(key, { key, item: row, recipients: [row] });
  }
  return [...groups.values()];
}

const shareDate = () => new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" });
const grantTitle = (row: SentGrant) => "thread" in row ? row.title : row.deviceName;

export function SentShares({ category, selectCategory, search, setSearch, open, manageAgent, refreshKey }: {
  category: SentShareCategory; selectCategory: (category: SentShareCategory) => void;
  search: string; setSearch: (value: string) => void;
  open: (device: string, tool: ToolId, thread?: string) => void;
  manageAgent: (agent: SentAgent) => void; refreshKey: number;
}) {
  const { rows, error, removeOutgoing, changeOutgoingRole } = useShareLists(refreshKey);
  const [pending, setPending] = useState<SentGrant | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [message, setMessage] = useState("");
  const [roleError, setRoleError] = useState("");
  const agents = category === "agents";
  const agentGroups = groupShares(rows?.outgoingAgents ?? []);
  const sessionGroups = groupShares(rows?.outgoing ?? []);
  const groups = agents ? agentGroups : sessionGroups;
  const query = search.trim().toLocaleLowerCase();
  const visible = groups.filter(({ item, recipients }) =>
    [grantTitle(item), item.deviceName, "tool" in item ? toolLabels[item.tool] : "Codex", ...recipients.map(row => row.name)]
      .some(value => value?.toLocaleLowerCase().includes(query)));

  async function updateRole(row: SentShare, role: ShareRole) {
    if (busy || (role === "operate" && !window.confirm(threadWriteNotice()))) return;
    setBusy(true); setRoleError(""); setMessage("");
    try {
      await api(ownerPath(row.device, row.thread) + "/" + row.id + "/role", { role, ...threadWrite });
      changeOutgoingRole(row.id, role);
      setMessage(tr("已更新 ") + row.name + tr(" 的权限"));
    } catch (e) { setRoleError(errorText(e)); }
    finally { setBusy(false); }
  }
  async function confirmRevoke() {
    if (busy || !pending) return;
    setBusy(true); setFailure("");
    try {
      if ("thread" in pending) await revoke(pending.device, pending.thread, pending.id);
      else await api("devices/" + pending.device + "/collaboration/grants/" + pending.id + "/revoke?tool=" + pending.tool, {});
      removeOutgoing(pending);
      setMessage(tr("已取消共享给 ") + pending.name);
      setPending(null);
    } catch (e) {
      if (statusCode(e) === 404) {
        removeOutgoing(pending);
        setMessage(tr("该共享已取消"));
        setPending(null);
      } else setFailure(errorText(e));
    } finally { setBusy(false); }
  }

  return <div className="codexSharedPane codexSentPane"><section className="codexSentList" aria-labelledby="sent-share-title">
    <header className="codexSentHeader">
      <span className="codexSentMark"><Send size={21} aria-hidden="true" /></span>
      <div>
        <h1 id="sent-share-title">{tr("我共享的")}</h1>
      </div>
      {rows && (groups.length > 0 || search) && <label className="codexSentSearch">
        <Search size={17} aria-hidden="true" />
        <input type="search" aria-label={agents ? tr("搜索已共享智能体") : tr("搜索已共享会话")}
          placeholder={agents ? tr("搜索智能体、工具或接收者") : tr("搜索会话、智能体或接收者")} value={search}
          onChange={e => setSearch(e.target.value)} />
      </label>}
    </header>
    <div className="sentShareCategories" role="group" aria-label={tr("共享类型")}>
      <button type="button" aria-pressed={agents} disabled={busy} onClick={() => { selectCategory("agents"); setMessage(""); setRoleError(""); }}>
        <Monitor size={16} aria-hidden="true" />{tr("智能体")}{rows && <span aria-hidden="true">{agentGroups.length}</span>}
      </button>
      <button type="button" aria-pressed={!agents} disabled={busy} onClick={() => { selectCategory("sessions"); setMessage(""); setRoleError(""); }}>
        <MessageSquare size={16} aria-hidden="true" />{tr("会话")}{rows && <span aria-hidden="true">{sessionGroups.length}</span>}
      </button>
    </div>
    {message && <p className="codexSentNotice" role="status"><CircleCheck size={16} aria-hidden="true" />{message}</p>}
    {(error || roleError) && <p className="codexSentNotice" role="alert"><CircleAlert size={16} aria-hidden="true" />{roleError || error}</p>}
    {!rows ? !error && <p className="codexSentEmpty" role="status">{tr("正在读取共享记录…")}</p> : !groups.length ?
      <div className="codexSentEmpty">
        <Share2 size={24} aria-hidden="true" />
        <strong>{agents ? tr("还没有共享过智能体") : tr("还没有共享过会话")}</strong>
        <span>{agents ? tr("选中智能体，在「设置」中选择「共享智能体」。") : tr("打开 Codex 会话，在「会话操作」中选择「共享会话」。")}</span>
      </div> : !visible.length ?
        <div className="codexSentEmpty">
          <strong>{tr("没有匹配的共享")}</strong>
          <button type="button" onClick={() => setSearch("")}>{tr("清除搜索")}</button>
        </div> :
        <ul className="codexSentCards">{visible.map(({ key, item, recipients }) => <li key={key}>
          <div className="codexSentCardHead">
            <div>
              <h2>{grantTitle(item)}</h2>
              {"thread" in item ? <p><Monitor size={14} aria-hidden="true" />{item.deviceName}</p> :
                <p><img className="deviceToolIcon" data-tool={item.tool} src={toolIcons[item.tool]} alt="" />{toolLabels[item.tool]}</p>}
            </div>
            <div className="codexSentCardActions">
              {"tool" in item && <button type="button" className="codexSentOpen" disabled={busy} onClick={() => manageAgent(item)}>{tr("管理授权")}</button>}
              <button type="button" className="codexSentOpen" onClick={() => "thread" in item ?
                open(item.device, "codex", item.thread) : open(item.device, item.tool)}>
                {"thread" in item ? tr("打开原会话") : tr("打开智能体")}<ArrowUpRight size={15} aria-hidden="true" />
              </button>
            </div>
          </div>
          <ul className="codexSentRecipients" aria-label={tr("接收者")}>{recipients.map(row => <li key={row.id}>
            <span className="codexSentRecipientName">{row.name}{"thread" in row && row.role === "operate" && row.writeMode === "scoped" &&
              <small className="muted"> {tr("· 隔离操作")}</small>}</span>
            {"thread" in row ? <time dateTime={new Date(row.created).toISOString()}>{shareDate().format(row.created)}</time> :
              <span className="sentAgentRole">{row.project === fullAgentScope ? tr("完整工作台权限") :
                (row.project === wholeAgentScope ? "" : row.label + " · ") + tr(shareRoleLabel[row.role || "read"])}</span>}
            <div className="codexShareRowActions">
              {"thread" in row && <select aria-label={row.name + tr(" 的权限")} value={row.role || "read"} disabled={busy}
                onChange={e => void updateRole(row, e.target.value as ShareRole)}>
                <option value="read">{tr("只读")}</option><option value="operate">{tr("可操作")}</option>
              </select>}
              <button type="button" disabled={busy} aria-label={tr("取消共享给 ") + row.name}
                onClick={() => { setPending(row); setFailure(""); setMessage(""); }}>{tr("取消共享")}</button>
            </div>
          </li>)}</ul>
        </li>)}</ul>}
    {pending && <Modal title={tr("取消共享")} className="codexSentConfirm" close={() => { if (!busy) setPending(null); }}>
      <p>{tr("取消 {0} 对「{1}」的这条共享授权？", pending.name, grantTitle(pending))}</p>
      {failure && <p className="codexShareFeedback" role="alert">{failure}</p>}
      <div className="codexSentConfirmActions">
        <button type="button" disabled={busy} onClick={() => setPending(null)}>{tr("保留共享")}</button>
        <button type="button" className="solid destructive" disabled={busy} onClick={() => void confirmRevoke()}>
          {busy ? tr("正在取消…") : tr("确认取消")}
        </button>
      </div>
    </Modal>}
  </section></div>;
}

export function SharedCodexConversation({ id, account, back, agent }: {
  id: string; account: string; back: () => void; agent?: ShareAccess & { base: string; checkThreadAccess?: boolean };
}) {
  const base = agent?.base || "/api/shared-codex/" + encodeURIComponent(id) + "/";
  const [access, setAccess] = useState<ShareAccess & { attentionTurn?: string }>({ role: "read", canOperate: false });
  const checkAccess = !agent || !!agent.checkThreadAccess;
  const permissions = checkAccess ? access : agent!;
  const [page, setPage] = useState<SharedPage | null>(null);
  const legacyAttentionTurn = useRef<string | undefined>(undefined);
  const head = page?.turns[0];
  legacyAttentionTurn.current = !agent && page && page.attention === undefined && codexThreadRunning(head) ? head?.id : undefined;
  const attention = page?.attention === undefined ?
    (legacyAttentionTurn.current && access.attentionTurn === legacyAttentionTurn.current ? access.attention : null) : page.attention;
  const [error, setError] = useState("");
  const [revoked, setRevoked] = useState(false);
  const [loading, setLoading] = useState(false);
  const stopped = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  function finish() {
    stopped.current = true;
    setRevoked(true);
    setError("");
    setPage(null);
  }
  useVisibleEffect(() => {
    if (!checkAccess) return;
    const life = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refreshAccess() {
      const attentionTurn = legacyAttentionTurn.current;
      try {
        const result = await api<ShareAccess>("access" + (attentionTurn ? "?checkInput=1" : ""), undefined, base,
          AbortSignal.any([life.signal, AbortSignal.timeout(8000)]));
        if (!life.signal.aborted) setAccess({ ...result, attentionTurn });
      } catch (e) {
        if (life.signal.aborted) return;
        if ([401, 404].includes(statusCode(e) ?? 0)) { finish(); return; }
        setAccess(old => ({ ...old, canOperate: false, attention: null }));
      }
      if (!life.signal.aborted) timer = setTimeout(refreshAccess, 2500);
    }
    void refreshAccess();
    return () => { life.abort(); clearTimeout(timer); };
  }, [base, checkAccess]);
  useVisibleEffect(() => {
    const life = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let latest: string | null | undefined;
    async function refresh() {
      if (stopped.current) return;
      try {
        const next = await api<SharedPage>("history" + (latest ? "?latest=" + encodeURIComponent(latest) : ""), undefined, base,
          AbortSignal.any([life.signal, AbortSignal.timeout(10_000)]));
        if (life.signal.aborted || stopped.current) return;
        latest = next.latest;
        setError("");
        setPage(old => {
          if (!old) return next;
          const recent = new Set(next.turns.map(t => t.id));
          const overlap = old.turns.findIndex(t => recent.has(t.id));
          if (overlap < 0) return next;
          const older = old.turns.slice(overlap).filter(t => !recent.has(t.id));
          const turns = next.turns.map(t => {
            const last = old.turns.find(previous => previous.id === t.id);
            const first = last?.items.findIndex(item => item.id === t.items[0]?.id) ?? -1;
            return last && first >= 0 && t.nextItemCursor ? {
              ...t, items: [...last.items.slice(0, first), ...t.items], nextItemCursor: last.nextItemCursor,
            } : t;
          });
          return { ...next, turns: [...turns, ...older], nextCursor: next.incremental || older.length ? old.nextCursor : next.nextCursor };
        });
      } catch (e) {
        if (life.signal.aborted || stopped.current) return;
        if ([401, 404].includes(statusCode(e) ?? 0)) { finish(); return; }
        if (statusCode(e) === 409) latest = null;
        setError(errorText(e));
      }
      timer = setTimeout(refresh, 3000);
    }
    void refresh();
    return () => { life.abort(); clearTimeout(timer); };
  }, [base]);
  useEffect(() => {
    if (stick.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [page]);
  async function older(cursor: string, turn?: string) {
    if (loading || stopped.current) return;
    setLoading(true);
    stick.current = false;
    try {
      const data = await api<SharedPage | ItemPage>("history?" + (turn ? "itemCursor=" : "cursor=") +
        encodeURIComponent(cursor), undefined, base, AbortSignal.timeout(10_000));
      if (stopped.current) return;
      setPage(old => {
        if (!old) return old;
        if ("items" in data) return { ...old, turns: old.turns.map(t => t.id === turn && t.nextItemCursor === cursor ? {
          ...t, items: [...new Map([...data.items, ...t.items].map(item => [item.id, item])).values()],
          nextItemCursor: data.nextItemCursor ?? undefined,
        } : t) };
        if (cursor !== old.nextCursor) return old;
        const known = new Set(old.turns.map(t => t.id));
        return { ...old, turns: [...old.turns, ...data.turns.filter(t => !known.has(t.id))], nextCursor: data.nextCursor };
      });
    } catch (e) {
      if ([401, 404].includes(statusCode(e) ?? 0)) finish();
      else setError(errorText(e));
    } finally { setLoading(false); }
  }
  return <section aria-label={tr("共享会话")} className="codexSharedConversation">
    <header>
      <button aria-label={agent ? tr("返回共享智能体") : tr("返回别人共享")} className="icon" onClick={back}><ArrowLeft size={19} /></button>
      <h1>{page?.title || tr("共享会话")}</h1><span>{tr(shareRoleLabel[(agent || access).role])}</span>
    </header>
    {!revoked && attention && <CodexAttentionNotice kind={attention} shared />}
    <ConversationViewport thread={revoked ? null : id} scroll={scroll} stick={stick}>
      <article className="conversation">
        {revoked ? <p role="status">{tr("共享已取消或不存在。")}</p> : <>
          {error && <p role="alert">{error}</p>}
          {page?.nextCursor && <button className="subtle" disabled={loading}
            onClick={() => void older(page.nextCursor!)}>{tr("加载更早对话")}</button>}
          {!page && !error && <p className="muted">{tr("正在读取共享会话…")}</p>}
          {page?.historyUnavailable ? <p className="muted">{tr("原智能体的会话历史暂不可用。")}</p> :
            page && page.turns.length === 0 && <p className="muted">{tr("这个会话还没有消息。")}</p>}
          <Workspace.Provider value={{ base, api, prefix: "", device: "", label: tr("共享会话") }}>
            {page?.turns.slice().reverse().map(turn => <div key={turn.id}>
              {turn.nextItemCursor && <button className="subtle" disabled={loading}
                onClick={() => void older(turn.nextItemCursor!, turn.id)}>{tr("读取本轮较早消息")}</button>}
              <ConversationTurn turn={turn} threadId={id} />
            </div>)}
          </Workspace.Provider>
        </>}
      </article>
    </ConversationViewport>
    {!revoked && page && !page.historyUnavailable && permissions.role === "operate" &&
      (permissions.canOperate ? <SharedComposer key={base} account={account} base={base}
        blocked={page.turns.some(turn => turn.status === "inProgress")} /> :
        <p className="sharedComposerUnavailable" role="status">{tr("智能体暂时无法接收协作消息。已输入的草稿会保留。")}</p>)}
  </section>;
}
