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
  return <Modal title="设置" close={close} className="settingsMenu">
    <p className="settingsMenuAccount">当前账号 <strong>{account}</strong></p>
    <div className="settingsMenuItems">
      <button onClick={changePassword}><KeyRound size={17} aria-hidden="true" />修改密码</button>
      {children}
      <button className="settingsMenuLogout" onClick={logout}><LogOut size={17} aria-hidden="true" />退出登录</button>
    </div>
  </Modal>;
}
