# Local development

Use Node.js 24+, npm and Windows PowerShell 5.1 on Windows. The Windows build uses the .NET Framework C# compiler. The Linux image uses Mono to compile the same WinForms sources. No Codex login is needed to build.

## Portal and connector on the same machine

~~~sh
npm ci
npm run client:pack
npm run user:add -- admin --admin
npm run portal
~~~

Open http://127.0.0.1:8080 and create a regular account. Sign out and pair from that account. Loopback HTTP works on one computer only. For a trusted LAN, set PORTAL_HOST to the private IP and PORTAL_ORIGIN to its exact HTTP origin including the port. Prefer an HTTPS [deployment](docs/deployment.md). The default SQLite directory is .data. The CLI and portal must use the same PORTAL_DATA.

The pack command builds the web assets and release/codex-hub-client-windows-0.8.14.zip. By default the ZIP has no configured server. Set PORTAL_ORIGIN in the build process environment to embed an origin. The authenticated download always sets the public origin configured on the running portal. Never include a token or password in the ZIP.

## Standalone Windows workbench

For a single Windows account with Codex Desktop running, use npm ci, npm run build, then npm start. Open http://127.0.0.1:4317. This loopback service uses local trust. Do not expose it via a public reverse proxy. Do not run two connectors or a standalone workbench and a connector against the same local state at once.

The optional scripts/install.ps1 registers a sign-in task for the standalone workbench only. To remove it use Unregister-ScheduledTask -TaskName 'Codex Hub OSS - Local Desktop' from PowerShell. The portable GUI connector does not need this task.

## Checks

~~~sh
npm run client:pack
npm test
npm run test:portal-ui
~~~

The browser test uses Edge by default. Set BROWSER_CHANNEL=chromium after installing Chromium with npx playwright install chromium if needed. The test starts a temporary portal with simulated devices. DOCS_SCREENSHOTS=1 regenerates Chinese screenshots with demonstration data. Set DOCS_SCREENSHOTS=en to capture the English desktop and mobile screenshots for README.md. The separate npm run test:ui command targets a running local workbench. Use an isolated profile for live tests.

## 本机开发

先安装 Node.js 24 及以上版本，在 Windows 运行上方命令。自托管入口默认监听 127.0.0.1:8080，单机模式监听 127.0.0.1:4317。单机模式仅供本机访问。测试时请使用临时账号和独立数据目录，避免同时操作实际桌面会话。
