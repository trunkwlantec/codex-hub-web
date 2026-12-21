import { useMemo, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, FolderOpen, MessageSquare } from "lucide-react";
import { tr } from "./i18n.ts";
import { shareRoleLabel } from "../shared/collaboration";
import type { CodexAttention } from "../shared/codex-attention";
import { Modal } from "./Modal";
import { useShareLists, type ReceivedShare } from "./SharedCodex";
import { Workbench } from "./Workbench";
import { ThreadActivity, ChatNav, FolderHead, SidebarBrand, WorkspaceNav } from "./WorkbenchChrome";
import { forThreadShare, type LegacyGrant } from "./shared-thread";
import { Workspace } from "./workspace";

export function SharedInbox({ id, account, open }: {
  id: string; account: string; open: (id: string) => void;
}) {
  const { rows, error } = useShareLists();
  const [search, setSearch] = useState<string | null>(null);
  const [slim, setSlim] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const tree = useRef<HTMLDivElement>(null);
  const [activity, setActivity] = useState<{ id: string; running: boolean; attention?: CodexAttention | null }>();
  const groups = new Map<string, ReceivedShare[]>();
  for (const row of rows?.shares ?? []) {
    const group = groups.get(row.ownerName);
    if (group) group.push(row);
    else groups.set(row.ownerName, [row]);
  }
  const current = rows?.shares.find(row => row.id === id);
  useEffect(() => {
    tree.current?.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }, [current?.id, drawer, slim]);
  useEffect(() => {
    const mobile = matchMedia("(max-width: 760px)");
    const close = () => setDrawer(false);
    mobile.addEventListener("change", close);
    return () => mobile.removeEventListener("change", close);
  }, []);
  function select(next: string) {
    setDrawer(false);
    setSearch(null);
    open(next);
  }
  function toggle(owner: string) {
    setCollapsed(previous => {
      const next = new Set(previous);
      next.has(owner) ? next.delete(owner) : next.add(owner);
      return next;
    });
  }
  function listRow(row: ReceivedShare) {
    return <button key={row.id} className="listRow" onClick={() => select(row.id)}>
      <span className="rowGlyph"><MessageSquare size={17} /></span>
      <span><strong>{row.title}</strong><small>{row.ownerName}</small></span>
      <small>{tr(shareRoleLabel[row.role || "read"])}</small>
      <ChevronRight size={14} />
    </button>;
  }
  const navigation = <WorkspaceNav slim={slim} expand={() => setSlim(false)} home={() => select("")}
    menu={() => { setDrawer(true); setSlim(false); }} />;
  const status = error ? <p role="alert">{error}</p> : !rows ?
    <p className="muted" role="status">{tr("正在读取共享会话…")}</p> :
    !rows.shares.length ? <p className="muted">{tr("暂时没有共享给你的会话。")}</p> : null;
  const matches = search === null ? [] : rows?.shares.filter(row =>
    (row.ownerName + " " + row.title).toLowerCase().includes(search.trim().toLowerCase())) ?? [];

  return <div className="workspacePane">
    <div className={"shell shareInbox" + (drawer ? " drawerOpen" : "") + (slim ? " slim" : "")}>
      {drawer && <button aria-label={tr("收起导航")} className="scrim" onClick={() => setDrawer(false)} />}
      <aside className="sidebar" aria-label={tr("别人共享")}>
        <SidebarBrand search={() => setSearch("")} collapse={() => { setSlim(true); setDrawer(false); }} />
        <div className="tree" ref={tree}>
          <div className="caption">{tr("共享人")}</div>
          {status}
          {[...groups].map(([owner, shares]) => <section key={owner} className="folder" aria-label={owner}>
            <FolderHead label={owner} expanded={!collapsed.has(owner)} toggle={() => toggle(owner)} />
            {!collapsed.has(owner) && shares.map(row =>
              <ChatNav key={row.id} selected={row.id === id} open={() => select(row.id)} title={row.title}>
                {row.id === id && activity?.id === id && <ThreadActivity {...activity} />}
              </ChatNav>)}
          </section>)}
        </div>
      </aside>
      {id ? <SharedCodexConversation key={id} id={id} account={account} navigation={navigation}
          ownerName={current?.ownerName} onActivity={setActivity} drawer={drawer} back={() => select("")} /> : <main inert={drawer}>
          <div className="topbar">{navigation}<h1 className="chatTitle">{tr("别人共享")}</h1></div>
          <div className="content">
            <article className="home">
              <img className="heroIcon" src="/mark.svg?v=3" alt="Codex" />
              <h1>{tr("从哪里开始？")}</h1>
              {status}
              {[...groups].map(([owner, shares]) => <section key={owner}>
                <div className="sectionTitle"><FolderOpen />{owner}</div>
                <div className="list">{shares.map(listRow)}</div>
              </section>)}
            </article>
          </div>
      </main>}
      {search !== null && <Modal title={tr("搜索会话")} close={() => setSearch(null)}>
        <input autoFocus type="search" aria-label={tr("搜索共享人或会话")} placeholder={tr("搜索共享人或会话")}
          value={search} onChange={event => setSearch(event.target.value)} />
        <div className="searchResults">
          {matches.length ? matches.map(listRow) : <p className="muted">{tr("没有匹配的共享")}</p>}
        </div>
      </Modal>}
    </div>
  </div>;
}

export function SharedCodexConversation({ id, account, back, agent, navigation, ownerName, onActivity, drawer }: {
  onActivity?: (activity: { id:string; running:boolean; attention?:CodexAttention | null }) => void;
  navigation?: ReactNode; ownerName?:string; drawer?:boolean;
  id:string; account:string; back:() => void; agent?:LegacyGrant;
}) {
  const workspace = useMemo(() => forThreadShare(account,id,agent),
    [account,id,agent?.base,agent?.canOperate,agent?.checkThreadAccess,agent?.role]);
  return <Workspace.Provider value={workspace}>
    <Workbench single={{ id, ownerName, drawer, onActivity, legacy:!!agent,
      navigation:navigation ?? <button aria-label={tr("返回共享的 Codex")} className="icon" onClick={back}><ArrowLeft size={19} /></button> }} />
  </Workspace.Provider>;
}
