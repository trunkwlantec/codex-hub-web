import { LanguageSwitch } from "./LanguageSwitch";
import { tr, locale, useLanguage } from "./i18n.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Plus,
  Settings,
  Laptop,
  MonitorOff,
  Network,
  Maximize,
  Minimize,
  Inbox,
  Send,
  ListOrdered,
  Globe,
  Pencil,
  Bell,
  Share2,
} from "lucide-react";
import { retryConnection, useConnectionPhase, whileVisible } from "./foreground";
import { Workbench } from "./Workbench";
import { discardOriginals } from "./draftOriginal";
import { UserManagement } from "./UserManagement";
import { ChangePasswordDialog } from "./ChangePasswordDialog";
import { SettingsMenu } from "./SettingsMenu";
import { PushSettingsDialog, usePushFocus } from "./PushSettings";
import { TabOrderDialog, sortTabs, type PortalTab } from "./TabOrderDialog";
import { WebsiteDialog, WebsitePane, type Website } from "./WebsiteTab";
import { ManageAgentShare, SharedAgentPanel, type IncomingAgentGrant } from "./SharedAgent";
import { Modal } from "./Modal";
import { api, isConnectionError } from "./api";
import { ClientDownloads, PairingPanel } from "./PairingPanel";
import { forDevice, Workspace } from "./workspace";
import { SentShares, type SentAgent, type SentShareCategory } from "./SharedCodex";
import { SharedInbox } from "./SharedInbox";
import { fullAgentScope } from "../shared/collaboration";
import { isToolId, toolIcons, toolLabels, type ToolId } from "../shared/tools";
import "./portal.css";

interface User {
  id: string;
  name: string;
  admin: number;
}
interface Device {
  id: string;
  name: string;
  connected: boolean;
  ready: boolean;
  upgradeRequired?: boolean;
  clientVersion?: string | null;
  updateAvailable?: boolean;
  lastSeen: number;
  tools: ToolId[];
  toolReady?: Partial<Record<ToolId, boolean>>;
}
type Dialog = "" | "add" | "settings" | "notifications" | "password" | "device" | "revoke" | "tab-order" | "agent-share" | "website-add" | "website-edit";
const currentToolInUrl = (): ToolId => {
  const value = new URLSearchParams(location.search).get("tool");
  return isToolId(value) ? value : "codex";
};
const toolReady = (d: Device, tool: ToolId) => d.toolReady?.[tool] ?? (tool === "codex" && d.ready);
const toolKey = (device: string, tool: ToolId) => device + ":" + tool;
const deviceState = (d: Device, tool: ToolId) =>
  d.upgradeRequired ? tr("接入包需要升级") : !d.connected ? tr("Codex 离线") : toolReady(d, tool) ? tr("在线") : toolLabels[tool] + tr(" 未就绪");
