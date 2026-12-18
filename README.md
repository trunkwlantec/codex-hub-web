# AI Hub Web

[简体中文](README.zh-CN.md) · [Deployment](docs/deployment.md) · [Architecture](docs/architecture.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

Self-host one web dashboard for Codex Desktop on your Windows machines. Switch hosts with tabs, continue a thread from a phone, paste a screenshot, and collect generated files. The Windows connector opens an outbound WebSocket to your portal. No inbound Windows port is required.

![AI Hub Web dashboard with sample conversations](docs/screenshots/dashboard.png)

**0.8.2** includes a Linux portal, a Windows connector and a web UI. Both interfaces default to Chinese. Select **English** on the sign-in page or under Settings. On Windows, use the language button at the top right. Each remembers its own preference. The portal supports separate users, read-only or interactive thread sharing, full workspace sharing, personal website tabs and optional Web Push. Some prompts still need confirmation in Codex Desktop.

## Start a portal

Use a Linux host with Docker Engine and recent Docker Compose, a DNS name pointing to the host and TCP ports 80 and 443 available. Run in the extracted source tree.

~~~sh
cp .env.example .env
# Edit .env and replace hub.example.com with your hostname.
docker compose config --quiet
docker compose up -d --build
docker compose exec portal npm run user:add -- admin --admin
~~~

Enter a unique password of 12–256 characters at the prompt. Visit your HTTPS origin, sign in as admin and create a regular user. Admin accounts manage users. Only regular users pair machines.

## Connect Windows

1. Install Node.js 24 or later on Windows, sign in to Codex Desktop and keep it running.
2. Sign in to the portal as the regular user, open **Settings → Add Codex**, download the Windows archive and generate a one-time pairing code. It expires after 10 minutes.
3. Extract the complete ZIP. Open **AI Hub Client.exe → Pair & connect**, verify the portal address and enter the code. The generic release ZIP also asks for your HTTPS origin. Keep the connector running.
4. Select the host tab in your browser. See the [client guide](client/windows/README.md) for reconnecting and updating.

![Windows connector before pairing](docs/screenshots/client.png)

**Trust boundary** — Only pair to an operator you trust with your conversations, files and local Codex permissions. The portal terminates TLS and relays content. Full workspace sharing can allow another user to initiate work on the host. Read the [hardening checklist](docs/security.md) first.

[Local development](LOCAL.md) · [Tunnel, backup and recovery](docs/deployment.md) · [Release notes](CHANGELOG.md)

## License

[Apache-2.0](LICENSE). Keep the [NOTICE](NOTICE) and applicable [third-party notices](THIRD_PARTY_NOTICES.md) when redistributing. Codex Desktop and its credentials are supplied by the user. This independent project is not affiliated with or endorsed by OpenAI.
