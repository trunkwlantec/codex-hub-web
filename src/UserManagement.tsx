import { tr, locale } from "./i18n.ts";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  KeyRound,
  Monitor,
  Plus,
  Search,
  Settings,
  Trash2,
  Users,
} from "lucide-react";
import { Modal } from "./Modal";
import { ChangePasswordDialog } from "./ChangePasswordDialog";
import { SettingsMenu } from "./SettingsMenu";
import { api } from "./api";
import "./admin.css";

interface Account {
  id: string;
  name: string;
  deviceCount: number;
  onlineDeviceCount: number;
  createdAt: number | null;
  lastLogin: number | null;
  online: boolean;
}
type Action =
  { type: "create" } | { type: "reset" | "delete"; account: Account };
const date = () => new Intl.DateTimeFormat(locale(), {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const dateTime = () => new Intl.DateTimeFormat(locale(), {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
function calendarDay(time: number) {
  const day = new Date(time);
  return Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) / 86_400_000;
}
function recentLogin(time: number, now: number) {
  const elapsed = Math.max(0, now - time);
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return tr("刚刚");
  if (minutes < 60) return minutes + tr("分钟前");
  if (elapsed <= 86_400_000) return Math.floor(minutes / 60) + tr("小时前");
  switch (calendarDay(now) - calendarDay(time)) {
    case 1: return tr("昨天");
    case 2: return tr("前天");
    default: return dateTime().format(time);
  }
}
const size = 10;
export function UserManagement({
  user,
  exit,
}: {
  user: { name: string };
  exit: () => void;
}) {
  const [users, setUsers] = useState<Account[] | null>(null);
  const [query, setQuery] = useState(""),
    [page, setPage] = useState(1);
  const [action, setAction] = useState<Action | null>(null);
  const [accountDialog, setAccountDialog] = useState<"settings" | "password" | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [formError, setFormError] = useState(""),
    [message, setMessage] = useState("");
  const revision = useRef(0);
  const refresh = useCallback(async (background = false) => {
    const seq = ++revision.current;
    try {
      const r = await api<{ users: Account[] }>("users", undefined, "/api/", AbortSignal.timeout(8_000));
      if (seq !== revision.current) return;
      setUsers(r.users);
      setError("");
    } catch (e: any) {
      if (seq !== revision.current) return;
      if (e.status === 401) exit();
      else if (!background) setError(e.message);
    }
  }, [exit]);
  useEffect(() => {
    void refresh();
    function poll() {
      if (!document.hidden) void refresh(true);
    }
    const timer = setInterval(poll, 10_000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      revision.current++;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [refresh]);
  const now = Date.now();
  const filtered = (users || []).filter((u) =>
    u.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const pages = Math.max(1, Math.ceil(filtered.length / size)),
    current = Math.min(page, pages);
  const offset = (current - 1) * size;
  function begin(next: Action) {
    setAction(next);
    setFormError("");
    setMessage("");
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!action || busy) return;
    const data = new FormData(e.currentTarget),
      password = String(data.get("password") || "");
    if (action.type === "reset" && password !== data.get("confirm")) {
      setFormError(tr("两次输入的密码不一致"));
      return;
    }
    setBusy(true);
    setFormError("");
    try {
      if (action.type === "create") {
        const name = String(data.get("name") || "").trim();
        await api("users", { name, password });
        setQuery("");
        setPage(1);
        setMessage(tr("已创建用户「{0}」", name));
      } else {
        const remove = action.type === "delete";
        await api(
          "users/" +
            action.account.id +
            (remove ? "/delete" : "/reset-password"),
          remove ? {} : { password },
        );
        setMessage(
          remove
            ? tr("已删除用户「{0}」", action.account.name)
            : tr("已重置「{0}」的密码", action.account.name),
        );
      }
      setAction(null);
      await refresh();
    } catch (e: any) {
      if (e.status === 401) exit();
      else setFormError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    setAccountDialog(null);
    try {
      await api("logout", {});
      history.replaceState({}, "", location.pathname);
      exit();
    } catch (e: any) {
      setError(e.message);
    }
  }
  return (
    <div className="adminPage">
      <header className="adminBar">
        <div className="adminBarInner">
          <div className="adminBrand">
            <img src="/mark.svg?v=3" alt="" width="31" height="31" />
            <strong>AI Hub Web</strong>
            <span className="adminBrandSep">/</span>
            <span>{tr("管理后台")}</span>
          </div>
          <button className="adminAccountAction" aria-label={tr("设置")} title={tr("设置")} aria-haspopup="dialog"
            aria-expanded={accountDialog === "settings"} onClick={() => setAccountDialog("settings")}>
            <Settings size={18} aria-hidden="true" />
          </button>
        </div>
      </header>
      <main className="adminMain">
        <div className="adminTitle">
          <div>
            <h1>{tr("用户管理")}</h1>
            <p>{tr("管理普通用户的账号和访问权限。")}</p>
          </div>
          <button
            className="adminPrimary"
            onClick={() => begin({ type: "create" })}
          >
            <Plus size={17} />
            {tr("新增用户")}
          </button>
        </div>
        {error && (
          <div className="adminError" role="alert">
            {error} <button onClick={() => void refresh()}>{tr("重试")}</button>
          </div>
        )}
        {message && (
          <div className="adminSuccess" role="status">
            <CheckCircle2 size={17} />
            {message}
          </div>
        )}
        <section className="adminList" aria-label={tr("用户列表")}>
          <div className="adminTools">
            <h2>{tr("用户列表")}{users && <small>{users.length}</small>}</h2>
            <label className="adminSearch">
              <Search size={16} />
              <input
                type="search"
                aria-label={tr("搜索账号")}
                placeholder={tr("搜索账号")}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
              />
            </label>
          </div>
          <table className="adminTable">
            <thead>
              <tr>
                <th>{tr("账号")}</th>
                <th>{tr("已绑定 Codex")}</th>
                <th>{tr("创建日期")}</th>
                <th>{tr("最近登录")}</th>
                <th>{tr("操作")}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.slice(offset, offset + size).map((u) => (
                <tr key={u.id}>
                  <td className="adminName">
                    <div className="adminIdentity">
                      <span className="userAvatar" aria-hidden="true">
                        {Array.from(u.name)[0]?.toUpperCase()}
                      </span>
                      <div>
                        <strong>{u.name}</strong>
                        <span className="adminPresence" data-online={u.online}
                          title={tr("近 90 秒内有网页连接活动的账号显示为在线")}>
                          {u.online ? tr("在线") : tr("离线")}
                        </span>
                      </div>
                    </div>
                  </td>
                  <td data-label={tr("已绑定 Codex")}>
                    <span className="adminDevices">
                      <Monitor size={15} aria-hidden="true" />
                      <span>{u.deviceCount} {tr("个")}</span>
                      <span className="adminPresence" data-online={u.onlineDeviceCount > 0}>
                        {u.onlineDeviceCount} {tr("个在线")}
                      </span>
                    </span>
                  </td>
                  <td data-label={tr("创建日期")}>
                    {u.createdAt ? date().format(u.createdAt) : tr("暂无记录")}
                  </td>
                  <td data-label={tr("最近登录")}>
                    {u.lastLogin === null ? tr("暂无记录") :
                      <time dateTime={new Date(u.lastLogin).toISOString()} title={dateTime().format(u.lastLogin)}>
                        {recentLogin(u.lastLogin, now)}
                      </time>}
                  </td>
                  <td className="adminActions">
                    <button
                      onClick={() => begin({ type: "reset", account: u })}
                    >
                      <KeyRound size={15} />
                      {tr("重置密码")}
                    </button>
                    <button
                      className="adminDelete"
                      onClick={() => begin({ type: "delete", account: u })}
                    >
                      <Trash2 size={15} />
                      {tr("删除")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!filtered.length && (
            <div className="adminEmpty">
              <Users size={27} />
              <span>
                {users === null
                  ? error
                    ? tr("用户列表加载失败")
                    : tr("正在读取用户…")
                  : query.trim()
                    ? tr("没有匹配的账号")
                    : tr("还没有普通用户")}
              </span>
            </div>
          )}
          {users && (
            <div className="adminListFooter">
              <span>
                {filtered.length
                  ? tr("显示 ") +
                    (offset + 1) +
                    "–" +
                    Math.min(offset + size, filtered.length) +
                    tr(" 条，共 ") +
                    filtered.length +
                    tr(" 条")
                  : tr("共 0 条")}
              </span>
              {pages > 1 && (
                <div>
                  <button
                    aria-label={tr("上一页")}
                    disabled={current === 1}
                    onClick={() => setPage(current - 1)}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <span>
                    {current} / {pages}
                  </span>
                  <button
                    aria-label={tr("下一页")}
                    disabled={current === pages}
                    onClick={() => setPage(current + 1)}
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      </main>
      {accountDialog === "settings" && <SettingsMenu account={user.name} close={() => setAccountDialog(null)}
        changePassword={() => setAccountDialog("password")} logout={() => void logout()} />}
      {accountDialog === "password" && <ChangePasswordDialog account={user.name} close={() => setAccountDialog("settings")} exit={exit} />}
      {action && (
        <Modal
          title={
            action.type === "create"
              ? tr("新增用户")
              : action.type === "reset"
                ? tr("重置密码")
                : tr("删除用户")
          }
          close={() => {
            if (!busy) setAction(null);
          }}
          className="portalModal adminDialog"
        >
          <form onSubmit={submit} className="portalForm">
            {action.type === "create" && (
              <label>
                {tr("账号")}
                <input
                  name="name"
                  required
                  maxLength={48}
                  autoFocus
                  autoComplete="off"
                />
              </label>
            )}
            {action.type === "delete" ? (
              <p>
                {tr("确认删除账号")} <strong>{action.account.name}</strong>
                {tr("？删除后该用户将退出登录，绑定的")} {action.account.deviceCount}{" "}
                {tr("个 Codex 实例将解除绑定。此操作无法撤销。")}
              </p>
            ) : (
              <>
                {action.type === "reset" && (
                  <p>
                    {tr("为")} <strong>{action.account.name}</strong>{" "}
                    {tr("设置新密码。该用户需要重新登录，已绑定的 Codex 可以继续使用。")}
                  </p>
                )}
                <label>
                  {action.type === "create" ? tr("密码") : tr("新密码")}
                  <input
                    name="password"
                    type="password"
                    required
                    minLength={12}
                    maxLength={256}
                    placeholder={tr("至少 12 位")}
                    autoComplete="new-password"
                    autoFocus={action.type === "reset"}
                  />
                </label>
                {action.type === "reset" && (
                  <label>
                    {tr("确认新密码")}
                    <input
                      name="confirm"
                      type="password"
                      required
                      minLength={12}
                      maxLength={256}
                      autoComplete="new-password"
                    />
                  </label>
                )}
              </>
            )}
            {formError && <p role="alert">{formError}</p>}
            <div className="adminDialogFoot">
              <button
                className="adminCancel"
                type="button"
                disabled={busy}
                onClick={() => setAction(null)}
              >
                {tr("取消")}
              </button>
              <button
                className={
                  action.type === "delete" ? "adminDanger" : "adminPrimary"
                }
                disabled={busy}
              >
                {busy
                  ? tr("正在保存…")
                  : action.type === "create"
                    ? tr("创建账号")
                    : action.type === "reset"
                      ? tr("保存新密码")
                      : tr("确认删除")}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
