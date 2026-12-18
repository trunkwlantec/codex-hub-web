import { LanguageSwitch } from "./LanguageSwitch";
import { tr, useLanguage } from "./i18n.ts";
import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo, Fragment } from "react";
import { Modal } from "./Modal";
import { codexAccept, pasteAttachments } from "./clipboard";
import { DraftAttachments, storeDraftFiles, useDraftUpload, type DraftFile } from "./DraftAttachments";
import { useWorkspace, workspaceIsActive } from "./workspace";
import {
  PanelLeft,
  SquarePen,
  Search,
  Archive,
  Folder,
  FolderOpen,
  ChevronDown,
  ChevronRight,
  Plus,
  Pin,
  Bell,
  ArrowUp,
  Cpu,
  X,
  Ellipsis,
  MessageSquare,
  Check,
  PinOff,
  Pencil,
  FolderInput,
  ArchiveRestore,
  Trash2,
  Clock3,
  CornerDownLeft,
  Menu,
  FolderGit2,
  ArrowUpRight,
  LoaderCircle,
  FileText,
  Inbox,
  Share2,
} from "lucide-react";
import { ConversationViewport, HistoryPager, useConversationHistory } from "./ConversationHistory";
import { useUnreadThreads } from "./useUnreadThreads";
import { ConversationTurn } from "./ConversationTurn";
import { ArchiveList } from "./ArchiveList";
import { UsagePanel } from "./UsagePanel";
import { PlanQuestions, SessionGoal } from "./SessionControls";
import { CodexAttentionBadge, CodexAttentionNotice, DesktopQuestions, questionKey } from "./CodexAttention";
import { CodexApprovals } from "./CodexApprovals";
import { codexApprovalCapability } from "../shared/codex-approval";
import { codexAttention } from "../shared/codex-attention";
import { ShareCodexDialog } from "./SharedCodex";
import {
  ModelPicker,
  modelLabel,
  effortLabel,
  type ModelChoice,
} from "./ModelPicker";
import { allThreads, running, when, enablePush, requestId, isConnectionError } from "./api";
import { whileVisible } from "./foreground";
import type {
  Thread,
  Project,
  Detail,
  Health,
  FileRef,
  Notice,
  ModelOption,
} from "./api";
import "./style.css";

const blank: Health = {
  online: false,
  error: tr("正在连接桌面"),
  lastSync: 0,
  revision: 0,
  tools: [],
};
type Submission = {
  request: string;
  scope: string;
  text: string;
  files: string[];
  names: string[];
  previous: string[];
};

// A prompt may be sent more than once, including within a single active turn.
// Only a new user item can replace the local copy.
function matchingItems(detail: Detail | null, text: string) {
  const normalize = (s: string) => s.trim().replace(/\r\n?/g, "\n");
  const target = normalize(text);
  return detail?.turns.flatMap(turn => turn.items
    .filter(i => i.role === "user" && normalize(i.displayText ?? i.text) === target)
    .map(i => turn.id + ":" + i.id)) ?? [];
}