function tabState(d: Device, tool: ToolId, unstable: boolean) {
  if (d.upgradeRequired) return { tone: "waiting", label: tr("需升级") };
  if (!d.connected) return { tone: "offline", label: tr("离线") };
  if (unstable) return { tone: "waiting", label: tr("重连中") };
  return toolReady(d, tool) ? { tone: "ready", label: tr("在线") } : { tone: "waiting", label: tr("未就绪") };
}
const reason = (e: unknown) => (e instanceof Error ? e.message : tr("请求失败"));
function Credentials({
  submit,
}: {
  submit: (name: string, password: string) => Promise<void>;
}) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <form
      className="portalForm"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const values = new FormData(e.currentTarget);
        setBusy(true);
        setError("");
        try {
          await submit(
            String(values.get("name")),
            String(values.get("password")),
          );
        } catch (e) {
          setError(reason(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      {location.protocol === "http:" && !window.isSecureContext && (
        <p className="httpWarning" role="note">
          {tr("HTTP 未加密，密码和会话可能被读取。仅在可信网络登录，建议使用 HTTPS。")}
        </p>
      )}
      <label>
        {tr("账号")}
        <input
          name="name"
          autoFocus
          required
          maxLength={48}
          autoComplete="username"
        />
      </label>
      <label>
        {tr("密码")}
        <input
          name="password"
          type="password"
          required
          minLength={1}
          maxLength={256}
          autoComplete="current-password"
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button className="portalButton" disabled={busy}>
        {tr("登录")}
      </button>
    </form>
  );
}
function Portal() {
  useLanguage();
  const [account, setAccount] = useState<User | null | undefined>();
  const [failure, setFailure] = useState("");
  const check = () =>
    api<User>("session")
      .then(setAccount)
      .catch((e) => {
        if (e.status === 401) setAccount(null);
        else setFailure(reason(e));
      });
  useEffect(() => {
    void check();
  }, []);
  if (account?.admin)
    return <UserManagement user={account} exit={() => setAccount(null)} />;
  if (account)
    return (
      <Dashboard
        key={account.id}
        user={account}
        exit={() => setAccount(null)}
      />
    );
  return (
    <div className="portalLanding">
      <LanguageSwitch />
      <div className="loginPanel">
        <div className="loginBrand">
          <img src="/mark.svg?v=3" alt="" width="44" height="44" />
          <h1>Codex Hub</h1>
        </div>
        {account === null ? (
          <Credentials
            submit={async (name, password) =>
              setAccount(await api("login", { name, password }))
            }
          />
        ) : (
          <p role="status">
            {failure || tr("正在连接…")}{" "}
            {failure && <button onClick={() => void check()}>{tr("重试")}</button>}
          </p>
        )}
      </div>
    </div>
  );
}
type PortalPanel = { kind: "website"; id: string } | { kind: "incoming"; id: string } | { kind: "sent"; category: SentShareCategory } |
  { kind: "agent"; device: string; tool: ToolId; grant: string; thread: string; project?: string };
const sharedTabKey = (device: string, tool: ToolId) => "shared:" + device;
function panelFromUrl(params = new URLSearchParams(location.search)): PortalPanel | null {
  const website = params.get("website");
  if (website) return { kind: "website", id: website };
  const id = params.get("shared");
  if (id !== null) return { kind: "incoming", id };
  const device = params.get("sharedAgent");
  const tool = params.get("tool");
  if (device) return { kind: "agent", device, tool: isToolId(tool) ? tool : "codex",
    grant: params.get("grant") || "", thread: params.get("thread") || "" };
  return params.get("shares") === "sent" ? { kind: "sent", category: params.get("category") === "sessions" ? "sessions" : "agents" } : null;
}

type DashboardTab = PortalTab & (
  { device: Device; deviceTool: ToolId } | { shared: true; grant: IncomingAgentGrant } | { website: Website } | { inbox: true }
);
function dashboardTabs(devices: Device[], incomingAgents: IncomingAgentGrant[] | null, websites: Website[], order: string[]) {
  const sharedDevices = new Map((incomingAgents || []).map(grant => [sharedTabKey(grant.device, grant.tool), grant]));
  return sortTabs<DashboardTab>(
    [...devices.flatMap(device => device.tools.filter(isToolId).map(deviceTool => ({
      key: toolKey(device.id, deviceTool), label: device.name, icon: toolIcons[deviceTool], tool: toolLabels[deviceTool], device, deviceTool,
    }))), ...[...sharedDevices].map(([key, grant]) => ({
      key, label: grant.name, icon: toolIcons[grant.tool], tool: toolLabels[grant.tool], shared: true as const, grant,
    })), ...websites.map(website => ({
      key: "web:" + website.id, label: website.title, tool: tr("网址"), website,
    })), { key: "inbox", label: tr("别人共享"), tool: tr("会话"), inbox: true }], order);
}

function Dashboard({ user, exit }: { user: User; exit: () => void }) {
  usePushFocus(user.id);
  const [fullscreen, setFullscreen] = useState(() => Boolean(document.fullscreenElement));
  const fullscreenLabel = fullscreen ? tr("退出全屏") : tr("全屏");
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [incomingAgents, setIncomingAgents] = useState<IncomingAgentGrant[] | null>(null);
  const [hiddenTabs, setHiddenTabs] = useState<string[]>([]);
  const [tabOrder, setTabOrder] = useState<string[]>([]);
  const [websites, setWebsites] = useState<Website[]>([]);
  const tabBar = useRef<HTMLElement>(null);
  const [latestVersion, setLatestVersion] = useState("");
  const [serviceUnstable, setServiceUnstable] = useState(!navigator.onLine);
  const [unstableDevice, setUnstableDevice] = useState<string | null>(null);
  const [selected, setSelected] = useState(() =>
    panelFromUrl() ? null : new URLSearchParams(location.search).get("device"),
  );
  const [tool, setTool] = useState(currentToolInUrl);
  const [panel, setPanel] = useState(() => panelFromUrl());
  const lastIncoming = useRef("");
  useEffect(() => {
    if (panel?.kind === "incoming") lastIncoming.current = panel.id;
  }, [panel]);
  const [sentSearch, setSentSearch] = useState({ agents: "", sessions: "" });
  const [sentAgent, setSentAgent] = useState<SentAgent | null>(null);
  const [sentRevision, setSentRevision] = useState(0);
  const [dialog, setDialog] = useState<Dialog>(""),
    [error, setError] = useState("");
  const [code, setCode] = useState<{ code: string; expires: number } | null>(
    null,
  );
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const syncFullscreen = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", syncFullscreen);
    return () => document.removeEventListener("fullscreenchange", syncFullscreen);
  }, []);
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setError(tr("无法切换全屏，请试试 Chrome 的 F11 快捷键。"));
    }
  }
  const alive = useRef(true),
    revision = useRef(0),
    exitRef = useRef(exit);
  const current = devices?.find((d) => d.id === selected);
  const currentKey = current ? toolKey(current.id, tool) : null;
  const site = panel?.kind === "website" ? websites.find(item => item.id === panel.id) : undefined;
  const agentGrants = panel?.kind === "agent" ? (incomingAgents || []).filter(grant =>
    grant.device === panel.device && grant.tool === panel.tool) : [];
  const activeGrant = panel?.kind === "agent" ? (panel.grant ? agentGrants.find(grant => grant.id === panel.grant) :
    agentGrants.find(grant => grant.project === fullAgentScope) ?? agentGrants[0]) : undefined;
  const fullGrant = activeGrant?.project === fullAgentScope ? activeGrant : undefined;
  const fullKey = fullGrant ? sharedTabKey(fullGrant.device, fullGrant.tool) : null;
  const tabs = devices ? dashboardTabs(devices, incomingAgents, websites, tabOrder) : [];
  const visibleTabs = tabs.filter(tab => !hiddenTabs.includes(tab.key));
  const activeTabKey = panel?.kind === "incoming" ? "inbox" :
    panel?.kind === "agent" ? sharedTabKey(panel.device, panel.tool) : site ? "web:" + site.id : currentKey;
  useEffect(() => {
    tabBar.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [panel?.kind, site?.id, currentKey, fullKey, visibleTabs.length, tabOrder.join(","), hiddenTabs.join(","), fullscreen]);
  const phase = useConnectionPhase(serviceUnstable ||
    Boolean(current?.connected && !current.upgradeRequired && unstableDevice === currentKey) ||
    Boolean(fullGrant?.connected && unstableDevice === fullKey));
  const reconnecting = phase !== "quiet";
  const ctx = useMemo(() => (current ? {
    ...forDevice(user.id, current.id, current.name, tool),
    onConnectionChange(unstable: boolean) {
      setUnstableDevice(previous => unstable ? currentKey : previous === currentKey ? null : previous);
    },
  } : null), [user.id, current?.id, current?.name, currentKey, tool]);
  const sharedCtx = useMemo(() => fullGrant ? {
    ...forDevice(user.id, fullGrant.device, fullGrant.name, fullGrant.tool, fullGrant.id),
    onConnectionChange(unstable: boolean) {
      setUnstableDevice(previous => unstable ? fullKey : previous === fullKey ? null : previous);
    },
  } : null, [user.id, fullGrant?.device, fullGrant?.name, fullGrant?.tool, fullGrant?.id, fullKey]);
  const workspace = sharedCtx ?? ctx;
  const choose = useCallback(
    (id: string, nextTool: ToolId, { replace = false, thread }: { replace?: boolean; thread?: string } = {}) => {
      const url = new URL(location.href);
      const old = url.searchParams.get("device");
      if (old)
        sessionStorage.setItem(
          forDevice(user.id, old, "", currentToolInUrl()).prefix + "location",
          url.search,
        );
      url.search =
        sessionStorage.getItem(
          forDevice(user.id, id, "", nextTool).prefix + "location",
        ) || "";
      url.searchParams.set("device", id);
      if (thread) {
        url.searchParams.set("thread", thread);
        url.searchParams.delete("project");
      }
      url.searchParams.delete("tool");
      if (replace) history.replaceState({}, "", url);
      else history.pushState({}, "", url);
      setSelected(id);
      setTool(nextTool);
      setPanel(null);
    },
    [user.id],
  );
  const openPanel = useCallback((view: PortalPanel, replace = false) => {
    const url = new URL(location.href);
    const old = url.searchParams.get("device");
    if (old) sessionStorage.setItem(forDevice(user.id, old, "", currentToolInUrl()).prefix + "location", url.search);
    url.search = "";
    if (view.kind === "sent") {
      url.searchParams.set("shares", "sent");
      if (view.category === "sessions") url.searchParams.set("category", "sessions");
    }
    else if (view.kind === "website") url.searchParams.set("website", view.id);
    else if (view.kind === "incoming") url.searchParams.set("shared", view.id);
    else {
      url.searchParams.set("sharedAgent", view.device);
      if (view.grant) url.searchParams.set("grant", view.grant);
      if (view.thread) url.searchParams.set("thread", view.thread);
      if (view.project) url.searchParams.set("project", view.project);
    }
    if (url.href !== location.href) {
      if (replace) history.replaceState({}, "", url);
      else history.pushState({}, "", url);
    }
    setPanel(view);
    setSelected(null);
    setDialog("");
  }, [user.id]);
  const activateTab = useCallback((tab: DashboardTab, replace = false) => {
    if ("device" in tab) return choose(tab.device.id, tab.deviceTool, { replace });
    if ("website" in tab) return openPanel({ kind: "website", id: tab.website.id }, replace);
    if ("inbox" in tab) return openPanel({ kind: "incoming", id: lastIncoming.current }, replace);
    const { grant } = tab;
    const full = grant.project === fullAgentScope;
    const prefix = forDevice(user.id, grant.device, "", grant.tool, grant.id).prefix;
    const persisted = new URLSearchParams(full ? sessionStorage.getItem(prefix + "location") ?? "" : "");
    openPanel({ kind: "agent", device: grant.device, tool: grant.tool, grant: full ? grant.id : "",
      thread: persisted.get("thread") ?? "", project: persisted.get("project") ?? "" }, replace);
  }, [user.id, choose, openPanel]);
  const openShared = (id = "") => openPanel({ kind: "incoming", id });
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const seq = ++revision.current;
    try {
      const deadline = AbortSignal.timeout(8000);
      const result = await api<{ devices: Device[]; latestClientVersion: string; sharedAgents?: IncomingAgentGrant[]; tabOrder?: string[]; hiddenTabs?: string[]; websites?: Website[] }>(
        "devices", undefined, "/api/", signal ? AbortSignal.any([signal, deadline]) : deadline,
      );
      if (!alive.current || signal?.aborted || seq !== revision.current) return;
      setServiceUnstable(false);
      setDevices(result.devices);
      setIncomingAgents(result.sharedAgents || []);
      setTabOrder(result.tabOrder || []);
      setHiddenTabs(result.hiddenTabs || []);
      setWebsites(result.websites || []);
      setLatestVersion(result.latestClientVersion);
      setError("");
      const params = new URLSearchParams(location.search);
      const view = panelFromUrl(params);
      if (view) {
        if (view.kind !== "website" || result.websites?.some(item => item.id === view.id)) return;
        history.replaceState({}, "", location.pathname);
        setPanel(null);
        setDialog("");
      }
      const deviceId = params.get("device");
      const selectedDevice = result.devices.find(d => d.id === deviceId);
      if (selectedDevice) {
        if (!params.has("thread") && selectedDevice.tools.length && !selectedDevice.tools.includes(currentToolInUrl()))
          choose(selectedDevice.id, selectedDevice.tools.find(isToolId) || "codex", { replace: true });
        return;
      }
      const available = dashboardTabs(result.devices, result.sharedAgents || [], result.websites || [], result.tabOrder || []);
      const first = available.find(tab => !result.hiddenTabs?.includes(tab.key));
      // Keep the onboarding page for new accounts with only the default inbox.
      if (first && (available.length > 1 || result.tabOrder?.length)) activateTab(first, true);
      else if (deviceId) {
        history.replaceState({}, "", location.pathname);
        setSelected(null);
      }
    } catch (e) {
      if (!alive.current || signal?.aborted || seq !== revision.current) return;
      if ((e as any).status === 401) exitRef.current();
      else if (isConnectionError(e)) setServiceUnstable(true);
      else setError(reason(e));
    }
  }, [choose, activateTab]);
  useEffect(() => {
    alive.current = true;
    const stop = whileVisible(() => {
      let timer: ReturnType<typeof setTimeout>;
      const controller = new AbortController();
      async function poll() {
        await refresh(controller.signal);
        if (!controller.signal.aborted) timer = setTimeout(poll, 3000);
      }
      void poll();
      return () => {
        controller.abort();
        clearTimeout(timer);
      };
    });
    const back = () => {
      const params = new URLSearchParams(location.search);
      const view = panelFromUrl(params);
      setPanel(view);
      setSelected(view ? null : params.get("device"));
      setTool(currentToolInUrl());
      setDialog("");
      setSentAgent(null);
    };
    const disconnect = () => setServiceUnstable(true);
    window.addEventListener("popstate", back);
    window.addEventListener("offline", disconnect);
    return () => {
      alive.current = false;
      stop();
      window.removeEventListener("popstate", back);
      window.removeEventListener("offline", disconnect);
    };
  }, [refresh]);
  const [dialogError, setDialogError] = useState("");
  function show(value: Dialog) {
    setDialogError("");
    setCode(null);
    setName(current?.name || "");
    setDialog(value);
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setDialogError("");
    try {
      await action();
    } catch (e) {
      setDialogError(reason(e));
    } finally {
      setBusy(false);
    }
  }
  function add() {
    show("add");
    void run(async () => setCode(await api("codes", {})));
  }
  async function logout() {
    try {
      await api("logout", {});
      for (const k of Object.keys(sessionStorage))
        if (k.startsWith("portal:" + user.id + ":")) {
          if (k.includes(":attachments:") || k.endsWith(":files")) discardOriginals(k);
          sessionStorage.removeItem(k);
        }
      history.replaceState({}, "", location.pathname);
      exit();
    } catch (e) {
      setError(reason(e));
    }
  }
  return (
    <div className="portalShell" data-reconnecting={reconnecting} data-connection={phase}>
      <header className="deviceBar">
        <nav className="deviceTabs" aria-label={tr("我的标签页")} ref={tabBar}>
          {visibleTabs.map(tab => {
            const { key } = tab;
            if ("inbox" in tab) return <button key={key} aria-current={panel?.kind === "incoming" ? "page" : undefined}
              onClick={() => { if (panel?.kind !== "incoming") activateTab(tab); }}>
              <Inbox className="deviceToolIcon" aria-hidden="true" />
              <span className="deviceLabel">{tab.label}</span>
            </button>;
            if ("website" in tab) return <button key={key} title={tab.label + " · " + new URL(tab.website.url).host}
              aria-current={site?.id === tab.website.id ? "page" : undefined}
              onClick={() => activateTab(tab)}>
              <Globe className="deviceToolIcon" aria-hidden="true" />
              <span className="deviceLabel">{tab.label}</span>
            </button>;
            const unstable = reconnecting && (serviceUnstable || unstableDevice === key);
            const failed = unstable && phase === "failed";
            const activeShare = panel?.kind === "agent" && sharedTabKey(panel.device, panel.tool) === key;
            if ("grant" in tab) return <button key={key}
              aria-current={activeShare ? "page" : undefined}
              aria-label={tab.label + " · " + tab.tool + tr(" · 共享")} title={tab.label + " · " + tab.grant.ownerName + tr(" 共享")}
              onClick={() => {
                if (!activeShare) activateTab(tab);
              }}>
              <img className="deviceToolIcon" data-tool={tab.grant.tool} src={tab.icon} alt="" />
              <span className="deviceLabel">{tab.label}</span>
              <span className="deviceStatus" data-tone={failed ? "offline" : unstable ? "waiting" : tab.grant.online ? "ready" : "offline"}>
                {failed ? tr("连接异常") : unstable ? tr("重连中") : tr("共享")}
              </span>
            </button>;
            const { device: d, deviceTool } = tab;
            const state = failed && d.connected && !d.upgradeRequired
              ? { tone: "offline", label: tr("连接异常") } : tabState(d, deviceTool, unstable);
            return (
            <button
              key={key}
              aria-current={currentKey === key ? "page" : undefined}
              title={d.name + " · " + toolLabels[deviceTool] + " · " + (unstable && d.connected && !d.upgradeRequired ? state.label : deviceState(d, deviceTool))}
              aria-label={d.name + " · " + toolLabels[deviceTool] + " · " + state.label}
              onClick={() => {
                if (panel !== null || currentKey !== key) activateTab(tab);
              }}
            >
              <img className="deviceToolIcon" data-tool={deviceTool} src={toolIcons[deviceTool]} alt="" />
              <span className="deviceLabel">{d.name}</span>
              <span className="deviceStatus" data-tone={state.tone}>
                <span className="deviceLight" aria-hidden="true" />
                {state.label}
              </span>
            </button>
            );
          })}
        </nav>
        {phase === "failed" && <button className="retryConnection" onClick={retryConnection}
          aria-label={tr("连接异常，立即重试")}>{tr("重试")}</button>}
        <button
          className="barIcon"
          onClick={() => show("settings")}
          aria-label={tr("设置")}
          title={tr("设置")}
          aria-haspopup="dialog"
          aria-expanded={dialog === "settings"}
        >
          <Settings aria-hidden="true" />
        </button>
      </header>
      {error && (
        <div role="alert" className="portalAlert">
          {error} <button onClick={() => void refresh()}>{tr("重试")}</button>
        </div>
      )}
      {/* Keep frames in storage order. Moving iframe DOM nodes when tabs are sorted reloads them. */}
      {websites.map(item => <WebsitePane key={item.id + ":" + item.url} site={item} active={site?.id === item.id} />)}
      {workspace && (fullGrant ? fullGrant.connected : !panel && current?.connected && current.tools.includes(tool)) ? (
        <div className="workspacePane">
          <Workspace.Provider value={workspace}>
            <Workbench key={workspace.base} />
          </Workspace.Provider>
        </div>
      ) : panel?.kind === "website" ?
        site ? null :
          <div className="portalEmpty"><p role="status">{tr("正在读取网址…")}</p></div> :
        panel?.kind === "agent" ?
        incomingAgents === null ? <div className="portalEmpty"><p role="status">{tr("正在读取共享的 Codex…")}</p></div> :
        fullGrant ? <div className="portalEmpty"><MonitorOff /><h1>{fullGrant.name}</h1><p role="status">{tr("共享的 Codex 已离线或尚未就绪")}</p></div> :
        <SharedAgentPanel key={sharedTabKey(panel.device, panel.tool)} account={user.id}
          grants={agentGrants}
          grantId={panel.grant} thread={panel.thread} select={(grant, thread = "") =>
            openPanel({ kind: "agent", device: panel.device, tool: panel.tool, grant, thread })} /> : panel?.kind === "sent" ?
        <SentShares category={panel.category} selectCategory={category => openPanel({ kind: "sent", category })}
          search={sentSearch[panel.category]} setSearch={value => setSentSearch(old => ({ ...old, [panel.category]: value }))}
          open={(device, nextTool, thread) => choose(device, nextTool, { thread })}
          manageAgent={setSentAgent} refreshKey={sentRevision} /> : panel ?
        <SharedInbox id={panel.id} account={user.id} open={openShared} /> : devices && !visibleTabs.length && !current ? (
        <div className="portalEmpty">
          <h1>{tr("所有标签已隐藏")}</h1>
          <button className="portalButton" onClick={() => show("tab-order")}><ListOrdered size={17} />{tr("调整标签顺序")}</button>
          {!devices.length && <button className="plainButton" onClick={add}>{tr("添加Codex")}</button>}
        </div>
      ) : (
        <div className="portalEmpty">
          {current ? <MonitorOff /> : <Network />}
          <h1>
            {!devices
              ? phase === "failed" ? tr("连接异常，请检查网络") : reconnecting ? tr("网络不稳定，正在重连…") : tr("正在读取 Codex 列表…")
              : current
                ? current.name
                : devices.length
                  ? tr("请选择 Codex")
                  : tr("添加第一个 Codex")}
          </h1>
          {current ? (
            current.upgradeRequired ? (
              <><p>{tr("请下载新版接入包，在原主机上运行并沿用已有绑定。")}</p><ClientDownloads /></>
            ) : <p>{deviceState(current, tool)} {tr("· 最后在线")} {new Date(current.lastSeen).toLocaleString(locale())}</p>
          ) : devices && !devices.length ? (
            <>
              <p>{tr("在 Windows 上运行接入包，即可连接 Codex 桌面版。")}</p>
              <button className="portalButton" onClick={add} disabled={busy}>
                <Plus size={17} />
                {tr("添加Codex")}
              </button>
            </>
          ) : null}
        </div>
      )}
      {dialog === "settings" && <SettingsMenu account={user.name} close={() => show("")}
        context={current ? {
          label: tr("当前 Codex"), name: current.name,
          icon: <img src={toolIcons[tool]} width="22" height="22" alt="" />,
          actions: <>
            <button onClick={() => show("device")}><Laptop size={16} aria-hidden="true" />{tr("Codex 设置")}</button>
            <button onClick={() => show("agent-share")}><Share2 size={16} aria-hidden="true" />{tr("共享 Codex")}</button>
          </>,
        } : site ? {
          label: tr("当前网址"), name: site.title,
          icon: <Globe size={22} aria-hidden="true" />,
          actions: <button onClick={() => show("website-edit")}><Pencil size={16} aria-hidden="true" />{tr("编辑网址")}</button>,
        } : undefined}
        changePassword={() => show("password")} logout={() => { show(""); void logout(); }}>
        <button onClick={add} disabled={busy}><Plus size={17} aria-hidden="true" />{tr("添加Codex")}</button>
        <button onClick={() => show("website-add")}><Globe size={17} aria-hidden="true" />{tr("添加网址")}</button>
        <button disabled={!devices} onClick={() => show("tab-order")}><ListOrdered size={17} aria-hidden="true" />{tr("调整标签顺序")}</button>
        <button aria-current={panel?.kind === "incoming" ? "page" : undefined} onClick={() => openShared()}>
          <Inbox size={17} aria-hidden="true" />{tr("别人共享")}
        </button>
        <button aria-current={panel?.kind === "sent" ? "page" : undefined} onClick={() => openPanel({ kind: "sent", category: "agents" })}>
          <Send size={17} aria-hidden="true" />{tr("我共享的")}
        </button>
        <button onClick={() => show("notifications")}><Bell size={17} aria-hidden="true" />{tr("消息通知")}</button>
        {document.fullscreenEnabled && <button onClick={() => { show(""); void toggleFullscreen(); }}>
          {fullscreen ? <Minimize size={17} aria-hidden="true" /> : <Maximize size={17} aria-hidden="true" />}
          {fullscreenLabel}
        </button>}
      </SettingsMenu>}
      {(dialog === "website-add" || (dialog === "website-edit" && site)) &&
        <WebsiteDialog site={dialog === "website-edit" ? site : undefined}
          close={() => show("settings")}
          saved={saved => {
            revision.current++;
            setWebsites(list => list.some(item => item.id === saved.id)
              ? list.map(item => item.id === saved.id ? saved : item) : [...list, saved]);
            openPanel({ kind: "website", id: saved.id });
          }}
          removed={id => {
            revision.current++;
            setWebsites(list => list.filter(item => item.id !== id));
            setTabOrder(order => order.filter(key => key !== "web:" + id));
            setHiddenTabs(keys => keys.filter(key => key !== "web:" + id));
            show("");
            history.replaceState({}, "", location.pathname);
            setPanel(null);
            void refresh();
          }} />}
      {dialog === "notifications" && <PushSettingsDialog close={() => show("settings")} />}
      {dialog === "tab-order" && <TabOrderDialog tabs={tabs} hiddenTabs={hiddenTabs} close={() => show("settings")} save={(order, hidden) => {
        revision.current++;
        setTabOrder(order);
        setHiddenTabs(hidden);
        show("");
        if ((activeTabKey && hidden.includes(activeTabKey)) || (!activeTabKey && !panel)) {
          const next = sortTabs(tabs, order).find(tab => !hidden.includes(tab.key));
          if (next) activateTab(next, true);
          else {
            history.replaceState({}, "", location.pathname);
            setSelected(null);
            setPanel(null);
          }
        }
      }} />}
      {dialog === "agent-share" && current && <ManageAgentShare key={currentKey} device={current.id} name={current.name} tool={tool}
        close={() => show("settings")} />}
      {sentAgent && panel?.kind === "sent" && <ManageAgentShare device={sentAgent.device} name={sentAgent.deviceName} tool={sentAgent.tool}
        close={() => { setSentAgent(null); setSentRevision(value => value + 1); }} />}
      {dialog === "password" && <ChangePasswordDialog account={user.name} close={() => show("settings")} exit={exit} />}
      {(dialog === "add" || dialog === "device" || dialog === "revoke") && (
        <Modal
          title={
            {
              add: tr("添加Codex"),
              device: tr("Codex 设置"),
              revoke: tr("解除绑定"),
            }[dialog]
          }
          close={() => {
            if (!busy) show(dialog === "device" ? "settings" : "");
          }}
          titleIcon={dialog === "add" ? <Laptop aria-hidden="true" /> : undefined}
          className={{ add: "portalModal pairDialog", device: "portalModal settingsDialog", revoke: "portalModal" }[dialog]}
        >
          {dialog === "add" && (
            <PairingPanel key={code?.code ?? "pending"} code={code} busy={busy} generate={add} />
          )}
          {dialog === "device" && (
            <>
              {current && (
                <form
                  className="portalForm"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => {
                      await api("devices/" + current.id + "/rename", { name });
                      await refresh();
                      show("");
                    });
                  }}
                >
                  <label>
                    {tr("Codex 名称")}
                    <input
                      value={name}
                      maxLength={64}
                      required
                      onChange={(e) => setName(e.target.value)}
                    />
                  </label>
                  <button className="portalButton" disabled={busy}>
                    {tr("保存名称")}
                  </button>
                  <button
                    className="plainButton danger"
                    type="button"
                    onClick={() => show("revoke")}
                  >
                    {tr("解除此 Codex 的绑定")}
                  </button>
                </form>
              )}
              {current && <section aria-label={tr("更新接入端")}>
                <h3>{tr("更新接入端")}</h3>
                <dl className="clientVersions">
                  <div><dt>{current.connected ? tr("当前版本") : tr("上次上报版本")}</dt><dd>{current.clientVersion || tr("未上报")}</dd></div>
                  <div><dt>{tr("最新版本")}</dt><dd>{latestVersion || tr("未知")}</dd></div>
                </dl>
                <p className="pairIntro" role="status">
                  {current.updateAvailable || current.upgradeRequired
                    ? <><strong>{tr("有新版本可更新。")}</strong> {tr("在原主机退出旧版，解压并运行新版接入包。")}</>
                    : current.clientVersion === latestVersion && latestVersion ? tr("已是最新版本。")
                    : !current.clientVersion ? tr("更新并连接新版接入端后，即可显示版本。") : tr("当前客户端版本高于服务器提供的版本。")}
                </p>
                <ClientDownloads />
              </section>}
            </>
          )}
          {dialog === "revoke" && current && (
            <>
              <p>
                {tr("解除「{0}」的绑定后，远程连接会关闭。再次连接需要新的接入码。", current.name)}
              </p>
              <button
                className="portalButton danger"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api("devices/" + current.id + "/revoke", {});
                    for (const k of Object.keys(sessionStorage))
                      if (k.startsWith(forDevice(user.id, current.id, "").prefix)) {
                        if (k.includes(":attachments:") || k.endsWith(":files")) discardOriginals(k);
                        sessionStorage.removeItem(k);
                      }
                    history.replaceState({}, "", location.pathname);
                    setSelected(null);
                    show("");
                    await refresh();
                  })
                }
              >
                {tr("确认解除绑定")}
              </button>
            </>
          )}
          {dialogError && <p role="alert">{dialogError}</p>}
        </Modal>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Portal />);
