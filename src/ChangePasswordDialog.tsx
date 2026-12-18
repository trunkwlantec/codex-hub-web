import { tr } from "./i18n.ts";
import { useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { api } from "./api";
import { Modal } from "./Modal";

export function ChangePasswordDialog({ account, close, exit }: {
  account: string; close: () => void; exit: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const newPassword = fields.get("newPassword");
    if (newPassword !== fields.get("confirm")) {
      setError(tr("两次输入的新密码不一致"));
      return;
    }
    setError("");
    setBusy(true);
    try {
      await api("account/password", { currentPassword: fields.get("currentPassword"), newPassword });
      setSaved(true);
    } catch (e: any) {
      if (e.status === 401) exit();
      else setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={tr("修改密码")} className="portalModal passwordDialog" titleIcon={<KeyRound size={20} />}
      close={() => { if (!busy) close(); }}>
      {saved ? <>
        <p role="status">{tr("密码已修改。当前浏览器已保持登录，其他登录会话已退出。")}</p>
        <div className="passwordActions"><button className="portalButton" autoFocus onClick={close}>{tr("完成")}</button></div>
      </> : <form className="portalForm" onSubmit={submit}>
        <p className="accountName">{tr("当前账号 ·")} <strong>{account}</strong></p>
        <input type="hidden" name="username" autoComplete="username" value={account} />
        <label>{tr("当前密码")}<input name="currentPassword" type="password" autoComplete="current-password"
          maxLength={256} required autoFocus /></label>
        <label>{tr("新密码")}<input name="newPassword" type="password" autoComplete="new-password"
          minLength={12} maxLength={256} placeholder={tr("12 至 256 个字符")} required /></label>
        <label>{tr("确认新密码")}<input name="confirm" type="password" autoComplete="new-password"
          minLength={12} maxLength={256} required /></label>
        {error && <p role="alert">{error}</p>}
        <div className="passwordActions">
          <button type="button" className="plainButton" disabled={busy} onClick={close}>{tr("取消")}</button>
          <button className="portalButton" disabled={busy}>{busy ? tr("正在保存…") : tr("保存新密码")}</button>
        </div>
      </form>}
    </Modal>
  );
}
