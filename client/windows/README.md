# Codex Hub Client 0.8.4 · Windows

**Codex Hub Client currently runs on Windows only.** On macOS, limitations in the Codex Desktop interface can prevent you from sending messages when switching between the web and desktop in the same chat. We’ve paused Mac client support. You can still use a browser on a Mac or phone to access a connected Windows machine.

Install Node.js 24 or later and sign into Codex Desktop. Extract the entire ZIP under your own Windows account. Keep the app folder next to Codex Hub Client.exe.

The client and portal default to Chinese. Select **English** in the client’s upper-right corner and on the web sign-in page or in Settings. Your choices are saved separately.

1. In your own Codex Hub portal, sign in as a regular user. Select Settings → Add Codex to generate a one-time pairing code.
2. Run Codex Hub Client.exe. Choose Pair & connect. Check the destination. For the generic build enter your server's HTTPS or trusted LAN HTTP origin and the code. A download from the portal already has its origin.
3. Minimize to stay online. Closing the window disconnects this host. Reopen the app and choose Connect to reconnect. Select Rebind only to change the binding.

**Optional web approval (HTTPS only).** Desktop approval is the default. Select **Approval · Off** to enable it, then review the **Codex Hub · Web approval** hook in Codex Settings → Hooks before trusting it. Commands, paths and edits pass through your server. Only the pairing account can approve. Select **Approval · On** to disable it. After 90 seconds or a disconnect, check the desktop.

Only pair with a server you trust. Its operators can relay messages and access files under your Windows account's permissions. Never send device.json, logs or a pairing code to support. This build is unsigned. Verify the release SHA-256 before running it.

## 中文

**Codex Hub Client 目前仅支持 Windows。** 受 macOS 版 Codex 桌面接口限制，网页和桌面接续同一会话时可能无法发送消息，因此暂不提供 Mac 接入端。Mac 和手机仍可通过浏览器访问已接入的 Windows 主机。

安装 Node.js 24 或更高版本，登录 Windows Codex 桌面版。将 ZIP 完整解压到可写目录，保留 app 子目录。

接入端和网页默认使用中文。接入端右上角、网页登录页和设置菜单均可切换语言，两个界面分别保存偏好。

1. 用普通账号打开自建站，选择「设置 → 添加Codex」，生成 10 分钟内有效的一次性接入码。
2. 双击 Codex Hub Client.exe，选择「绑定并连接」。通用包填写 HTTPS 或可信局域网 HTTP 地址和接入码，从自建站下载的包只需填写接入码。请核对服务地址。
3. 最小化可保持连接，关闭窗口即断开。下次启动选择「开始连接」，换站才需要「重新绑定」。升级时退出旧进程，用同一 Windows 账号运行新版。
4. 开源版沿用原有的数据目录 %LOCALAPPDATA%\AIHubWebOSS，升级时请保留该目录。请勿公开其中的凭据、日志和附件。解绑请在网页端操作。

**网页审批（仅 HTTPS，可选）** 默认在桌面审批。点击「网页审批 · 关」开启后，请在 Codex 设置 → Hooks 中审查并按需信任「Codex Hub · Web approval」。命令、路径及变更内容经服务端转发，仅绑定账号可审批。点击「网页审批 · 开」可关闭。断线或 90 秒未处理时请回到桌面查看。

仅连接可信服务器。共享某个 Codex 后，接收者可以发送指令，可能修改这台主机上的文件。异步提问通过普通会话消息回复，部分原生确认仍需要桌面操作。

### HTTP / HTTPS

Prefer HTTPS. HTTP exposes credentials, chats and files. Only loopback, private IPv4 and IPv6 ULA addresses work over HTTP by default. For example, enter `http://192.168.1.100:8080` without a path. Public HTTP requires `PORTAL_ALLOW_PUBLIC_HTTP=1` on both the server and in the client's `app/.env`. Restart after changing the setting.

建议使用 HTTPS。HTTP 会明文传输凭据、会话和文件，默认仅支持回环地址、私有 IPv4 和 IPv6 ULA 地址。示例为 `http://192.168.1.100:8080`，不带路径。公网 HTTP 需要在服务端和接入端的 `app/.env` 分别设置 `PORTAL_ALLOW_PUBLIC_HTTP=1`，改完后重启。
