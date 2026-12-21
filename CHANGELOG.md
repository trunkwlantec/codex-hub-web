# Changelog

## 0.8.14

### What changed

- Answer questions from the card above the composer. Pick an option or write a reply, then send it without disturbing your draft or attachments. Skip and reopen the latest question without posting a message.
- Open **+** to attach files, review a plan before implementation or set a goal. The active mode appears next to the button. Track a goal’s progress, time and token usage in the chat.
- Find chats grouped by sender in **Shared with me**. Personal and shared chats use the same interface. Interactive recipients can reply, upload files and use supported models, plans and goals. Only the host owner can approve requests.
- Reorder or hide any tab, including websites and **Shared with me**, under **Settings → Reorder tabs**. Preferences follow your account across devices. Hiding a tab leaves its permissions unchanged.
- On HTTPS, the Windows client and Codex Desktop share one local App Server for supported questions and approvals. Trusted LAN HTTP keeps desktop mode and requires approval on the host.

### Upgrading

Back up the portal data and upgrade the portal and Windows client together. Existing bindings are retained. If you used the old web approval hook, review the prompt to remove it. Generic Windows packages require manual updates. HTTPS operators can opt into [signed module updates](docs/deployment.md#signed-module-updates).

### 中文更新说明

- 问题卡片支持选择答案或自行填写，发送时保留原有草稿和附件。跳过后仍可重新打开最新一轮的问题。
- 点输入框的 **+** 添加附件、开启计划模式或目标模式。可在会话里确认实施方案，查看目标进度、耗时和 Token 用量。
- **别人共享** 按共享人分组。共享会话沿用个人会话界面，有操作权限的用户可回复、上传附件，并使用主机支持的模型、计划和目标功能。审批仍由主机所有者处理。
- **设置 → 调整标签顺序** 支持排序、隐藏或恢复所有标签，包括网址和 **别人共享**。设置随账号同步，隐藏不影响权限。
- HTTPS 接入时，Windows 接入端与 Codex 桌面版共用本地 App Server，可在网页处理支持的问答和审批。可信局域网 HTTP 仍使用桌面模式，需在主机上审批。

**升级提示** 先备份服务端数据，再同时更新服务端和 Windows 接入端。已有绑定可沿用。若曾启用旧版网页审批钩子，请按提示核对并移除。通用包需手动升级，HTTPS 自托管站点可选配[签名模块更新](docs/deployment.md#signed-module-updates)。

## 0.8.4

- Answer desktop questions in shared chats and shared Codex workspaces with send permission. Read-only recipients see the waiting status.
- Added optional owner-only approval for new command and file change requests over HTTPS. Desktop approval remains the default.
- Upgrade the portal and the Windows client. Existing pairings still work. Review the Codex hook on the Windows host before enabling mobile approvals.

## 0.8.3

- Added optional HTTP pairing for trusted LAN IPs with a standalone Compose file and plaintext warnings. Public HTTP requires explicit opt-in on both ends. HTTPS remains the default.

- Fixed missing images in Codex replies, including earlier conversations. Select an image to open the original.
- The Windows client checks each preview against the project or the current chat’s visualization folder. External image URLs display as text.
- Upgrade both the portal and the Windows client, then reload the chat. Existing pairings still work.

## 0.8.2

Initial self-hosted edition.

- Chinese and English in both the portal and the Windows client, with Chinese as the default. The browser tab shows the portal version.
- Windows GUI connector for Codex Desktop with pairing, reconnect and diagnostics.
- Multi-host web workbench, conversation history, attachments and optional Web Push.
- Account administration, thread permissions, sharing individual Codex instances and website tabs.
- SQLite-backed portal with Caddy HTTPS or optional Cloudflare Tunnel deployment.
- Generic client ZIP and site-specific downloads, isolated Windows data directory and release checksums.
