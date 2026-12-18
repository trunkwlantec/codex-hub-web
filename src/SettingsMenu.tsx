import { LanguageSwitch } from "./LanguageSwitch";
import { tr } from "./i18n.ts";
import type { ReactNode } from "react";
import { KeyRound, LogOut } from "lucide-react";
import { Modal } from "./Modal";

export function SettingsMenu({ account, close, changePassword, logout, children }: {
  account: string;
  close: () => void;
  changePassword: () => void;
  logout: () => void;
  children?: ReactNode;
}) {
  return <Modal title={tr("设置")} close={close} className="settingsMenu">
    <p className="settingsMenuAccount">{tr("当前账号")} <strong>{account}</strong></p>
    <LanguageSwitch />
    <div className="settingsMenuItems">
      <button onClick={changePassword}><KeyRound size={17} aria-hidden="true" />{tr("修改密码")}</button>
      {children}
      <button className="settingsMenuLogout" onClick={logout}><LogOut size={17} aria-hidden="true" />{tr("退出登录")}</button>
    </div>
  </Modal>;
}
