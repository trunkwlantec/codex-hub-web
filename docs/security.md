# Operator checklist

Codex Hub provides remote access to a Windows user's Codex environment. Use a private, trusted deployment. A portal administrator can reset passwords. A server operator who controls the code or TLS proxy can read traffic and alter downloads.

- HTTP is for isolated testing only. Passwords, codes, device tokens, chats and downloads travel in cleartext. Do not forward a LAN port to the internet. A proxy or NAT may conceal the actual peer address. Use host firewall rules and never rely on address checks alone.
- For production, require HTTPS and WSS. Expose only the TLS entry point. Disable caching of authenticated content and downloads at any CDN. Preserve WebSocket upgrades. Restrict traffic with a VPN or an allowlist. Account/password login alone provides no second factor.
- Use a dedicated Windows account with the minimum permissions needed for projects. Keep approval on the desktop unless you trust the HTTPS portal to relay command details, file changes and decisions. Only the pairing account can approve. Review the per-user hook in Codex before trusting it. Review requested file and command access before approval. Never forward the standalone workbench port.
- Issue separate accounts and unique passwords. Share one thread read-only when practical. Interactive thread access allows messages that may trigger local tools. Sharing a Codex instance can expose other projects, files and future sessions on that instance. Revoke grants promptly.
- A shared chat can show images linked in Codex replies, including earlier screenshots. Review them before sharing. The Windows client serves raster previews up to 20 MB from the project or the chat’s own visualization folder.
- Verify the server address on the Windows host. Keep the pairing code private. If a host or binding is lost, revoke it in the portal and issue a new code. Closing the GUI disconnects the host but leaves the credential on disk.
- Protect SQLite, backups, connector data, browser profiles and logs. Keep secrets outside source directories and build contexts. Avoid credentials or signed links in custom tabs. Clear browser site data on a shared machine after signing out.
- Keep the host, Node.js, dependencies and images patched. Test restores. Review access after every restore or incident. Restrict build and publishing permissions to trusted maintainers.

## 中文清单

默认使用桌面审批。仅在信任 HTTPS 服务端可中转命令、文件变更和审批决定时启用网页审批。请先在 Codex 中审查当前用户的钩子。只有绑定账号可审批。

服务端可见中转内容，管理员能重置用户密码。请使用可信服务器、HTTPS、独立账号和网络访问限制，避免把单机端口或数据库暴露到公网。建议只读共享单个会话。对方也能看到回复中的图片，分享前请检查历史截图。接入端只预览项目或当前会话专属可视化目录中的位图，单张上限为 20 MB。允许操作的用户可通过消息触发本机工具，共享某个 Codex 还可能让对方访问该 Codex 的其他项目、文件和后续会话。丢失设备时请立即解绑，复查所有共享授权。不要上传日志、令牌、浏览器数据、接入码、会话截图或真实项目文件作为公开问题示例。
