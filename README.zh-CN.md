# Codex Hub

**离开电脑，也能用手机继续和 Codex 对话。你可以把某个 Codex 共享给团队，让同事用各自的账号登录同一网页协作。也可以只共享一条会话，为每位同事分别设置「只读」或「可操作」权限。**

[English](README.md) · [快速部署](#部署服务端) · [外出访问](#在外面如何访问) · [部署与备份](docs/deployment.md) · [架构](docs/architecture.md) · [安全清单](docs/security.md)

**Codex Hub Client 目前仅支持 Windows。** 受 macOS 版 Codex 桌面接口限制，网页和桌面接续同一会话时可能无法发送消息，因此暂不提供 Mac 接入端。Mac 和手机仍可通过浏览器访问已接入的 Windows 主机。

## 离开工位，用手机接着做

![办公室的电脑跑完测试，通勤路上用手机查看通知并回复原会话。](docs/scenarios/mobile-continuity.webp)

出门前，你让办公室的 Codex 跑一轮测试。路上收到任务完成通知，点开原会话，发现两项测试没通过。你可以直接在手机上补一张报错截图，再发一条指令。

> 只重跑失败的两项测试，把失败原因和修复建议整理成一份 Markdown 报告。

等任务完成，在手机上点 **查看变更** 核对修改，再下载报告。临时有新需求，也可以直接在手机浏览器里选项目、**新建会话**。代码和开发环境都留在原来的 Windows 主机上。

在手机上通过 HTTPS 打开站点，进入 **设置 → 消息通知**，按需开启任务完成、失败、等待回答和等待审批提醒。部分审批仍需在原桌面确认。

## 多人共用同一个 Codex

![三位同事分别用自己的账号登录，从手机和电脑接续同一个 Codex 的会话。](docs/scenarios/team-codex.webp)

例如，开发同事在办公室发起修复，测试同事在手机上补充复现步骤，值班同事接着跟进。每个人用自己的 Codex Hub 账号登录，打开同一条会话就能看到前面的讨论和结果。

- **共享某个 Codex。** 先在顶部选中要共享的 Codex，再通过 **设置 → 共享 Codex** 授权给可信同事。对方可以在这个 Codex 上新建会话或继续已有会话。其他 Codex 不会一并共享。
- **只共享一条会话。** 复核结果选 **只读**，需要发消息、上传附件或继续操作选 **可操作**。

## 在家用和办公主机之间切换

![在手机上点选不同的主机标签，切换家里和办公室的 Codex。](docs/scenarios/switch-hosts.webp)

家里和办公室各有一套开发环境时，在手机上横向滑动顶部标签，点选主机就能切换项目和会话。收藏会话链接，下次直接回到对应主机。未发送的草稿保留在当前浏览器标签页。

<p align="center">
  <img src="docs/screenshots/mobile.png" width="18%" alt="在手机上切换主机、打开最近会话或发起新任务" />
  <img src="docs/screenshots/dashboard.png" width="76.5%" alt="在电脑浏览器中切换家用和办公主机、查看项目与会话" />
</p>

**Codex Hub v0.8.4** 可通过 Docker Desktop 或本机 Linux 虚拟机自托管。每台 Windows 主机同时运行 **Codex Hub Client** 和 Codex 桌面版。接入端主动连接服务端，无需为接入端开放入站端口。远程使用期间，主机需要保持开机、联网，并保持 Windows 用户登录。

## 从提交问题到拿到结果

![上传报错截图，确认处理计划，再下载结果报告。](docs/scenarios/bug-to-report.webp)

1. **给出复现材料。** 在输入框粘贴截图，点缩略图放大检查。也可以上传 PDF、Word、Excel（.xlsx）、Markdown、TXT、HTML、ZIP 等文件。每条消息最多 6 个附件，单个不超过 20 MB。
2. **先确认方案。** 在支持的会话里选择 **计划**，核对方案后点击 **按计划执行**。打开会话目标可查看当前状态、已用时间和 Token 用量。
3. **换一台设备跟进。** 登录后打开同一条会话，查看文件变更、点开回复中的截图查看原图，或下载结果文件，单个下载上限为 100 MB。如果发送时断网，先点 **重新核对**，确认后再决定是否重发。

可用操作取决于主机上的 Codex 版本和会话类型。网页能处理的审批会显示操作按钮，部分确认仍需回到原桌面。网页回答桌面异步提问时，会把问答作为一条普通消息发回原会话，桌面提问卡片可能仍然显示。

在「别人共享」中，获得可操作权限的用户也能直接选择选项或填写答案。只读用户只能看到等待提示。共享会话或整个 Codex 都不会授予审批权限。

## 在手机网页审批（可选，Windows v0.8.4 起）

默认由 Codex 桌面审批。需要离开主机时，可以提前配置网页审批，仍然使用桌面会话。

1. 在已绑定的 Windows 主机上打开新版接入端，点击 **网页审批 · 关**，阅读提示并确认。只对当前 HTTPS 绑定生效。重新绑定后需重新开启。
2. 在 Codex 桌面版打开 **设置 → Hooks** 或 **Review hooks**，审查并信任标有 **Codex Hub · Web approval** 的 `PermissionRequest` 钩子。配置未刷新时重启 Codex。接入端开关只表示已配置，信任状态请到 Codex 查看。
3. 保持接入端和桌面在线。在手机浏览器用绑定账号打开对应会话，核对工作目录、命令或补丁及额外权限，点击 **允许一次** 或 **拒绝**。共享用户不能代为审批。

命令、文件变更内容和路径会经由服务端转发给绑定账号。钩子写入当前用户的 `%CODEX_HOME%\hooks.json`（默认 `%USERPROFILE%\.codex\hooks.json`），作用于使用这份配置的 Codex 会话。接入端只处理能核对当前会话和任务的请求。已有配置首次编辑前会备份至同目录的 `hooks.json.before-codex-hub`。点击 **网页审批 · 开** 可关闭，移除本客户端添加的条目。

仅处理 [Codex 钩子](https://developers.openai.com/codex/hooks/) 转发的新命令和文件修改请求。已在桌面弹出的请求、子智能体、其他工具或详情不完整的请求仍走原流程。接入端断线或等待 90 秒未决定时交回 Codex。网页关闭不会自动同意或拒绝。

## 怎样给同事授权

![只共享选中的一条会话。一位同事只能查看，另一位可以发送消息和上传附件。](docs/scenarios/chat-permissions.webp)

接收者需要使用同一站点的账号。先确定同事只需要访问一条会话，还是需要使用某个 Codex。

| 需要的权限 | 从哪里共享 | 对方能做什么 |
| --- | --- | --- |
| 只读 | **会话操作 → 共享会话** | 查看指定会话，不能发送消息。 |
| 可操作 | **会话操作 → 共享会话** | 在该会话中发消息、上传附件，沿用原工作区和审批设置。 |
| 某个 Codex | **设置 → 共享 Codex** | 查看该 Codex 的会话和附件，新建及管理会话。只授予可信账号。 |

点击顶部的 **别人共享** 标签，左侧会话按共享人分组，可以搜索共享人或会话标题。手机上点左上角的菜单按钮展开侧栏，切换会话。原来的 **设置 → 别人共享** 入口也保留。所有者可在 **设置 → 我共享的** 中分别管理 Codex 和会话，调整会话权限或撤销共享。如果已向同事共享某个 Codex，将其中一条会话改为只读不会限制对方通过该 Codex 获得的权限。

**绑定前请先查看[安全清单](docs/security.md)。** 会话历史、附件和操作回执保留在 Windows 主机上。服务端保存账号、绑定、共享记录和通知订阅，并中转消息与文件。只连接可信的服务端。能给 Codex 发送指令的人可能通过它修改主机文件。

## 部署服务端

已有站点和普通账号？可直接[接入 Windows](#接入-windows)。

### 可信局域网快速试用（HTTP）

安装 Docker Desktop（Linux 容器模式）或 Linux Docker Engine 和 Compose，解压源码。在源码根目录的 `.env` 中写入 `PORTAL_HTTP_IP=192.168.1.100`，请替换成运行 Docker 的主机或虚拟机实际的局域网 IPv4 地址。端口默认 8080，可用 `PORTAL_HTTP_PORT` 修改。

~~~sh
docker compose -f compose.http.yaml up -d --build
docker compose -f compose.http.yaml exec portal npm run user:add -- admin --admin
~~~

首次部署时执行第二条命令创建管理员。打开 `http://192.168.1.100:8080`，创建普通账号，然后使用普通账号登录并[接入 Windows](#接入-windows)。通用接入包填写同一地址，站内下载的包会自动预填。仅在可信网络开放防火墙端口，不要做公网端口映射。局域网模式无需域名和证书。

**HTTP 会明文传输密码、接入码、设备凭据、消息和文件。** 局域网 HTTP 不支持浏览器后台推送。默认仅允许回环、私有 IPv4 和 IPv6 ULA 地址。公网 IP 或域名建议使用 HTTPS。若确需临时测试公网 HTTP，需在服务端 `.env` 和 Windows 接入包的 `app/.env` 中分别设置 `PORTAL_ALLOW_PUBLIC_HTTP=1`。对外地址不同于绑定 IP 时，在服务端另设 `PORTAL_HTTP_HOST`（不带端口）。重新运行第一条命令并重启接入端，测试后移除开关并重启。

### 正式部署（推荐 HTTPS）

先选一种部署方式，再选一种外出访问方式，最后按下方步骤启动服务。

### 方式一：在 Windows 上用 Docker Desktop

适合在现有 Windows 电脑上快速搭建。服务端和 Codex 桌面版可以运行在同一台电脑上。

1. 安装并启动 [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/)，使用 Linux 容器模式。
2. 解压源码，在包含 `compose.yaml` 的目录打开 PowerShell，运行 `docker compose version` 确认 Compose 可用。
3. 在这个目录新建 `.env`，按下方说明配置入口。保持 Windows 唤醒、Docker Desktop 运行。

### 方式二：在本机创建 Linux 虚拟机

适合希望单独管理服务端、数据卷和备份的团队。Codex 桌面版和 Codex Hub Client 仍运行在 Windows 上。

1. 用 Hyper-V、VMware 或 VirtualBox 创建 Ubuntu Server 虚拟机。下文的两种外出访问方式都可使用 NAT 网络，只需虚拟机能联网。
2. 在虚拟机内[安装 Docker Engine 和 Compose 插件](https://docs.docker.com/engine/install/ubuntu/)，运行 `docker compose version` 检查安装。若当前用户需要管理员权限，后续 Docker 命令请加 `sudo`。
3. 将源码复制到虚拟机，在包含 `compose.yaml` 的目录新建 `.env`。后续命令都在虚拟机内执行。宿主机休眠或虚拟机关机时，网页会断开。

## 在外面如何访问

**推荐使用自有域名搭配 Cloudflare Tunnel，作者自己也在用。** 手机在外面直接用浏览器打开固定的 HTTPS 网址，团队成员也能用各自的账号登录。两种方式都不需要家里有公网 IP，也不用在路由器上开放端口。

| 方式 | 适合谁 | 费用 |
| --- | --- | --- |
| ① Tailscale 虚拟局域网 | 只允许自己的设备访问，不想买域名 | [个人非商业用途可免费使用](https://tailscale.com/pricing) |
| ② 自有域名 + Cloudflare Tunnel（推荐） | 想在手机或不同电脑上直接打开网址，也方便多人共用 | [隧道可免费使用](https://developers.cloudflare.com/tunnel/)，域名另付费。已有域名可复用 |

### 方式一：用 Tailscale 建立自己的虚拟局域网

1. 在运行 Docker 的系统、手机和每台运行接入端的 Windows 主机上安装 Tailscale，加入同一个私人网络。若用虚拟机部署，服务端的 Tailscale 装在虚拟机里。
2. 开启 MagicDNS 和 HTTPS 证书。在运行 Docker 的系统上执行 `tailscale serve --bg http://127.0.0.1:8080`，用 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) 仅向私人网络提供 HTTPS 访问。
3. 运行 `tailscale serve status` 查看分配的地址。例如地址为 `https://my-pc.example.ts.net`，就在 `.env` 写入 `PORTAL_DOMAIN=my-pc.example.ts.net`。外出时保持手机上的 Tailscale 已连接，用该 HTTPS 地址访问。

### 方式二：自有域名 + Cloudflare Tunnel（作者自用，推荐）

1. 在 [Cloudflare Registrar](https://www.cloudflare.com/domains/) 注册一个域名，或将已有域名接入 Cloudflare。可以先按每年几十元人民币挑选后缀，购买前分别核对首年价和续费价。
2. 选一个子域名，例如 `hub.example.com`，在 `.env` 写入 `PORTAL_DOMAIN=hub.example.com`。先为该域名设置访问限制，例如只允许可信的出口 IP，并确保手机和接入端都能通过。隧道本身不会限制谁能打开登录页。
3. 按[官方指南创建隧道](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/)，在运行 Docker 的系统上直接安装并运行 `cloudflared`。添加公开应用路由，将该子域名指向 `http://127.0.0.1:8080`，在 Cloudflare 开启强制 HTTPS。
4. 按下方步骤启动后，在手机浏览器打开 `https://hub.example.com`。手机无需安装组网软件。若使用 IP 白名单，切换到移动网络后也要满足访问策略。

### 启动服务并验证手机访问

上面两种方式都把代理装在运行 Docker 的系统上。在 `compose.yaml` 旁新建 `compose.override.yaml`，让服务只监听本机回环地址，并停用默认的 Caddy。不要同时启用其他 Compose 配置。

~~~yaml
services:
  caddy:
    profiles: ["direct"]
  portal:
    ports: ["127.0.0.1:8080:8080"]
~~~

在源码目录执行以下命令，最后一条仅在首次部署时使用。

~~~sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose exec portal npm run user:add -- admin --admin
~~~

按提示输入 12 至 256 位的独立密码。用 HTTPS 打开站点，以 `admin` 登录，选择 **新增用户** 创建普通账号。管理员负责账号管理，绑定主机时请换用普通账号登录。

接入 Windows 后，用手机切换到移动网络，在所选 HTTPS 网址后加 `/healthz` 检查服务，再打开首页登录并进入会话。手机上的 `localhost` 指向手机自身。

**其他部署选项。** 若使用[容器版 Cloudflare Tunnel](docs/deployment.md#optional-cloudflare-tunnel)，请跳过上述本机代理及覆盖文件配置，容器内使用 `http://portal:8081`。若由 [Caddy 直接提供 HTTPS](docs/deployment.md#https-with-caddy)，仅使用 `compose.yaml`，将 `PORTAL_DOMAIN` 设置为自己的域名，将 DNS 指向公网地址，并让 TCP 80 和 443 到达运行 Docker 的系统。

## 接入 Windows

网页和接入端默认显示中文。网页可在登录页或 **设置** 中切换语言，接入端可点右上角的 **English**。两端分别记住选择。

1. 在 Windows 上安装 Node.js 24 或更高版本，登录并保持 Codex 桌面版运行。
2. 在网页打开 **设置 → 添加Codex**，下载 Windows 接入包，复制一次性接入码。接入码有效期为 10 分钟。
3. 完整解压 ZIP，双击 **Codex Hub Client.exe**，选择 **绑定并连接**，核对服务地址后输入接入码。通用发布包需要填写自建站的 HTTPS 或可信局域网 HTTP 地址，从站点下载的包已预填。
4. 等接入端显示 **在线**，回到网页选择新出现的主机标签。接入下一台主机时请生成新码。

![Codex Hub Client 通用包首次启动，等待绑定自建站](docs/screenshots/client.png)

最小化接入端可保持连接，关闭窗口会断开。再次打开时点 **开始连接** 即可沿用原绑定。升级和重新绑定见 [Windows 接入说明](client/windows/README.md)。

## 重连与通知

- 标签显示离线时，检查主机是否休眠、接入端是否运行。网络短暂中断后，接入端会自动重连。若显示「等待桌面」，请使用同一 Windows 账号打开 Codex 桌面版。
- 要接收自己绑定的主机发来的通知，请通过 HTTPS 打开网页，允许浏览器通知并发送测试通知。退出登录后订阅会停止，再次登录需重新开启。

## 项目资料

[本机开发](LOCAL.md) · [备份与恢复](docs/deployment.md#backup-and-recovery) · [参与开发](CONTRIBUTING.md) · [报告安全问题](SECURITY.md) · [版本记录](CHANGELOG.md)

## 许可

Codex Hub 采用 [MIT 许可证](LICENSE)，允许商用、修改和再分发。分发软件副本或其实质性部分时，请保留版权声明和许可声明。另见[项目声明](NOTICE)和[第三方许可](THIRD_PARTY_NOTICES.md)。

Codex 桌面版和账号由使用者自行准备。本项目独立开发，与 OpenAI 无隶属或背书关系。
