# Changelog

## 0.8.14

- Use the same conversation view for personal and shared chats. Interactive recipients can answer questions, choose models and work with plans and goals. Approval remains owner-only.
- Share one local App Server between the HTTPS connector and Codex Desktop on Windows. Retain desktop mode for trusted LAN HTTP.
- Add optional site-specific signed module updates. Generic downloads contain no site address or signing key.
- Upgrade the portal and Windows client together. Existing bindings are retained. A previous web approval hook can be removed during migration.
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