export function Workbench() {
  useLanguage();
  const { api, base, prefix, device, grantId, onConnectionChange } = useWorkspace();
  const queryParams = new URLSearchParams(location.search);
  const initial = queryParams.get("thread"),
    initialProject = queryParams.get("project");
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const storageScope = (thread: string | null, project: string | null) =>
    device
      ? thread
        ? "thread:" + thread
        : "project:" + (project || "")
      : thread || project || "";
  const draftKey = (thread: string | null, project: string | null) =>
    prefix + "draft:" + storageScope(thread, project);
  const receiptKey = (thread: string | null, project: string | null) =>
    prefix + "unconfirmed-action:" + storageScope(thread, project);
  const fileKey = (thread: string | null, project: string | null) =>
    prefix + "attachments:" + storageScope(thread, project);
  function storedFiles(
    thread: string | null,
    project: string | null,
  ): DraftFile[] {
    try {
      return JSON.parse(
        sessionStorage.getItem(fileKey(thread, project)) || "[]",
      );
    } catch {
      return [];
    }
  }
  const activeLocation = () => live.current && workspaceIsActive(device, "codex", grantId);
  const [health, setHealth] = useState(blank),
    [threads, setThreads] = useState<Thread[]>([]),
    [projects, setProjects] = useState<Project[]>([]);
  const [id, select] = useState<string | null>(initial),
    [project, setProject] = useState<string | null>(initialProject);
  const [drawer, setDrawer] = useState(false),
    [slim, setSlim] = useState(false),
    [collapsed, setCollapsed] = useState<Set<string>>(new Set([""]));
  const [modal, setModal] = useState(""),
    [query, setQuery] = useState(""),
    [menu, setMenu] = useState(false),
    [scope, setScope] = useState("home");
  const [searchArchives, setSearchArchives] = useState(false);
  const [archiveMatches, setArchiveMatches] = useState<Thread[] | null>(null);
  useEffect(() => {
    if (modal !== "search" || !searchArchives) return;
    let live = true;
    setArchiveMatches(null);
    allThreads(true, api, () => live).then(rows => {
      if (live) setArchiveMatches(rows);
    }).catch(e => {
      if (live) { setSearchArchives(false); setFeedback(e.message); }
    });
    return () => { live = false; };
  }, [api, modal, searchArchives]);
  const [detail, setDetail] = useState<Detail | null>(null),
    [draft, setDraft] = useState(
      () => sessionStorage.getItem(draftKey(initial, initialProject)) || "",
    ),
    [files, setFiles] = useState<DraftFile[]>(() =>
      storedFiles(initial, initialProject),
    );
  const [busy, setBusy] = useState(false),
    [uploading, setUploading] = useState(false),
    [feedback, setFeedback] = useState(""),
    [field, setField] = useState("");
  const [pending, setPending] = useState<string | null>(() =>
    sessionStorage.getItem(receiptKey(initial, initialProject)),
  );
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [catalog, setCatalog] = useState<{
    models: ModelOption[];
    fields: Record<string, string[]>;
  }>({ models: [], fields: {} });
  const [modelChoice, setModelChoice] = useState<ModelChoice>({});
  const [, setModeRevision] = useState(0);
  const modeKey = prefix + "mode:" + storageScope(id, project);
  const selectedDetail = detail?.thread.id === id ? detail : null;
  const submittedKey = receiptKey(id, project) + ":composer";
  const { withPreview, uploadingImage } = useDraftUpload(fileKey(id, project));
  const submitted = useMemo(() => {
    if (!pending) return null;
    const record = JSON.parse(sessionStorage.getItem(submittedKey) || "null") as Submission | null;
    return record?.request === pending && record.scope === submittedKey ? record : null;
  }, [pending, submittedKey]);
  const [confirmed, setConfirmed] = useState<Submission | null>(null);
  const outgoing = submitted ?? (confirmed?.scope === submittedKey ? confirmed : null);
  const inHistory = outgoing && matchingItems(selectedDetail, outgoing.text)
    .some(key => !outgoing.previous.includes(key));
  const preview = inHistory ? null : outgoing;
  const visibleFiles = submitted ? files.filter(f => !submitted.files.includes(f.id)) : files;
  const [editedRequest, setEditedRequest] = useState("");
  const showDraft = !submitted || draft !== submitted.text || editedRequest === submitted.request;
  useEffect(() => {
    if (!confirmed) return;
    if (outgoing === confirmed && inHistory) {
      setConfirmed(null);
      return;
    }
    const timer = setTimeout(() => setConfirmed(null), 30000);
    return () => clearTimeout(timer);
  }, [confirmed, outgoing, inHistory]);
  const mode = sessionStorage.getItem(modeKey) || selectedDetail?.mode || "default";
  const canPlan = health.tools.includes("web_plan_mode");
  const newest = selectedDetail?.turns[0];
  function chooseMode(value: string) {
    sessionStorage.setItem(modeKey, value);
    setModeRevision(n => n + 1);
  }
  function acceptMode() {
    const submitted = sessionStorage.getItem(receiptKey(id, project) + ":mode");
    if (submitted && (submitted === "execute" || sessionStorage.getItem(modeKey) === submitted)) {
      sessionStorage.removeItem(modeKey);
      setModeRevision(n => n + 1);
    }
  }
  const [events, setEvents] = useState<Notice[] | null>(null),
    [publicKey, setPublicKey] = useState(""),
    [pushActive, setPushActive] = useState(false);
  const projectRef = useRef(project);
  const idRef = useRef(id),
    indexRequest = useRef<Promise<void> | null>(null),
    refreshAgain = useRef(false),
    pageToken = useRef(0),
    stick = useRef(true);
  const reads = useRef(new AbortController());
  const detailRequest = useRef<{ id: string; promise: Promise<void> } | null>(null);
  const latestTurn = useRef<{ thread: string; turn: string } | null>(null);
  const snapshots = useRef(new Map<string, { page: Detail; saved: number }>());
  const scroll = useRef<HTMLDivElement>(null),
    input = useRef<HTMLTextAreaElement>(null),
    picker = useRef<HTMLInputElement>(null);
  const historyPages = useConversationHistory(id, detail, setDetail, scroll, stick);
  const { pending: unread, receipt, markRead } = useUnreadThreads(prefix, events);
  const received = useRef<{ thread: string; through: number; turn: string; finished: boolean; readState?: Thread["readState"] } | null>(null);
  const acknowledgedTurn = useRef<string | null>(null);
  const acknowledgeVisible = useCallback(() => {
    const page = received.current;
    if (!page || page.thread !== id || detail?.thread.id !== id || !detail.turns.length ||
        !stick.current || document.visibilityState !== "visible" || drawer || modal) return;
    if (page.turn !== detail.turns[0].id || detail.historyUnavailable) return;
    markRead(page.thread, page.through, page.turn, page.finished);
    received.current = null;
    if (!page.finished || grantId || !page.readState || acknowledgedTurn.current === page.turn ||
        !workspaceIsActive(device, "codex", grantId)) return;
    // An explicit unread mark or a revision conflict must survive background refreshes.
    acknowledgedTurn.current = page.turn;
    if (!page.readState.unread) return;
    const { revision } = page.readState;
    void api<NonNullable<Thread["readState"]>>("read-state/" + page.thread, { revision })
      .then(state => {
        if (!live.current || state.unread !== false) return;
        setThreads(rows => rows.map(t => t.id === page.thread && t.readState?.revision === revision
          ? { ...t, readState: state } : t));
      }).catch(e => {
        if (isConnectionError(e) && idRef.current === page.thread && acknowledgedTurn.current === page.turn)
          acknowledgedTurn.current = null;
      });
  }, [detail, id, drawer, modal, markRead, api, grantId, device]);
  useEffect(() => {
    acknowledgeVisible();
    document.addEventListener("visibilitychange", acknowledgeVisible);
    return () => document.removeEventListener("visibilitychange", acknowledgeVisible);
  }, [acknowledgeVisible]);
  const thread = threads.find((t) => t.id === id) || detail?.thread,
    active = threads.filter((t) => !t.archived);
  const hasQuestions = !!selectedDetail?.questions?.length;
  const attention = hasQuestions ? "input" : codexAttention(selectedDetail?.thread ?? thread);
  const approvalEndpoint = id && !grantId && health.online && health.tools.includes(codexApprovalCapability) ?
    (device ? "devices/" + encodeURIComponent(device) + "/codex-approvals/" : "approvals/") + encodeURIComponent(id) : undefined;
  const threadRunning = running(thread);
  const canSendWhileRunning = health.tools.includes("web_send_while_running");
  const waitingForTurn = threadRunning && !canSendWhileRunning;
  const group = projects.find(
    (p) => p.projectId === (thread?.projectId || project),
  );
  const settings = detail?.thread.id === id ? detail.thread : thread;
  const model = modelChoice.model || settings?.model;
  const modelName = modelLabel(
    catalog.models.find((m) => m.id === model)?.name || model || tr("桌面默认"),
  );
  const level = effortLabel(
    modelChoice.model ? modelChoice.thinking : settings?.reasoningEffort,
  );
  const modelFields =
    catalog.fields[id ? "send_message_to_thread" : "create_thread"] || [];
  const status = (e: unknown) =>
    setFeedback(e instanceof Error ? e.message : String(e));
  const connectionProblems = useRef(new Set<"stream" | "index" | "thread" | "receipt">());
  const trackConnection = useCallback((part: "stream" | "index" | "thread" | "receipt", failed: boolean) => {
    if (!live.current) return;
    if (failed) connectionProblems.current.add(part);
    else connectionProblems.current.delete(part);
    onConnectionChange?.(connectionProblems.current.size > 0);
  }, [onConnectionChange]);
  const refreshInBackground = useCallback(async (part: "index" | "thread", request: Promise<void>) => {
    const { signal } = reads.current;
    try {
      await request;
      if (!signal.aborted) trackConnection(part, false);
    } catch (e) {
      if (signal.aborted) return;
      const temporary = isConnectionError(e);
      trackConnection(part, temporary);
      if (!device && !temporary && live.current) status(e);
    }
  }, [device, trackConnection]);
  const refresh = useCallback((): Promise<void> => {
    if (indexRequest.current) {
      refreshAgain.current = true;
      return indexRequest.current;
    }
    const { signal } = reads.current;
    const read: typeof api = url => api(url, undefined, undefined,
      AbortSignal.any([signal, AbortSignal.timeout(15000)]));
    const request = (async () => {
        refreshAgain.current = false;
        const [p, a, n, models] = await Promise.all([
          read("projects"), allThreads(false, read), read("notifications"), read("models"),
        ]);
        if (!live.current || signal.aborted) return;
        setProjects(p.projects);
        setThreads(a);
        setEvents(n.events);
        setPublicKey(n.publicKey);
        setCatalog(models);
    })().catch(e => {
      if (!signal.aborted) throw e;
    }).finally(() => {
      if (indexRequest.current !== request) return;
      indexRequest.current = null;
      if (live.current && refreshAgain.current) void refreshInBackground("index", refresh());
    });
    indexRequest.current = request;
    return request;
  }, [api, refreshInBackground]);
  const readDetail = useCallback(async (current: string, token: number) => {
    const through = receipt(current);
    const latest = latestTurn.current;
    const query = "?view=recent" + (latest?.thread === current ? "&latest=" + encodeURIComponent(latest.turn) : "");
    const result = await api<Detail>("threads/" + current + query, undefined, undefined,
      AbortSignal.any([reads.current.signal, AbortSignal.timeout(15000)]));
    if (!live.current || idRef.current !== current || token !== pageToken.current) return;
    const latestResult = result.turns[0];
    if (latestResult) received.current = {
      thread: current, through, turn: latestResult.id, readState: result.thread.readState,
      finished: ["completed", "failed", "interrupted"].includes(latestResult.status),
    };
    latestTurn.current = latestResult ? { thread: current, turn: latestResult.id } : null;
    setDetail((old) => {
      const d = result.goalError && old?.thread.id === current && old.goal
        ? { ...result, goal: old.goal } : result;
      if (old?.thread.id !== current || !old.turns.length) return d;
      const fresh = new Set(d.turns.map((t) => t.id));
      const overlaps = old.turns.some(t => fresh.has(t.id));
      const older = overlaps ? old.turns.filter((t) => !fresh.has(t.id)) : [];
      const merged = d.turns.map((t) => {
        const prev = old.turns.find((x) => x.id === t.id);
        if (
          !prev ||
          !t.nextItemCursor
        )
          return t;
        const overlap = prev.items.findIndex((i) => i.id === t.items[0]?.id);
        if (overlap < 0) return t;
        return {
          ...t,
          items: [...prev.items.slice(0, overlap), ...t.items],
          nextItemCursor: prev.nextItemCursor,
        };
      });
      return {
        ...d,
        turns: [...merged, ...older],
        nextCursor: d.incremental || older.length ? old.nextCursor : d.nextCursor,
      };
    });
  }, [receipt]);
  const load = useCallback((current: string) => {
    if (detailRequest.current?.id === current) return detailRequest.current.promise;
    const token = ++pageToken.current;
    const promise = readDetail(current, token).catch(e => {
      if (live.current && token === pageToken.current && idRef.current === current) {
        if ([401, 403, 404].includes(e.status)) {
          snapshots.current.delete(current);
          latestTurn.current = null;
          setDetail(null);
        }
        throw e;
      }
    }).finally(() => {
      if (detailRequest.current?.promise === promise) detailRequest.current = null;
    });
    detailRequest.current = { id: current, promise };
    return promise;
  }, [readDetail]);
  useEffect(() => {
    const stop = whileVisible(() => {
      // Only cancel reads. A POST may already have reached the desktop.
      reads.current.abort();
      reads.current = new AbortController();
      pageToken.current++;
      detailRequest.current = null;
      indexRequest.current = null;
      refreshAgain.current = false;
      let stream: EventSource | undefined;
      let retry: ReturnType<typeof setTimeout>, deadline: ReturnType<typeof setTimeout>;
      let warning: ReturnType<typeof setTimeout> | undefined;
      let delay = 750;
      const refreshVisibleThread = () => {
        if (connectionProblems.current.has("index")) void refreshInBackground("index", refresh());
        if (idRef.current) void refreshInBackground("thread", load(idRef.current));
      };
      const connect = () => {
        const source = stream = new EventSource(base + "events");
        const failed = () => {
          if (stream !== source) return;
          source.close();
          stream = undefined;
          clearTimeout(deadline);
          trackConnection("stream", true);
          warning ??= setTimeout(() =>
            setHealth(h => ({ ...h, online: false, error: tr("连接中断，正在重连") })), 3000);
          retry = setTimeout(connect, delay);
          delay = Math.min(delay * 2, 8000);
        };
        // A successful stream sends a health snapshot immediately. Never
        // let a half-open connection block recovery on a network change.
        deadline = setTimeout(failed, 8000);
        source.onerror = failed;
        source.onmessage = e => {
          if (stream !== source) return;
          const state: Health = JSON.parse(e.data);
          clearTimeout(deadline);
          clearTimeout(warning);
          warning = undefined;
          delay = 750;
          setHealth(state);
          trackConnection("stream", false);
          void refreshInBackground("index", refresh());
          if (idRef.current && state.online) void refreshInBackground("thread", load(idRef.current));
        };
      };
      connect();
      refreshVisibleThread();
      const timer = setInterval(refreshVisibleThread, 4000);
      return () => {
        stream?.close();
        stream = undefined;
        clearTimeout(warning);
        clearTimeout(deadline);
        clearTimeout(retry);
        clearInterval(timer);
      };
    });
    if (!device && "serviceWorker" in navigator)
      void navigator.serviceWorker
        .register("/sw.js")
        .then(async (r) =>
          setPushActive(!!(await r.pushManager?.getSubscription())),
        )
        .catch(() => {});
    return () => {
      stop();
      reads.current.abort();
      connectionProblems.current.clear();
      onConnectionChange?.(false);
    };
  }, [base, device, refresh, load, onConnectionChange, refreshInBackground, trackConnection]);
  useEffect(() => {
    if (!feedback) return;
    const t = setTimeout(() => setFeedback(""), 9000);
    return () => clearTimeout(t);
  }, [feedback]);
  useEffect(() => {
    if (!detail?.turns.length || detail.turns.length > 9) return;
    const cache = snapshots.current;
    cache.delete(detail.thread.id);
    if (JSON.stringify(detail).length <= 256_000) {
      cache.set(detail.thread.id, { page: detail, saved: Date.now() });
      if (cache.size > 6) cache.delete(cache.keys().next().value!);
    }
  }, [detail]);
  useLayoutEffect(() => {
    if (stick.current && scroll.current)
      scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [detail, preview]);
  useEffect(() => {
    const v = window.visualViewport;
    if (!v) return;
    const fit = () =>
      document.documentElement.style.setProperty("--screen", v.height + "px");
    fit();
    v.addEventListener("resize", fit);
    return () => {
      v.removeEventListener("resize", fit);
      // Other panels use the dynamic viewport height, including on fullscreen changes.
      document.documentElement.style.removeProperty("--screen");
    };
  }, []);
  const open = (key: string | null, p: string | null = null, record = true) => {
    if (!activeLocation()) return;
    if (idRef.current !== key) {
      trackConnection("thread", false);
      trackConnection("receipt", false);
      received.current = null;
      acknowledgedTurn.current = null;
      pageToken.current++;
      detailRequest.current = null;
      latestTurn.current = null;
      const snapshot = key ? snapshots.current.get(key) : null;
      setDetail(snapshot && Date.now() - snapshot.saved < 60_000 ? snapshot.page : null);
    }
    idRef.current = key;
    projectRef.current = p;
    select(key);
    setProject(p);
    setModelChoice({});
    setMenu(false);
    setDrawer(false);
    setModal("");
    setScope("home");
    setDraft(sessionStorage.getItem(draftKey(key, p)) || "");
    setPending(sessionStorage.getItem(receiptKey(key, p)));
    setFiles(storedFiles(key, p));
    stick.current = true;
    const u = new URL(location.href);
    key ? u.searchParams.set("thread", key) : u.searchParams.delete("thread");
    p ? u.searchParams.set("project", p) : u.searchParams.delete("project");
    if (device) sessionStorage.setItem(prefix + "location", u.search);
    if (record && u.href !== location.href) history.pushState({}, "", u);
    if (key) void load(key).then(() => trackConnection("thread", false)).catch(e => {
      if (!activeLocation() || idRef.current !== key) return;
      if (isConnectionError(e)) trackConnection("thread", true);
      else status(e);
    });
  };
  useEffect(() => {
    const back = () => {
      if (activeLocation()) open(
        new URLSearchParams(location.search).get("thread"),
        new URLSearchParams(location.search).get("project"),
        false,
      );
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(false);
        setDrawer(false);
      }
    };
    window.addEventListener("popstate", back);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("popstate", back);
      window.removeEventListener("keydown", escape);
    };
  }, []);
  function edit(value: string) {
    setDraft(value);
    sessionStorage.setItem(draftKey(id, project), value);
  }
  function sameConversation() {
    return (
      activeLocation() && idRef.current === id && projectRef.current === project
    );
  }
  function saveFiles(next: DraftFile[]) {
    storeDraftFiles(fileKey(id, project), next);
    if (sameConversation()) setFiles(next);
  }
  function clearSubmitted(threadId?: string) {
    const snapshot = sessionStorage.getItem(submittedKey);
    if (!snapshot || !sameConversation()) return;
    const sent = JSON.parse(snapshot) as Submission;
    if (sent.request && (threadId || id)) {
      setConfirmed({ ...sent, scope: receiptKey(threadId || id, null) + ":composer" });
    }
    if (sessionStorage.getItem(draftKey(id, project)) === sent.text &&
      !sessionStorage.getItem(submittedKey + ":edited")) edit("");
    saveFiles(
      storedFiles(id, project).filter((f) => !sent.files.includes(f.id)),
    );
  }
  function remember(key: string | null) {
    if (sameConversation()) setPending(key);
    if (key) sessionStorage.setItem(receiptKey(id, project), key);
    else {
      sessionStorage.removeItem(receiptKey(id, project));
      sessionStorage.removeItem(submittedKey);
      sessionStorage.removeItem(submittedKey + ":edited");
      sessionStorage.removeItem(receiptKey(id, project) + ":mode");
    }
  }
  function afterSend(threadId: string) {
    setModelChoice({});
    if (threadId !== id) open(threadId);
    else {
      // An in-flight read may predate the write. Queue one fresh read behind
      // it, without waiting for unrelated sidebar pages or model metadata.
      const prior = detailRequest.current?.promise;
      const read = () => sameConversation() ? load(threadId) : Promise.resolve();
      void refreshInBackground("thread", prior ? prior.then(read, read) : read());
    }
    void refreshInBackground("index", refresh());
  }
  async function reconcile(automatic = false) {
    if (!pending) return;
    try {
      const result = await api("actions/" + pending, undefined, undefined, AbortSignal.timeout(8000));
      if (
        !sameConversation() ||
        sessionStorage.getItem(receiptKey(id, project)) !== pending
      )
        return;
      trackConnection("receipt", false);
      if (result.state === "confirmed" && result.message === "已同步") setFeedback("");
      else if (!automatic || result.state === "rejected") setFeedback(result.message);
      if (result.state !== "pending") {
        if (result.state === "confirmed") {
          clearSubmitted(result.threadId);
          acceptMode();
        }
        remember(null);
        if (result.state === "confirmed" && submitted && (result.threadId || id)) {
          afterSend(result.threadId || id);
          return;
        }
        await refresh();
        if (result.state === "confirmed" && result.threadId) {
          const exists = await api("threads/" + result.threadId).then(
            () => true,
            () => false,
          );
          if (!sameConversation()) return;
          open(exists ? result.threadId : null);
        }
      }
    } catch (e) {
      if (sameConversation()) {
        if (isConnectionError(e) && sessionStorage.getItem(receiptKey(id, project)) === pending)
          trackConnection("receipt", true);
        if (!automatic) status(e);
      }
    }
  }
  useEffect(() => {
    if ((!device && !submitted) || !health.online || !pending || busy) return;
    return whileVisible(() => {
      let stopped = false;
      async function poll() {
        if (stopped) return;
        await reconcile(true);
        if (!stopped) timer = setTimeout(poll, 5000);
      }
      let timer = setTimeout(poll, 250);
      return () => { stopped = true; clearTimeout(timer); };
    });
  }, [pending, busy, health.online, id, project]);
  const show = (m: string) => {
    setMenu(false);
    setDrawer(false);
    setModal(m);
    setQuery("");
    setSearchArchives(false);
    setField(
      m === "rename"
        ? thread?.title || ""
        : m === "move"
          ? thread?.projectId || ""
          : "",
    );
  };
  async function act(action: string, extra: Record<string, unknown> = {}) {
    if (busy) return;
    if (pending) {
      await reconcile();
      return;
    }
    setMenu(false);
    setBusy(true);
    setModal("");
    if (action === "delete") setFeedback(tr("等待在 Codex 桌面确认删除"));
    const key = idRef.current,
      reqId = action === "executePlan" ? String(extra.planTurn) : requestId();
    const payload = { id: reqId, action, threadId: key, ...extra };
    const sending = action === "create" || action === "send";
    if (sending) {
      stick.current = true;
      setConfirmed(null);
      sessionStorage.setItem(
        submittedKey,
        JSON.stringify({ request: reqId, scope: submittedKey, text: draft, files: files.map(f => f.id),
          names: files.map(f => f.name), previous: matchingItems(selectedDetail, draft) } satisfies Submission),
      );
    }
    remember(reqId);
    if (action === "executePlan" || typeof extra.mode === "string")
      sessionStorage.setItem(receiptKey(id, project) + ":mode", action === "executePlan" ? "execute" : String(extra.mode));
    try {
      const result = await api("actions", payload);
      if (!sameConversation()) return;
      if (result.state === "confirmed") { clearSubmitted(result.threadId); acceptMode(); }
      if (result.state !== "pending") remember(null);
      if (result.state !== "confirmed") {
        setFeedback(result.message);
        return;
      }
      if (sending) {
        afterSend(result.threadId || key);
        setFeedback(result.message === "已同步" ? "" : result.message);
        return true;
      }
      await refresh();
      if (!sameConversation()) return;
      if (action === "delete" || action === "archive") {
        if (key) snapshots.current.delete(key);
        open(null);
      } else if (action === "forkHistory") {
        open(result.threadId);
      }
      else if (key) await load(key);
      setFeedback(result.message === "已同步" ? "" : result.message);
      return true;
    } catch (e) {
      if ((e as any).status >= 400 && (e as any).status < 500) remember(null);
      status(e);
    } finally {
      setBusy(false);
    }
  }
  async function attach(list: FileList | File[] | null) {
    if (!list?.length) return;
    if (!health.online) return setFeedback(tr("智能体离线，暂时无法上传附件"));
    if (uploading) return setFeedback(tr("正在上传附件，请稍后再试"));
    setUploading(true);
    try {
      if (files.length + list.length > 6) throw new Error(tr("每次最多 6 个附件"));
      for (const file of Array.from(list)) {
        if (file.size > 20 * 1024 * 1024) throw new Error(tr("单个附件上限 20 MB"));
        const data = new FormData();
        data.append("file", file);
        const f = await withPreview(file, api<FileRef>("uploads", data));
        if (live.current) saveFiles([...storedFiles(id, project), f]);
      }
    } catch (e) {
      status(e);
    } finally {
      setUploading(false);
      if (picker.current) picker.current.value = "";
    }
  }
  const canSend = health.online && !busy && !pending && !uploading && !waitingForTurn &&
    !thread?.historyOnly && !thread?.archived && !!draft.trim();
  const send = () => {
    if (canSend)
      void act(id ? "send" : "create", {
        prompt: draft,
        ...(!threadRunning && canPlan && (mode === "plan" || selectedDetail?.mode === "plan" || sessionStorage.getItem(modeKey)) ? { mode } : {}),
        attachments: files.map((f) => f.id),
        ...(!threadRunning ? modelChoice : {}),
        ...(!id ? { projectId: project } : {}),
      });
  };
  function indicators(t: Thread) {
    const pendingInput = t.id === id ? attention : codexAttention(t);
    const hasUnread = !grantId && t.readState ? t.readState.unread : !!unread?.[t.id];
    return <>
      {health.online && pendingInput ? <CodexAttentionBadge kind={pendingInput} /> : health.online && running(t) && <span role="img" aria-label={tr("正在处理")} title={tr("正在处理")} className="processingBadge">
        <LoaderCircle size={15} className="spin" aria-hidden="true" />
      </span>}
      {hasUnread && <span role="img" aria-label={tr("有未读消息")} title={tr("有未读消息")} className="threadUnread" />}
    </>;
  }
  function listRow(t: Thread) {
    return (
      <button className="listRow" key={t.id} onClick={() => open(t.id)}>
        <span className="rowGlyph">
          <MessageSquare size={17} />
        </span>
        <span>
          <strong>{t.title || tr("未命名会话")}</strong>
          <small>
            {projects.find((p) => p.projectId === t.projectId)?.label ||
              tr("无项目")}
          </small>
        </span>
        {indicators(t)}
        <time>{when(t.updatedAt)}</time>
        <ChevronRight size={14} />
      </button>
    );
  }
  const nav = (t: Thread) => (
    <button
      key={t.id}
      className={"chatNav " + (t.id === id ? "selected" : "")}
      onClick={() => open(t.id)}
      title={t.title}
    >
      <span>{t.title || tr("未命名会话")}</span>
      {indicators(t)}
    </button>
  );
  function folder(key: string, label: string, rows: Thread[]) {
    const visible = expanded.has(key)
      ? rows
      : rows.filter((t, i) => i < 4 || t.id === id);
    return (
      <div key={key} className="folder">
        <div className="folderHead">
          <button
            onClick={() =>
              setCollapsed((old) => {
                const n = new Set(old);
                n.has(key) ? n.delete(key) : n.add(key);
                return n;
              })
            }
            aria-expanded={!collapsed.has(key)}
          >
            {collapsed.has(key) ? (
              <Folder size={16} />
            ) : (
              <FolderOpen size={16} />
            )}
            <span>{label}</span>
          </button>
          <button
            title={tr("在此项目新建")}
            aria-label={tr("在{0}新建会话", label)}
            onClick={() => open(null, key || null)}
          >
            <Plus size={15} />
          </button>
        </div>
        {!collapsed.has(key) && (
          <>
            {visible.map(nav)}
            {rows.length > 4 && (
              <button
                className="moreNav"
                onClick={() =>
                  setExpanded((old) => {
                    const n = new Set(old);
                    n.has(key) ? n.delete(key) : n.add(key);
                    return n;
                  })
                }
              >
                {expanded.has(key) ? tr("收起") : tr("查看全部 {0} 条", rows.length)}
              </button>
            )}
          </>
        )}
      </div>
    );
  }
  const title =
    thread?.title ||
    (scope === "archive" ? tr("已归档会话") : project ? tr("新会话") : tr("工作台"));
  return (
    <div
      className={
        "shell " + (drawer ? "drawerOpen " : "") + (slim ? "slim" : "")
      }
    >
      {drawer && (
        <button
          aria-label={tr("收起导航")}
          className="scrim"
          onClick={() => setDrawer(false)}
        />
      )}
      <aside className="sidebar">
        <div className="brand">
          <img src="/mark.svg?v=3" alt="" />
          <b>
            AI Hub <em>Web</em>
          </b>
          <button
            className="icon sidebarSearch"
            title={tr("搜索会话")}
            aria-label={tr("搜索会话")}
            onClick={() => show("search")}
          >
            <Search size={16} />
          </button>
          <button
            className="icon"
            title={tr("收起侧栏")}
            onClick={() => {
              setSlim(true);
              setDrawer(false);
            }}
          >
            <PanelLeft size={17} />
          </button>
        </div>
        <div className="primaryNav">
          <button onClick={() => open(null)}>
            <SquarePen />
            {tr("新建会话")}
          </button>
          <button
            onClick={() => {
              open(null);
              setScope("archive");
            }}
          >
            <Archive />
            {tr("已归档")}
          </button>
        </div>
        <div className="tree">
          {active.some((t) => t.pinned >= 0) && (
            <>
              <div className="caption">
                <Pin size={12} />
                {tr("置顶")}
              </div>
              {active
                .filter((t) => t.pinned >= 0)
                .sort((a, b) => a.pinned - b.pinned)
                .map(nav)}
            </>
          )}
          <div className="caption">{tr("项目")}</div>
          {projects.map((p) =>
            folder(
              p.projectId,
              p.label,
              active.filter((t) => t.projectId === p.projectId),
            ),
          )}
          {active.some(
            (t) => !projects.some((p) => p.projectId === t.projectId),
          ) &&
            folder(
              "",
              tr("其他会话"),
              active.filter(
                (t) => !projects.some((p) => p.projectId === t.projectId),
              ),
            )}
          {active.length > 0 && (
            <>
              <div className="caption">{tr("最近")}</div>
              {active.slice(0, 8).map(nav)}
            </>
          )}
        </div>
        {!device && <div className="localLanguage"><LanguageSwitch /></div>}
        <div className="connection">
          <span className={"connectionState" + (health.online ? " online" : "")}>
            <i aria-hidden="true" />{health.online ? tr("Codex 已连接") : tr("Codex 未连接")}
          </span>
          {health.tools.includes("get_usage_limits") && <UsagePanel online={health.online} />}
        </div>
      </aside>
      <main inert={drawer}>
        <div className="topbar">
          <button
            className="icon mobileNav"
            aria-label={tr("打开导航")}
            onClick={() => {
              setDrawer(true);
              setSlim(false);
            }}
          >
            <Menu />
          </button>
          {slim && (
            <button
              className="icon expand"
              aria-label={tr("展开导航")}
              onClick={() => setSlim(false)}
            >
              <PanelLeft />
            </button>
          )}
          <button
            className="icon workspaceLink"
            title={tr("返回工作台")}
            aria-label={tr("返回工作台")}
            onClick={() => open(null)}
          >
            <FolderOpen size={17} />
          </button>
          <h1 className="chatTitle">
            {id ? thread?.title || tr("会话") : group?.label || title}
          </h1>
          <div className="topActions">
            {selectedDetail && !thread?.archived && (selectedDetail.goal || health.tools.includes("web_thread_goal")) &&
              <SessionGoal key={id} detail={selectedDetail} readOnly={!health.tools.includes("web_thread_goal")}
                disabled={!health.online || busy || !!pending} act={act}/>}
            <button
              className="icon"
              title={tr("任务通知")}
              aria-label={tr("任务通知")}
              onClick={() => show("notices")}
            >
              <Bell />
            </button>
            {thread && !thread.historyOnly && (
              <button
                className="icon"
                aria-label={tr("会话操作")}
                onClick={() => setMenu(!menu)}
              >
                <Ellipsis />
              </button>
            )}
            {thread?.historyOnly && device && !grantId && id && (
              <button className="icon" title={tr("共享会话")} aria-label={tr("共享会话")} onClick={() => show("share")}>
                <Share2 size={17} />
              </button>
            )}
          </div>
          {menu && thread && !thread.historyOnly && (
            <>
              <button
                className="menuOutside"
                aria-label={tr("关闭菜单")}
                onClick={() => setMenu(false)}
              />
              <div className="actions">
                {device && !grantId && id && <button onClick={() => show("share")}><Share2 />{tr("共享会话")}</button>}
                <button onClick={() => show("rename")}>
                  <Pencil />
                  {tr("重命名")}
                </button>
                {health.tools.includes("move_thread_to_sidebar_section") && <button
                  onClick={() => void act("pin", { value: thread.pinned < 0 })}
                >
                  {thread.pinned < 0 ? <Pin /> : <PinOff />}
                  {thread.pinned < 0 ? tr("置顶") : tr("取消置顶")}
                </button>}
                {health.tools.includes("move_thread_to_project") && <button onClick={() => show("move")}>
                  <FolderInput />
                  {tr("移动到项目")}
                </button>}
                <button
                  onClick={() =>
                    void act("archive", { value: !thread.archived })
                  }
                >
                  {thread.archived ? <ArchiveRestore /> : <Archive />}
                  {thread.archived ? tr("恢复会话") : tr("归档会话")}
                </button>
                {health.tools.includes("delete_thread") && <button className="danger" onClick={() => show("delete")}>
                  <Trash2 />
                  {tr("永久删除")}
                </button>}
              </div>
            </>
          )}
        </div>
        {!device && !health.online && (
          <div className="offline">
            {tr(health.error)}
            {health.lastSync ? tr(" · 上次同步 ") + when(health.lastSync) : ""}
          </div>
        )}
        {id && newest && !!selectedDetail?.desktopQuestions?.length &&
          <DesktopQuestions key={JSON.stringify([id, newest.id, questionKey(selectedDetail.desktopQuestions)])}
            thread={id} turn={newest.id} questions={selectedDetail.desktopQuestions}
            finished={newest.status !== "inProgress"}
            disabled={!health.online || busy || !!pending || !!thread?.archived || !!thread?.historyOnly}
            refresh={() => void refreshInBackground("thread",load(id))} />}
        <CodexApprovals key={id} endpoint={approvalEndpoint} fallback={id && health.online && attention &&
          !(attention === "input" && selectedDetail?.desktopQuestions?.length) &&
          <CodexAttentionNotice kind={attention} canAnswer={hasQuestions} shared={!!grantId} managedApproval={!!approvalEndpoint} />} />
        {thread?.historyOnly && (
          <div className="pastThread">
            <div>
              <strong>{tr("只读历史会话")}</strong>
              <span>{selectedDetail?.historyUnavailable ? tr("本机历史文件暂不可读。")
                : tr("可用当前模型供应商从这段历史创建新会话。")}</span>
            </div>
            {!selectedDetail?.historyUnavailable && <button className="subtle"
              disabled={!health.online || busy || !!pending || !selectedDetail}
              onClick={() => void act("forkHistory")}>{tr("在新会话中继续")}</button>}
          </div>
        )}
        {pending && !busy && (
          <div className="pending">
            {tr("上次提交结果待确认")} <button onClick={() => void reconcile()}>{tr("重新核对")}</button>
            <button
              onClick={() => {
                if (confirm(tr("已在桌面核对结果？解除后可继续提交。")))
                  remember(null);
              }}
            >
              {tr("已手动核对")}
            </button>
          </div>
        )}
        <ConversationViewport thread={id} scroll={scroll} stick={stick} onBottom={acknowledgeVisible}>
          {id || (preview && scope !== "archive") ? (
            <article className="conversation" aria-label={title}>
              {detail?.nextCursor ? (
                <HistoryPager
                  disabled={!!historyPages.pending}
                  loading={historyPages.pending?.cursor === detail.nextCursor && !historyPages.pending.turn}
                  retry={historyPages.failed?.cursor === detail.nextCursor && !historyPages.failed.turn}
                  onLoad={button => void historyPages.load(detail.nextCursor!, undefined, button)}
                />
              ) : historyPages.boundary && <p className="historyStart">{tr("已到会话开头")}</p>}
              {detail?.turns.length ? (
                [...detail.turns].reverse().map((t) => (
                  <Fragment key={t.id}>
                    {historyPages.boundary?.turn === t.id && (
                      <div className="historyBoundary" tabIndex={-1} role="status">
                        {tr("已加载")} {historyPages.boundary.count} {tr("轮较早对话")}
                      </div>
                    )}
                    {t.nextItemCursor && (
                      <button
                        data-turn-id={t.id}
                        className="subtle"
                        disabled={!!historyPages.itemPending}
                        onClick={e => void historyPages.load(t.nextItemCursor!, t.id, e.currentTarget)}
                      >
                        {historyPages.itemPending?.turn === t.id ? tr("正在读取本轮消息…") :
                          historyPages.itemErrors.get(t.id) === t.nextItemCursor ? tr("本轮消息读取失败，点击重试") : tr("读取本轮较早消息")}
                      </button>
                    )}
                    <ConversationTurn turn={t} threadId={detail.thread.id}
                      watchFirstReply={newest?.id === t.id && health.online && !attention} />
                    {canPlan && newest?.id === t.id && t.status === "completed" && t.items.some(i => i.proposedPlan) && !thread?.archived &&
                      <div className="modeActions planActions">
                        <button disabled={!health.online || busy || !!pending || running(thread)} onClick={() => { chooseMode("plan"); input.current?.focus(); }}>{tr("继续讨论")}</button>
                        <button className="primary" disabled={!health.online || busy || !!pending || running(thread)}
                          onClick={() => void act("executePlan", { planTurn: t.id })}>{tr("按计划执行")}</button>
                      </div>}
                  </Fragment>
                ))
              ) : !preview && (
                <p className="muted">{detail?.historyUnavailable ? tr("此会话仍在本机索引中。历史文件恢复后即可打开。")
                  : detail ? tr("当前会话还没有消息") : tr("正在读取会话…")}</p>
              )}
              {selectedDetail?.questions?.map(q => <PlanQuestions key={q.token} request={q} act={act} disabled={!health.online || busy || !!pending}/>)}
              {preview && <div className="message user outgoingMessage">
                {preview.names.length > 0 && <div className="messageAttachments">{preview.names.map((name,i) =>
                  <span key={preview.files[i]}><FileText size={14}/> {name}</span>)}</div>}
                <div className="bubble">{preview.text}</div>
                <small role="status">{submitted ? busy ? tr("发送中…") : tr("等待桌面确认") : tr("已发送 · 正在同步")}</small>
              </div>}
            </article>
          ) : scope === "archive" ? (
            <ArchiveList renderRow={listRow} />
          ) : (
            <article className="home">
              <img className="heroIcon" src="/mark.svg?v=3" alt="Codex" />
              <h1>
                {group ? tr("在 {0} 中开始", group.label) : tr("从哪里开始？")}
              </h1>
              <p className="intro">
                {group
                  ? tr("发送第一条消息，开始项目会话。")
                  : tr("继续最近的工作，或选择项目开始新的会话。")}
              </p>
              {!group && projects.length > 0 && (
                <>
                  <div className="sectionTitle">
                    <FolderGit2 />
                    {tr("项目")}
                    <button onClick={() => show("projects")}>
                      {tr("全部项目")} <ArrowUpRight size={13} />
                    </button>
                  </div>
                  <div className="projectGrid">
                    {projects.slice(0, 3).map((p, i) => (
                      <button
                        key={p.projectId}
                        className={"projectCard c" + i}
                        onClick={() => open(null, p.projectId)}
                      >
                        <div className="projectIcon">
                          <FolderOpen size={19} />
                        </div>
                        <strong>{p.label}</strong>
                        <small>
                          {
                            active.filter((t) => t.projectId === p.projectId)
                              .length
                          }{" "}
                          {tr("个会话")}
                        </small>
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="sectionTitle">
                <Clock3 />
                {tr("最近会话")}
              </div>
              <div className="list">
                {active
                  .filter((t) => !project || t.projectId === project)
                  .slice(0, 5)
                  .map(listRow)}
              </div>
            </article>
          )}
        </ConversationViewport>
        {scope !== "archive" && !thread?.historyOnly && (
          <footer>
            <div className="composer">
              <DraftAttachments files={visibleFiles} uploadingImage={uploadingImage}
                remove={fileId => saveFiles(files.filter(f => f.id !== fileId))} />
              <textarea
                aria-label={tr("消息")}
                aria-describedby={waitingForTurn ? "composer-running" : undefined}
                placeholder={
                  thread?.archived
                    ? tr("恢复会话后可以继续聊天")
                    : waitingForTurn
                      ? tr("可以先写草稿…")
                      : threadRunning ? tr("给当前会话追加消息…") : tr("给 Codex 发送消息…")
                }
                ref={input}
                value={showDraft ? draft : ""}
                disabled={!!thread?.archived}
                rows={2}
                onPaste={e => pasteAttachments(e, attach, setFeedback)}
                onChange={(e) => {
                  if (submitted && editedRequest !== submitted.request) {
                    sessionStorage.setItem(submittedKey + ":edited", "1");
                    setEditedRequest(submitted.request);
                  }
                  edit(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    matchMedia("(pointer:fine)").matches
                  ) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              {waitingForTurn && (
                <p id="composer-running" className="composerRunning" role="status">
                  {tr("更新接入端后可在任务处理中发送消息")}
                </p>
              )}
              <div className="composeBar">
                <input
                  hidden
                  ref={picker}
                  type="file"
                  multiple
                  accept={codexAccept}
                  onChange={(e) => void attach(e.target.files)}
                />
                <button
                  className="icon"
                  aria-label={tr("添加附件")}
                  title={tr("添加附件，也可在输入框粘贴图片或文件。最多 6 个，每个 20 MB")}
                  disabled={uploading || !health.online}
                  onClick={() => picker.current?.click()}
                >
                  {uploading ? <LoaderCircle className="spin" /> : <Plus />}
                </button>
                <span className="vline" />
                {canPlan && <select className="modeSelect" aria-label={tr("会话模式")} value={mode}
                  disabled={busy || !!pending || threadRunning || !health.online || !!thread?.archived}
                  onChange={e => chooseMode(e.target.value)}>
                  <option value="default">{tr("普通")}</option><option value="plan">{tr("计划")}</option>
                </select>}
                <button
                  className="projectSelect"
                  disabled={!!id}
                  onClick={() => show("projects")}
                >
                  <Folder size={14} />
                  <span>{group?.label || tr("无项目")}</span>
                  {!id && <ChevronDown size={13} />}
                </button>
                <button
                  className="modelName"
                  aria-label={tr("选择模型与推理强度")}
                  title={modelName + (level ? " · " + level : "")}
                  disabled={busy || !!thread?.archived || !health.online}
                  onClick={() => show("models")}
                >
                  <Cpu size={14} />
                  <span>{modelName}</span>
                  {level && <small>{level}</small>}
                  <ChevronDown size={12} />
                </button>
                <button
                  className="submit"
                  aria-label={tr("发送消息")}
                  aria-describedby={waitingForTurn ? "composer-running" : undefined}
                  data-waiting={waitingForTurn || undefined}
                  disabled={!canSend}
                  onClick={send}
                >
                  {busy || waitingForTurn ? <LoaderCircle className="spin" aria-hidden="true" /> : <ArrowUp />}
                </button>
              </div>
            </div>
          </footer>
        )}
      </main>
      {feedback && (
        <div className="toast" role="status">
          {tr(feedback)}
          <button
            className="icon"
            aria-label={tr("关闭提示")}
            onClick={() => setFeedback("")}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {modal === "share" && device && !grantId && id &&
        <ShareCodexDialog key={id} device={device} thread={id} close={() => setModal("")} />}
      {modal && modal !== "share" && (
        <Modal
          title={
            (
              {
                projects: tr("选择项目"),
                models: tr("模型与推理强度"),
                search: tr("搜索会话"),
                notices: tr("任务通知"),
                rename: tr("重命名会话"),
                move: tr("移动到项目"),
                delete: tr("永久删除会话"),
              } as Record<string, string>
            )[modal]
          }
          close={() => setModal("")}
        >
          {modal === "models" &&
            (catalog.models.length && modelFields.includes("model") ? (
              <ModelPicker
                models={catalog.models}
                current={{
                  model: settings?.model,
                  thinking: settings?.reasoningEffort,
                }}
                choice={modelChoice}
                allowEffort={modelFields.includes("thinking")}
                apply={(value) => {
                  setModelChoice(value);
                  setModal("");
                }}
              />
            ) : (
              <p className="muted">
                {tr("当前桌面未提供可选模型。发送消息将沿用桌面设置。")}
              </p>
            ))}
          {modal === "projects" && (
            <div className="modalList">
              {[...projects, { projectId: "", label: tr("无项目"), path: "" }].map(
                (p) => (
                  <button
                    key={p.projectId}
                    onClick={() => {
                      if (!id) {
                        open(null, p.projectId || null);
                        setScope("home");
                      } else open(null, p.projectId || null);
                    }}
                  >
                    <Folder />
                    {p.label}
                    <ChevronRight />
                  </button>
                ),
              )}
            </div>
          )}
          {modal === "search" && (
            <>
              <input
                autoFocus
                placeholder={tr("搜索标题或项目…")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <button aria-pressed={searchArchives} className="subtle" onClick={() => setSearchArchives(!searchArchives)}>
                {searchArchives ? tr("仅搜索未归档会话") : tr("包含已归档会话")}
              </button>
              {searchArchives && !archiveMatches && <p role="status">{tr("正在读取归档会话…")}</p>}
              <div className="searchResults">
                {[...threads, ...(searchArchives ? archiveMatches || [] : [])]
                  .filter((t) =>
                    (
                      t.title +
                      (projects.find((p) => p.projectId === t.projectId)
                        ?.label || "")
                    )
                      .toLowerCase()
                      .includes(query.toLowerCase()),
                  )
                  .map(listRow)}
              </div>
            </>
          )}
          {modal === "notices" && (
            <>
              {device ? null : window.isSecureContext ? (
                <button
                  className="subtle"
                  onClick={() =>
                    void enablePush(publicKey)
                      .then(() => {
                        setPushActive(true);
                        setFeedback(tr("已开启浏览器推送"));
                      })
                      .catch(status)
                  }
                >
                  {pushActive ? <Check size={15} /> : <Bell size={15} />}{" "}
                  {pushActive ? tr("已订阅浏览器通知") : tr("开启浏览器通知")}
                </button>
              ) : (
                <p className="muted">
                  {tr("已开启站内通知。手机锁屏推送需要 HTTPS。")}
                </p>
              )}
              {!events?.length && (
                <div className="empty">
                  <Inbox />
                  {tr("暂无任务通知")}
                </div>
              )}
              {events?.map((n) => (
                <button
                  className="notice"
                  key={n.id}
                  onClick={() => open(n.thread)}
                >
                  {tr(n.state)}
                  <strong>
                    {threads.find((t) => t.id === n.thread)?.title || tr("会话")}
                  </strong>
                  <time>{when(n.created)}</time>
                </button>
              ))}
            </>
          )}
          {modal === "rename" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void act("rename", { title: field });
              }}
            >
              <input
                autoFocus
                required
                maxLength={160}
                value={field}
                onChange={(e) => setField(e.target.value)}
              />
              <button className="solid">{tr("保存标题")}</button>
            </form>
          )}
          {modal === "move" && (
            <>
              <select value={field} onChange={(e) => setField(e.target.value)}>
                <option value="">{tr("无项目")}</option>
                {projects.map((p) => (
                  <option key={p.projectId} value={p.projectId}>
                    {p.label}
                  </option>
                ))}
              </select>
              <button
                className="solid"
                onClick={() => void act("move", { projectId: field || null })}
              >
                {tr("移动会话")}
              </button>
            </>
          )}
          {modal === "delete" && (
            <>
              <p>
                {tr("删除「{0}」也会删除关联子会话。提交后，请在 Codex 桌面确认。", thread?.title ?? "")}
              </p>
              <button
                className="solid destructive"
                onClick={() =>
                  void act("delete", { confirmTitle: thread?.title })
                }
              >
                {tr("请求永久删除")}
              </button>
            </>
          )}
        </Modal>
      )}
    </div>
  );
}
