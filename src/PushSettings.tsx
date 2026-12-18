import { tr } from "./i18n.ts";
import { useEffect, useState } from "react";
import { Bell, CheckCircle2, CircleHelp, ShieldCheck, TriangleAlert, Send } from "lucide-react";
import { pushKinds, pushLabels, type PushInfo, type PushKind } from "../shared/push";
import { Modal } from "./Modal";
import { api } from "./api";
import { whileVisible } from "./foreground";

const icons = { complete: CheckCircle2, input: CircleHelp, approval: ShieldCheck, failed: TriangleAlert };
const supported = () => window.isSecureContext && "serviceWorker" in navigator &&
  "PushManager" in window && "Notification" in window;
const changed = "aihub-notifications";

// Report only the current conversation, never the URL, search terms or drafts.
export function usePushFocus(user: string) {
  useEffect(() => {
    if (!supported()) return;
    let active = false, stopped = false, last = "", sent = 0;
    const report = (inFront: boolean) => {
      if (!active) return;
      const q = new URL(location.href).searchParams;
      const focused = inFront && document.visibilityState === "visible" && document.hasFocus() && q.get("device") && q.get("thread");
      const view = focused ? JSON.stringify({ device:q.get("device"), thread:q.get("thread"), tool:q.get("tool") || "codex" }) : "{}";
      if (view === last && (!focused || Date.now() - sent < 3000)) return;
      last = view;
      sent = Date.now();
      void fetch("/api/push/focus", { method: "POST", keepalive: true, body: view,
        headers: { "content-type":"application/json", "x-codex-web":"1" } }).catch(() => {});
    };
    const update = () => report(true);
    const release = () => report(false);
    const sync = () => {
      if (Notification.permission !== "granted") { active = false; return; }
      void api<PushInfo>("push").then(info => {
        if (stopped) return;
        active = info.enabled;
        last = "";
        update();
      }).catch(() => {});
    };
    sync();
    const stop = whileVisible(() => {
      update();
      const timer = setInterval(update, 1100);
      return () => { clearInterval(timer); release(); };
    }, false);
    window.addEventListener(changed, sync);
    window.addEventListener("focus", update);
    window.addEventListener("blur", release);
    return () => {
      stopped = true;
      stop();
      window.removeEventListener(changed, sync);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", release);
    };
  }, [user]);
}

export function PushSettingsDialog({ close }: { close: () => void }) {
  const [info, setInfo] = useState<PushInfo>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const blocked = supported() && Notification.permission === "denied";
  useEffect(() => {
    if (!supported()) return;
    void api<PushInfo>("push").then(async data => {
      const registration = await navigator.serviceWorker.getRegistration("/");
      const subscription = await registration?.pushManager.getSubscription();
      setInfo({ ...data, enabled: data.enabled && !!subscription && Notification.permission === "granted" });
    }).catch(() => setError(tr("无法读取通知设置，请稍后重试。")));
  }, []);
  async function perform(run: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await run(); }
    catch (e) { setError(e instanceof Error ? e.message : tr("未能保存，请重试")); }
    finally { setBusy(false); }
  }
  async function save(body: unknown) {
    setInfo(await api<PushInfo>("push", body));
    window.dispatchEvent(new Event(changed));
  }
  async function toggle() {
    if (!info) return;
    if (info.enabled) {
      await save({ enabled: false });
      return;
    }
    if (await Notification.requestPermission() !== "granted")
      throw Error(tr("请允许此网站发送通知。"));
    const reg = await navigator.serviceWorker.register("/portal-sw.js", {scope:"/"});
    await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(info.publicKey.replace(/-/g, "+").replace(/_/g, "/")), ch => ch.charCodeAt(0));
    let sub = await reg.pushManager.getSubscription();
    if (sub && String(new Uint8Array(sub.options.applicationServerKey || [])) !== String(key)) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await save({ enabled: true, settings: info.settings, subscription: sub.toJSON() });
    setNotice(tr("已开启。可发送测试通知，检查系统是否允许显示。"));
  }
  function change(kind: PushKind) {
    if (info) void perform(() => save({ settings: { ...info.settings, [kind]: !info.settings[kind] } }));
  }
  return <Modal title={tr("消息通知")} close={close} className="pushDialog">
    {!supported() ? <p role="status">{tr("请在支持系统通知的浏览器中通过 HTTPS 打开 AI Hub Web。")}</p> : <>
      <div className="pushMain">
        <Bell size={20} />
        <div><strong>{tr("系统通知")}</strong><small>{tr("仅当前浏览器和登录会话生效")}</small></div>
        <button className="pushSwitch" role="switch" aria-label={tr("系统通知")} aria-checked={!!info?.enabled}
          disabled={busy || !info || blocked} onClick={() => void perform(toggle)} />
      </div>
      {blocked && <p role="status">{tr("通知已被阻止。请在 Chrome 的网站设置中允许通知，然后刷新页面。")}</p>}
      <div className="pushChoices">
        {pushKinds.map(kind => {
          const Icon = icons[kind];
          return <button key={kind} role="switch" aria-checked={!!info?.enabled && info.settings[kind]}
            disabled={busy || !info?.enabled} onClick={() => change(kind)}>
            <Icon size={17}/>{tr(pushLabels[kind])}<span className="pushSwitch" aria-hidden="true"/>
          </button>;
        })}
      </div>
      <p className="pushHint">{tr("当前正在查看的会话不提醒。通知可能显示智能体和会话名称，不包含消息正文。退出登录后停止推送。")}</p>
      <button className="portalButton" disabled={busy || !info?.enabled} onClick={() => void perform(async () => {
        await api("push/test", {});
        setNotice(tr("测试通知已发送。若未显示，请检查系统通知和勿扰模式。"));
      })}><Send size={15}/>{tr("发送测试通知")}</button>
      {notice && <p role="status">{notice}</p>}
    </>}
    {error && <p role="alert">{error}</p>}
  </Modal>;
}
