# Codex Hub

[简体中文](README.zh-CN.md) · [Download v0.8.14](https://github.com/trunkwlantec/codex-hub-web/releases/tag/v0.8.14) · [Quick start](#start-a-portal) · [Remote access](#access-codex-hub-away-from-home) · [Deployment](docs/deployment.md) · [Architecture](docs/architecture.md) · [Security](docs/security.md)

**Continue a Codex chat on your phone when you’re away from your computer. Share a specific Codex instance with teammates who sign in with their own accounts, or share just one chat and choose who can read it and who can reply and upload files.**

**Codex Hub Client currently runs on Windows only.** On macOS, limitations in the Codex Desktop interface can prevent you from sending messages when switching between the web and desktop in the same chat. We’ve paused Mac client support. You can still use a browser on a Mac or phone to access a connected Windows machine.

## Pick up work on your phone

![An office PC finishes a test run. On the train, the developer gets a notification and replies in the same chat.](docs/scenarios/mobile-continuity.webp)

Start a test run on your office PC before heading out. Tap the completion notification on your phone and see that two tests failed. Attach a screenshot and ask Codex to follow up.

> Rerun just the two failing tests. Write a Markdown report explaining what went wrong and how to fix it.

When the run finishes, review the file changes and download the report on your phone. For a new task, pick a project and start a chat right in your mobile browser. Your code and development tools stay on the Windows host.

Open the portal over HTTPS on your phone. Under **Settings → Notifications**, choose whether to receive alerts for completed tasks, failures, questions and approval requests. Some approvals still require the original desktop.

## Share one Codex instance with your team

![Three teammates use separate accounts on laptops and a phone to work in the same Codex chat.](docs/scenarios/team-codex.webp)

A developer starts a fix at the office. A tester adds reproduction steps from their phone. The on-call engineer opens the same chat to pick up the investigation, with the discussion and results already in context. Each person signs in with their own Codex Hub account.

- **Share a specific Codex instance.** Select its tab, then go to **Settings → Share Codex** to grant access to trusted teammates. They can start or continue chats on that instance. Your other Codex instances stay private unless you share them separately.
- **Share a single chat.** Grant **Read only** access for review or **Can interact** to let a teammate send follow-ups and upload files to that chat.

## Switch between machines in one place

![A phone switches between the home and office PCs using two host tabs.](docs/scenarios/switch-hosts.webp)

Swipe across the tabs on your phone and tap your home or office PC to see its projects and chats. Bookmark a chat to return to the right host. Unsent drafts stay in the current browser tab.

<p align="center">
  <img src="docs/screenshots/mobile.en.png" width="24%" alt="Switch hosts, resume a chat or start a task on a phone" />
  <img src="docs/screenshots/dashboard.en.png" width="72%" alt="Home and office host tabs, projects and chats in a desktop browser" />
</p>

**Codex Hub v0.8.14** can run on Docker Desktop or in a local Linux VM. **Codex Hub Client** runs alongside Codex Desktop on each Windows machine. The client connects out to your server, so the client itself needs no inbound port. Keep the host awake, online and signed in, with both apps running.

### Put the tabs you use most within reach

On your phone, move **Shared with me** next to your office PC and hide the hosts you rarely use. Go to **Settings → Reorder tabs**, use the arrows to move a tab and the eye to hide or show it, then select **Save**. Your order and visibility follow your account across devices. Hiding a tab keeps its connection and sharing permissions intact. You can restore it in the same menu, even if you hid every tab.

<p align="center">
  <img src="docs/screenshots/tabs.en.png" width="360" alt="Reorder hosts, a website and Shared with me using the arrows and eye buttons" />
</p>

Use **Settings → Add website** to give a project page a title and URL. Sites that allow embedding open inside Codex Hub. You can switch to a chat and back without losing your place on the page. With the website selected, use **Settings → Edit website** to change or remove it. If a site blocks embedding, choose **Open in new window** there.

## From a bug report to a fix

![Attach a screenshot of the bug, review the plan, then download the report.](docs/scenarios/bug-to-report.webp)

1. **Show the problem.** Paste a screenshot or attach a PDF, Word document, XLSX spreadsheet, Markdown, TXT, HTML or ZIP file. Open the thumbnail to inspect it before sending. Attach up to six files per message, 20 MB each.
2. **Choose how to work.** Tap **+** in the composer. Choose **Plan mode** to review a proposal and select **Implement plan** or send feedback. Choose **Goal mode** to set an objective and track progress, time and token usage. These options appear on supported hosts. The active mode appears next to **+**. Use **×** to turn it off.
3. **Follow up from another device.** Sign in and open the same chat. Review file changes, tap a screenshot in a reply to open the original, or download a linked result up to 100 MB. If the connection drops during submission, choose **Check again** before resending.

Shared chats use the same conversation view as your own. In a read-only chat the composer is hidden. With **Can interact**, you can reply in that chat and use the tools the owner’s host supports. [Compare sharing permissions](#share-only-what-a-teammate-needs).

## Answer questions and review requests on your phone

<p align="center">
  <img src="docs/screenshots/modes.en.png" width="31%" alt="Open the plus menu for attachments, Plan mode and Goal mode" />
  <img src="docs/screenshots/question.en.png" width="31%" alt="Choose which tests to rerun or type your own reply" />
  <img src="docs/screenshots/approval.en.png" width="31%" alt="Review the command and working directory before allowing it once or denying it" />
</p>

**Answer a question.** If Codex asks which tests to rerun, select an option or type your own answer in the question card above the composer. Tap **Send** to post it as a chat message. Your draft and attachments stay in the composer. **Skip** or **×** dismisses the card without sending anything. While it is still the latest question, tap **Reopen question** in the chat to bring it back.

**Review an approval.** On HTTPS, the Windows client and Codex Desktop share one local App Server. Sign in with the account that paired the host. For a supported request, check the working directory and the command or proposed changes, then choose **Allow once** or **Deny**. Sharing a chat does not delegate approval. Some requests still require Codex Desktop.

Trusted LAN HTTP keeps the desktop connection mode. Open Codex Desktop manually and handle approvals there. The generic client requires manual upgrades. Self-hosters can opt into [signed module updates](docs/deployment.md#signed-module-updates).

## Share only what a teammate needs

![Only the selected chat is shared. One teammate can read it, while another can send messages and attach files.](docs/scenarios/chat-permissions.webp)

Share with another account on the same portal. Choose the smallest scope that fits the task.

| Access | Where to grant it | What the recipient can do |
| --- | --- | --- |
| Read only | **Chat actions → Share chat** | Read the selected chat without sending messages. |
| Can interact | **Chat actions → Share chat** | Send messages, attach files, answer questions, choose a model and use plans or goals when supported. Only the owner can approve requests. |
| One Codex instance | **Settings → Share Codex** | View chats and attachments on that instance, start new chats and manage existing ones. Reserve this for trusted collaborators. |

Open **Shared with me** in the top bar to browse chats grouped by sender. Search by person or chat title. On a phone, use the menu in the upper left to switch chats. **Settings → Shared with me** also opens the list. Owners can change chat permissions and revoke grants under **Settings → Shared by me**. Making a chat read-only does not limit access granted separately through the shared Codex instance.

**Before pairing**, review the [security checklist](docs/security.md). Chat history, attachments and operation receipts stay on Windows. The portal stores accounts, device bindings, sharing metadata and notification subscriptions. Messages and files pass through the portal. Only pair with an operator you trust. Anyone who can instruct Codex may be able to change files on the host.

## Start a portal

Already have a portal account? [Connect your Windows machine](#connect-windows).

For a new deployment, download **codex-hub-0.8.14-source.zip** from the [v0.8.14 release](https://github.com/trunkwlantec/codex-hub-web/releases/tag/v0.8.14) and extract it. The Windows ZIP connects to an existing portal. It does not install the server.

**Upgrading from v0.8.4?** [Back up the portal data](docs/deployment.md#backup-and-recovery), keep the same Compose project name and data volume, then upgrade the portal and Windows client together. Keep the existing binding. If you enabled the old approval hook, review the removal prompt when upgrading. The shared App Server no longer needs it.

### Quick trial on a trusted LAN (HTTP)

Install Docker with Compose and extract the source. In the source directory, set `PORTAL_HTTP_IP=192.168.1.100` in `.env`, replacing the example with the private IPv4 address of the Docker host or VM. The default port is 8080. Override it with `PORTAL_HTTP_PORT` if needed.

~~~sh
docker compose -f compose.http.yaml up -d --build
docker compose -f compose.http.yaml exec portal npm run user:add -- admin --admin
~~~

Run the second command only on first setup. Visit `http://192.168.1.100:8080`, create a regular user, sign in as that user and [connect Windows](#connect-windows). Use the same address in the generic client. No domain or certificate is required.

**HTTP exposes passwords, codes, device credentials, chats and files in plain text.** Restrict access at the firewall and do not forward this port to the internet. Background Web Push needs HTTPS on a LAN. Public HTTP is disabled by default and requires [explicit configuration on both ends](docs/deployment.md#optional-http-for-trusted-networks).

### Production deployment (HTTPS recommended)

Choose one deployment option, then one remote access method. The startup commands below work for both.

### Option 1 — Docker Desktop on Windows

Choose this for a quick setup on an existing PC. The portal and Codex Desktop can run on the same machine.

1. Install and start [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/) in Linux container mode.
2. Extract the source archive. Open PowerShell in the folder containing `compose.yaml` and run `docker compose version`.
3. Create `.env` in that folder and configure the address below. Keep Windows awake and Docker Desktop running.

### Option 2 — A local Linux virtual machine

Use a VM to manage the portal, its volumes and backups separately. Keep Codex Desktop and Codex Hub Client on Windows.

1. Create an Ubuntu Server VM with Hyper-V, VMware or VirtualBox. NAT networking works for both remote access options below. The VM needs outbound internet access.
2. Inside the VM, [install Docker Engine and the Compose plugin](https://docs.docker.com/engine/install/ubuntu/). Run `docker compose version`. Prefix Docker commands with `sudo` if your account requires it.
3. Copy the source into the VM. Create `.env` next to `compose.yaml` and run all remaining commands inside the VM. Keep both the host and the VM awake.

## Access Codex Hub away from home

**The author uses and recommends Cloudflare Tunnel with a custom domain.** A stable HTTPS address works directly in a phone browser and is easy to share with teammates. Neither option requires a public IP at home or port forwarding on your router.

| Method | Best for | Cost |
| --- | --- | --- |
| 1. Tailscale private network | Access from your own enrolled devices without buying a domain | [Free for personal, non-commercial use](https://tailscale.com/pricing) |
| 2. Your domain + Cloudflare Tunnel (recommended) | A single HTTPS URL for phones, computers and teammates | [Free tunnel](https://developers.cloudflare.com/tunnel/). Register a domain separately or reuse one you own. |

### Option 1 — Build a private network with Tailscale

1. Install Tailscale on the Docker host, your phone and each Windows machine running Codex Hub Client. Join them to the same private network. For a VM deployment, install the server-side copy inside the VM.
2. Enable MagicDNS and HTTPS certificates. On the Docker host run `tailscale serve --bg http://127.0.0.1:8080`. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) makes the portal available over HTTPS within your private network.
3. Check `tailscale serve status` for the assigned address. If it is `https://my-pc.example.ts.net`, put `PORTAL_DOMAIN=my-pc.example.ts.net` in `.env`. Keep Tailscale connected on your phone when you open that URL.

### Option 2 — Your domain and Cloudflare Tunnel (recommended)

1. Register a domain at [Cloudflare Registrar](https://www.cloudflare.com/domains/) or add an existing domain to Cloudflare. Some domains cost a few dozen yuan per year. Check both the initial and renewal prices for your chosen extension.
2. Choose a subdomain such as `hub.example.com` and put `PORTAL_DOMAIN=hub.example.com` in `.env`. Restrict access to trusted networks for both phones and connectors before publishing the hostname. A tunnel alone does not restrict who can reach the login page.
3. [Create a tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/). Install and run `cloudflared` directly on the Docker host. Route the public hostname to `http://127.0.0.1:8080` and enforce HTTPS at Cloudflare.
4. After startup, open `https://hub.example.com` in your phone browser without a VPN app. If you use an IP allowlist, your mobile network must also meet that policy.

### Start the portal and test mobile access

Both examples run the proxy directly on the Docker host. Create `compose.override.yaml` next to `compose.yaml` to bind the portal to loopback and leave Caddy disabled. Use these files without additional Compose overrides.

~~~yaml
services:
  caddy:
    profiles: ["direct"]
  portal:
    ports: ["127.0.0.1:8080:8080"]
~~~

Run these commands in the source directory. Run the last command only during initial setup.

~~~sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose exec portal npm run user:add -- admin --admin
~~~

Enter a unique password of 12–256 characters at the prompt. Open your HTTPS site and sign in as `admin`. Select **Add user** to create a regular account. Administrators manage accounts. Sign in as the regular user to pair a machine.

After pairing a Windows machine, switch your phone to mobile data. Open `/healthz` at your chosen HTTPS address, then sign in at the site root and open a chat. On a phone, `localhost` refers to the phone itself.

**Other deployments.** For [containerized Cloudflare Tunnel](docs/deployment.md#optional-cloudflare-tunnel), omit the local override and host proxy. The container uses `http://portal:8081`. For [direct HTTPS with Caddy](docs/deployment.md#https-with-caddy), use only `compose.yaml`, set `PORTAL_DOMAIN` to your DNS hostname and route TCP 80 and 443 to the Docker host.

## Connect Windows

The portal and client default to Chinese. Select **English** on the sign-in page or in **Settings**, and at the top right of the Windows client. Each saves its own preference.

1. Install Node.js 24 or later and sign in to the Microsoft Store version of Codex Desktop. For HTTPS, save your work and quit Codex Desktop before connecting. The client will reopen it.
2. On the portal, select **Settings → Add Codex**. Download the Windows ZIP and copy a one-time pairing code. The code expires in 10 minutes.
3. Extract the entire ZIP, then open **Codex Hub Client.exe → Pair & connect**. Verify the address and enter the code. The portal download includes your site address. If you use **codex-hub-client-windows-0.8.14.zip** from GitHub instead, enter your portal’s HTTPS or trusted LAN HTTP address and the code.
4. Once the client says **Online**, open the new host tab in the browser. Repeat with a fresh code for each additional machine.

![Codex Hub Client in English, connected to a sample portal on Windows](docs/screenshots/client.en.png)

Minimize the client to stay connected. Closing it disconnects the host. Reopen it and select **Connect** to reuse the existing binding. See the [Windows guide](client/windows/README.md) for updates and reconnecting.

## Reconnecting and notifications

- If the host is offline, check that Windows is awake and the client is running. The client retries after temporary network failures. If it is waiting for the desktop, open Codex under the same Windows account.
- For notifications about your own hosts, use HTTPS, grant browser permission and send a test notification. Signing out ends that subscription. Enable it again after signing back in.

## Project resources

[Local development](LOCAL.md) · [Backups and recovery](docs/deployment.md#backup-and-recovery) · [Contributing](CONTRIBUTING.md) · [Report a security issue](SECURITY.md) · [Release notes](CHANGELOG.md)

## License

Codex Hub is licensed under the [MIT License](LICENSE). You may use, modify and distribute the software commercially. Keep the copyright and permission notices in copies or substantial portions of the software. See [NOTICE](NOTICE) and the [third-party licenses](THIRD_PARTY_NOTICES.md).

Users provide their own Codex Desktop installation and account. This independent project is not affiliated with or endorsed by OpenAI.
