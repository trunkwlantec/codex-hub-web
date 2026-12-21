import { LanguageSwitch } from "./LanguageSwitch";
import { tr } from "./i18n.ts";
import type { ReactNode } from "react";
import { KeyRound, Languages, LogOut } from "lucide-react";
import { Modal } from "./Modal";

export function SettingsMenu({ account, context, close, changePassword, logout, children }: {
  account: string;
  context?: { label: string; name: string; icon: ReactNode; actions: ReactNode };
  close: () => void;
  changePassword: () => void;
  logout: () => void;
  children?: ReactNode;
}) {
  return <Modal title={tr("设置")} close={close} className="settingsMenu">
    {context && <div className="settingsContext" role="group" aria-label={context.label}>
      <div className="settingsContextInfo">
        {context.icon}
        <div>
          <h3>{context.label}</h3>
          <strong title={context.name}>{context.name}</strong>
        </div>
      </div>
      <div className="settingsContextActions">{context.actions}</div>
    </div>}
    <div className="settingsMenuItems" role="group" aria-label={tr("全局设置")}>
      {children && <h3>{tr("全局设置")}</h3>}
      {children}
      <div className="settingsLanguage">
        <Languages size={17} aria-hidden="true" />{tr("语言")}
        <LanguageSwitch />
      </div>
      <button onClick={changePassword}><KeyRound size={17} aria-hidden="true" />{tr("修改密码")}</button>
    </div>
    <div className="settingsMenuBottom">
      <p className="settingsMenuAccount">{tr("当前账号")} <strong title={account}>{account}</strong></p>
      <button className="settingsMenuLogout" onClick={logout}><LogOut size={17} aria-hidden="true" />{tr("退出登录")}</button>
    </div>
  </Modal>;
}
