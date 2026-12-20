using System;
using System.Collections.Generic;
using System.IO;

namespace AiHub {
    internal static class Language {
        static readonly string Preference = Path.Combine(
            Environment.GetEnvironmentVariable("LOCALAPPDATA") ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "AIHubWebOSS", "language.txt");

        internal static bool English { get; private set; }

        static Language() {
            try { English = File.Exists(Preference) && File.ReadAllText(Preference).Trim() == "en"; }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        internal static void Toggle() {
            English = !English;
            try {
                Directory.CreateDirectory(Path.GetDirectoryName(Preference));
                File.WriteAllText(Preference, English ? "en" : "zh-CN");
            } catch (IOException) { } // Keep the selection for this session on read-only profiles.
            catch (UnauthorizedAccessException) { }
        }

        internal static string T(string text) {
            if (!English || String.IsNullOrEmpty(text)) return text;
            const string connecting = "正在连接聚合服务 ";
            if (text.StartsWith(connecting, StringComparison.Ordinal))
                return "Connecting to " + text.Substring(connecting.Length);
            string value;
            return Messages.TryGetValue(text, out value) ? value : text;
        }

        static readonly Dictionary<string,string> Messages = new Dictionary<string,string>(StringComparer.Ordinal) {
            { "绑定时填写服务端地址", "Enter the server address when pairing" },
            { "填写自建站地址和一次性接入码", "Enter your server address and one-time code" },
            { "服务端地址（HTTP / HTTPS）", "Server address (HTTP / HTTPS)" },
            { "接入窗口已打开，请在原窗口管理连接。", "The connector is already open. Manage your connection in its window." },
            { "[接入码已隐藏]", "[Pairing code hidden]" },
            { "Bearer [已隐藏]", "Bearer [hidden]" },
            { "[凭据已隐藏]", "[Credential hidden]" },
            { "无法创建接入进程组。", "Could not create a process group for the connector." },
            { "无法让接入进程随窗口退出。", "Could not link the connector process to the window." },
            { "信息", "Info" },
            { "错误", "Error" },
            { "接入进程已退出（退出码 ", "Connector stopped (exit code " },
            { "请打开 Codex 桌面版。", "Open Codex Desktop." },
            { "重新检测", "Recheck" },
            { "网页审批只支持 HTTPS 绑定。当前连接仍使用桌面审批。", "Web approval requires an HTTPS pairing. This connection uses desktop approval." },
            { "网页审批", "Web approval" },
            { "网页审批 · 开", "Approval · On" },
            { "网页审批 · 关", "Approval · Off" },
            { "关闭网页审批并移除 Codex Hub 的钩子？审批将交回桌面。", "Disable web approval and remove the Codex Hub hook? Approvals will return to the desktop." },
            { "开启后，本机 Codex 的命令和文件变更请求可由绑定账号在网页审批。命令、路径和变更内容将通过服务端转发。90 秒未处理或断线时交回桌面。", "The account that paired this PC can review Codex commands and file changes on the web. Commands, paths and edits pass through your server. Requests return to desktop after 90 seconds or on disconnect." },
            { "将向用户的 hooks.json 添加 PermissionRequest 钩子。请在 Codex 设置 → Hooks 中审查并信任。是否开启？", "This adds a PermissionRequest hook to your hooks.json. Review and trust it in Codex Settings → Hooks. Enable web approval?" },
            { "已恢复桌面审批。", "Desktop approval restored." },
            { "请到 Codex 设置 → Hooks 审查并信任 Codex Hub 钩子。已弹出的审批仍需在原端处理。", "Review and trust the Codex Hub hook in Codex Settings → Hooks. Handle existing prompts on the original device." },
            { "运行日志", "View logs" },
            { "重新检测 Codex 桌面版", "Check for Codex Desktop again" },
            { "已手动停止连接。", "Connection stopped manually." },
            { "关闭窗口即断开，下次打开需手动连接。", "Closing disconnects. Reconnect manually next time." },
            { "接入端", "Client" },
            { "已打开接入窗口。", "Client window opened." },
            { "已关闭接入窗口。", "Client window closed." },
            { "检测安装中", "Checking…" },
            { "开始连接", "Connect" },
            { "重新绑定", "Rebind" },
            { "错误详情", "Error details" },
            { " 图标", " icon" },
            { "连接状态", "Connection" },
            { "HTTP 明文传输接入码和会话，请仅在可信网络使用。", "HTTP sends codes and chats in plain text. Use a trusted network." },
            { "请填写 HTTP 或 HTTPS 服务端地址，不含路径或凭据。HTTP 默认仅限本机和局域网 IP。", "Enter an HTTP or HTTPS origin without a path or credentials. HTTP defaults to loopback and private IPs only." },
            { "服务端地址", "Server address" },
            { "正在读取", "Loading…" },
            { "重试读取", "Retry" },
            { "正在连接", "Connecting…" },
            { "停止连接", "Disconnect" },
            { "绑定并连接", "Pair & connect" },
            { "未能检测", "Unknown" },
            { "已安装", "Installed" },
            { "未检测到安装", "Not detected" },
            { "服务端  ·  ", "Server  ·  " },
            { "一次性接入码", "One-time pairing code" },
            { "粘贴", "Paste" },
            { "从剪贴板粘贴接入码", "Paste pairing code from clipboard" },
            { "从网页的「添加Codex」复制一次性接入码。", "Copy the one-time code from “Add Codex” on the website." },
            { "取消", "Cancel" },
            { "关闭", "Close" },
            { "刷新", "Refresh" },
            { "复制日志", "Copy logs" },
            { "清除日志", "Clear logs" },
            { "确认清除", "Clear" },
            { "清除本机所有工具的运行日志？此操作无法撤销。", "Clear all local logs? This cannot be undone." },
            { "暂无运行记录", "No log entries" },
            { "最近 ", "Last " },
            { " 条", " entries" },
            { "  ·  最多保留 10,000 条", "  ·  Limit 10,000" },
            { "  ·  本地写入失败", "  ·  Write failed" },
            { "清除失败，日志已保留。请检查文件占用和写入权限。", "Logs were kept. Check file permissions and try again." },
            { "清除日志失败", "Could not clear logs" },
            { "已复制", "Copied" },
            { "接入失败，进程没有提供进一步的诊断信息。", "Connection failed. The process provided no further details." },
            { "提示", "Notice" },
            { " · 接入错误", " · Connection error" },
            { "客户端  ·  ", "Client  ·  " },
            { "\r\n服务端  ·  ", "\r\nServer  ·  " },
            { "复制详情", "Copy details" },
            { "接入脚本退出（", "Script stopped (" },
            { "，退出码 ", ", exit code " },
            { "检测中", "Checking…" },
            { "无法检测安装状态。\r\n", "Could not check installation.\r\n" },
            { "读取中", "Loading" },
            { "正在读取本机绑定。", "Reading pairing settings…" },
            { "读取失败", "Load failed" },
            { "无法读取本机接入设置。", "Could not read local settings." },
            { "连接中", "Connecting" },
            { "正在检查接入并启动连接。", "Checking settings and connecting…" },
            { "连接失败", "Failed" },
            { "打开错误详情查看失败原因。", "Open error details to see what went wrong." },
            { "已停止", "Stopped" },
            { "已保存本机绑定，点击下方按钮即可连接。", "Already paired. Click Connect to start." },
            { "未绑定", "Not paired" },
            { "请使用网页中生成的一次性接入码绑定本机。", "Pair this device using a one-time code from the website." },
            { "接入进程已退出。", "The connector process has stopped." },
            { "20 秒内没有收到本机接入状态，仍在等待。", "No status received for 20 seconds. Still waiting." },
            { "正在等待本机接入进程。", "Waiting for the local connector…" },
            { "连接已停止，请检查接入设置后重试。", "Connection stopped. Check your settings and try again." },
            { "重连中", "Reconnecting" },
            { "正在连接聚合服务。", "Connecting to the server…" },
            { "聚合服务连接已恢复。", "Server connection restored." },
            { "等待桌面", "Waiting" },
            { "在线", "Online" },
            { "服务端已连接，桌面已就绪。", "Server connected. Codex Desktop is ready." },
            { "绑定成功，正在启动接入进程。", "Paired. Starting the connector…" },
            { "正在启动接入进程。", "Starting the connector…" },
            { "）。\r\n", ").\r\n" },
            { "正在连接桌面", "Connecting to Codex Desktop…" },
            { "桌面未连接", "Codex Desktop is not connected." },
            { "桌面离线", "Codex Desktop is offline." },
            { "绑定已解除，请重新绑定本智能体。", "Pairing revoked. Pair this device again." },
            { "另一接入进程已接替连接，本窗口可以关闭。", "Another connector took over. You can close this window." },
            { "暂未连上聚合服务，正在自动重连…", "Server unavailable. Reconnecting automatically…" },
        };
    }
}
