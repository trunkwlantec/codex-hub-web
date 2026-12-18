# AI Hub Web

[English](README.md) · [部署与备份](docs/deployment.md) · [架构](docs/architecture.md) · [安全说明](docs/security.md) · [参与开发](CONTRIBUTING.md)

把多台 Windows 主机上的 Codex 桌面版集中到一个网页。点击顶部标签即可切换主机，在手机或浏览器上继续会话、粘贴图片、上传附件和下载结果。接入端主动连接服务端，Windows 主机无需开放入站端口。

![示例会话与智能体标签](docs/screenshots/dashboard.png)

**0.8.2** 提供 Linux 自托管服务端、Windows 图形接入端和网页。接入端和网页均默认使用中文。可在接入端右上角、网页登录页或设置中切换中英文，两端分别记住选择。支持用户管理、按会话授予只读或操作权限、共享整个工作台、添加网址标签和可选的浏览器推送。部分原生确认仍需在桌面完成。

## 部署服务端

准备好安装了 Docker Engine 和新版 Docker Compose 的 Linux 服务器，将域名解析到该服务器，确保 TCP 80 和 443 端口可用。在源码解压目录执行以下命令。

~~~sh
cp .env.example .env
# 编辑 .env，把 PORTAL_DOMAIN 改为自己的域名，不含协议和路径
docker compose config --quiet
docker compose up -d --build
docker compose exec portal npm run user:add -- admin --admin
~~~

根据提示输入 12 至 256 位的独立密码。通过自己的 HTTPS 域名打开网站，用 admin 登录后新增普通用户。管理员仅管理账号，普通用户负责绑定和操作主机。

## 接入 Windows

1. 在 Windows 安装 Node.js 24 或更高版本，登录并保持 Codex 桌面版运行。
2. 用普通账号进入网页，打开「设置 → 添加Codex」，下载接入包并生成一次性接入码。接入码有效期为 10 分钟。
3. 完整解压，双击 **AI Hub Client.exe**，选择「绑定并连接」。核对服务地址后填写接入码。通用发布包需要填写自建站 HTTPS 地址，从自建站下载的包已预填。
4. 保持接入端运行，在网页顶部选择主机。升级时退出旧版，在同一 Windows 账号下运行新版即可沿用本开源版的绑定。详见[接入端说明](client/windows/README.md)。

![Windows 接入端](docs/screenshots/client.png)

**授权前请确认**，服务端会中转会话和文件，共享整个工作台可能允许他人在主机上发起操作。只连接可信的自建站，只向可信账号授权。请先看[安全清单](docs/security.md)。

[本机开发](LOCAL.md) · [隧道、备份和恢复](docs/deployment.md) · [版本记录](CHANGELOG.md)

## 许可

采用 [Apache-2.0](LICENSE)，允许商用和二次开发。再分发时请保留 [NOTICE](NOTICE) 及适用的[第三方声明](THIRD_PARTY_NOTICES.md)。Codex 桌面版和账号由使用者自行准备。本项目独立开发，与 OpenAI 无隶属或背书关系。
