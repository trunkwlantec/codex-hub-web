using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace AiHub {
    internal static class Program {
        internal static readonly string AppDir = Path.Combine(Path.GetDirectoryName(typeof(Program).Assembly.Location), "app");
        [DllImport("user32.dll")] internal static extern bool SetProcessDPIAware();
        [STAThread]
        static int Main(string[] args) {
            // Reconnect only on an explicit upgrade request. A double-click starts disconnected.
            if (args.Length != 0 && (args.Length != 2 || args[0] != "--connect" || args[1] != "codex")) return 1;
            bool created;
            using (var instance = new System.Threading.Mutex(true, @"Local\AIHubWebOSS.Connector", out created)) {
                if (!created) {
                    MessageBox.Show(Language.T("接入窗口已打开，请在原窗口管理连接。"), "Codex Hub Client");
                    return 0;
                }
                SetProcessDPIAware();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                var form = new Connector();
                form.ConnectOnOpen = args.Length > 0;
                Application.Run(form);
                return 0;
            }
        }
    }

    internal sealed class RuntimeLog : IDisposable {
        internal const int Capacity = 10000;
        readonly string path;
        readonly Queue<string> lines = new Queue<string>();
        readonly object writer = new object();
        readonly System.Threading.Timer timer;
        long revision, saved;
        string storageError = "";

        internal RuntimeLog(string path) {
            this.path = path;
            try {
                if (File.Exists(path))
                    foreach (var line in File.ReadLines(path,Encoding.UTF8)) Push(line);
            } catch (IOException e) { storageError = e.Message; }
              catch (UnauthorizedAccessException e) { storageError = e.Message; }
            timer = new System.Threading.Timer(delegate { Flush(); },null,2000,2000);
        }
        void Push(string line) {
            if (lines.Count == Capacity) lines.Dequeue();
            lines.Enqueue(line);
        }
        internal static string Clean(string value, string code = null) {
            var lines = new List<string>();
            foreach (var line in value.Replace("\r\n","\n").Split('\n'))
                if (line.Trim() != ".env not found. Continuing without it.") lines.Add(line);
            value = String.Join("\r\n",lines).Trim();
            if (!String.IsNullOrWhiteSpace(code))
                value = Regex.Replace(value,Regex.Escape(code),Language.T("[接入码已隐藏]"),RegexOptions.IgnoreCase);
            value = Regex.Replace(value,@"\b(?:[0-9a-f]{4}-){3}[0-9a-f]{4}\b",Language.T("[接入码已隐藏]"),RegexOptions.IgnoreCase);
            value = Regex.Replace(value,@"\bBearer[ \t]+[A-Za-z0-9._~+/=-]+",Language.T("Bearer [已隐藏]"),RegexOptions.IgnoreCase);
            return Regex.Replace(value,@"\b[0-9a-f]{64}\b",Language.T("[凭据已隐藏]"),RegexOptions.IgnoreCase);
        }
        internal void Append(string source, string level, string message) {
            string clean = Clean(message);
            if (clean.Length == 0) return;
            string prefix = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + "  [" + source + "] [" + level + "] ";
            lock (lines) {
                foreach (var line in clean.Split('\n')) {
                    string text = line.TrimEnd('\r');
                    if (text.Length > 8192) text = text.Substring(0,8192) + "…";
                    Push(prefix + text);
                }
                revision++;
            }
        }
        internal string[] Snapshot(out string warning) {
            lock (lines) {
                warning = storageError;
                return lines.ToArray();
            }
        }
        internal void Clear() {
            // Serialize with Flush so an older snapshot cannot restore deleted entries.
            lock (writer) lock (lines) {
                File.Delete(path + ".tmp");
                File.Delete(path);
                lines.Clear();
                saved = ++revision;
                storageError = "";
            }
        }
        void Flush() {
            lock (writer) {
                string[] snapshot;
                long version;
                lock (lines) {
                    if (saved == revision) return;
                    version = revision;
                    snapshot = lines.ToArray();
                }
                try {
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    string pending = path + ".tmp";
                    File.WriteAllLines(pending,snapshot,new UTF8Encoding(false));
                    if (File.Exists(path)) File.Replace(pending,path,null);
                    else File.Move(pending,path);
                    lock (lines) { saved = version; storageError = ""; }
                } catch (IOException e) { lock (lines) storageError = e.Message; }
                  catch (UnauthorizedAccessException e) { lock (lines) storageError = e.Message; }
            }
        }
        public void Dispose() {
            timer.Dispose();
            Flush();
        }
    }

    // Each window-owned job contains one connector and its descendants.
    // Windows closes the job handles even if the UI process exits abnormally.
    internal sealed class Worker : IDisposable {
        IntPtr job;
        Process process;
        readonly StringBuilder diagnostics = new StringBuilder();
        internal int Id { get { return process.Id; } }
        internal void CheckUpdate() { process.StandardInput.WriteLine("check-update"); }
        internal bool HasExited { get { return process.HasExited; } }
        internal readonly DateTime Started = DateTime.UtcNow;
        [StructLayout(LayoutKind.Sequential)]
        struct BasicLimits {
            public long PerProcessTime, PerJobTime;
            public uint Flags;
            public UIntPtr MinWorkingSet, MaxWorkingSet;
            public uint ActiveProcesses;
            public UIntPtr Affinity;
            public uint Priority, Scheduling;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct ExtendedLimits {
            public BasicLimits Basic;
            public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
            public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
        }
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
        [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, uint size);
        [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
        internal volatile int DesktopPort;
        internal readonly string DesktopKey, DesktopExe;
        internal bool AutoLaunchPending = true;
        internal DateTime LaunchTime = DateTime.MinValue;
        internal Worker(string node, string tool, string title, string dataRoot, string binary, RuntimeLog log, bool shared) {
            job = CreateJobObject(IntPtr.Zero, null);
            try {
                var limits = new ExtendedLimits();
                limits.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits)))
                    throw new Exception(Language.T("无法创建接入进程组。"));
                var envFile = File.Exists(Path.Combine(Program.AppDir, ".env")) ? "--env-file=.env " : "";
                var info = new ProcessStartInfo(node, envFile + "bridge/main.ts");
                info.WorkingDirectory = Program.AppDir;
                info.UseShellExecute = false;
                info.CreateNoWindow = true;
                info.RedirectStandardOutput = info.RedirectStandardError = true;
                info.RedirectStandardInput = true;
                info.StandardOutputEncoding = info.StandardErrorEncoding = Encoding.UTF8;
                info.EnvironmentVariables["CODEX_WEB_DATA"] = dataRoot;
                info.EnvironmentVariables["CODEX_WEB_BACKEND"] = shared ? "shared" : "desktop";
                DesktopKey = Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N");
                DesktopExe = Path.Combine(Path.GetDirectoryName(Path.GetDirectoryName(binary)), "ChatGPT.exe");
                if (shared) info.EnvironmentVariables["CODEX_HUB_DESKTOP_KEY"] = DesktopKey;
                info.EnvironmentVariables["AIHUB_WINDOWS_TOOL"] = tool;
                if (!String.IsNullOrEmpty(binary)) info.EnvironmentVariables["CODEX_BIN"] = binary;
                process = Process.Start(info);
                if (!AssignProcessToJobObject(job, process.Handle)) {
                    if (!process.HasExited) process.Kill();
                    throw new Exception(Language.T("无法让接入进程随窗口退出。"));
                }
                process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs args) {
                    const string marker = "@hub-desktop-port=";
                    if (args.Data != null && args.Data.StartsWith(marker, StringComparison.Ordinal)) {
                        int port;
                        if (Int32.TryParse(args.Data.Substring(marker.Length),out port) && port > 0 && port <= 65535)
                            DesktopPort = port;
                        return;
                    }
                    if (args.Data != null) { Record(args.Data); log.Append(title,Language.T("信息"),args.Data); }
                };
                process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs args) {
                    if (args.Data != null) { Record(args.Data); log.Append(title,Language.T("错误"),args.Data); }
                };
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
            } catch { Dispose(); throw; }
        }
        void Record(string line) {
            lock (diagnostics) {
                diagnostics.AppendLine(line);
                if (diagnostics.Length > 24000) diagnostics.Remove(0, diagnostics.Length - 24000);
            }
        }
        internal string Output() {
            lock (diagnostics) return diagnostics.ToString().Trim();
        }
        internal string ExitDetails() {
            CloseJob();
            process.WaitForExit();
            return Language.T("接入进程已退出（退出码 ") + process.ExitCode + Language.T("）。\r\n") + Output();
        }
        void CloseJob() {
            if (job != IntPtr.Zero) { CloseHandle(job); job = IntPtr.Zero; }
        }
        public void Dispose() {
            CloseJob();
            if (process != null) {
                if (process.WaitForExit(1500)) process.WaitForExit();
                process.Dispose();
                process = null;
            }
        }
    }

    internal sealed class Connector : Form {
        static readonly Color Canvas = Color.FromArgb(242,246,247), Ink = Color.FromArgb(23,42,49),
            Muted = Color.FromArgb(76,97,106), Line = Color.FromArgb(213,225,228),
            Teal = Color.FromArgb(24,93,83), Mint = Color.FromArgb(181,234,216),
            Green = Color.FromArgb(23,106,74), GreenTint = Color.FromArgb(228,245,235),
            Red = Color.FromArgb(157,50,60), RedTint = Color.FromArgb(251,232,234),
            Amber = Color.FromArgb(118,79,20), AmberTint = Color.FromArgb(250,240,219),
            GrayTint = Color.FromArgb(235,241,243);
        readonly ToolRow codex = new ToolRow("codex","Codex");
        readonly Timer timer = new Timer();
        readonly Label sharedLabel = TextLabel(Language.T("共用 App Server"),10,true);
        readonly Label updateLabel = TextLabel("",9);
        readonly ActionButton updateButton = new ActionButton(Language.T("检查更新"),Color.Empty) {
            Name = "checkUpdate", Width = 150, Anchor = AnchorStyles.Right, Margin = Padding.Empty };
        readonly Func<bool> desktopRunning;
        readonly Action<ProcessStartInfo> startDesktop;
        readonly Func<bool> confirmDisconnect;
        readonly ActionButton desktopButton = new ActionButton(Language.T("启动桌面版"), Color.Empty) {
            Name = "launchDesktop", Width = 150, Anchor = AnchorStyles.Right, Margin = Padding.Empty };
        readonly JavaScriptSerializer json = new JavaScriptSerializer();
        readonly TableLayoutPanel body;
        readonly ActionButton languageButton = new ActionButton("",Color.Empty) { Name = "languageSwitch", Width = 82 };
        readonly ActionButton detect = new ActionButton(Language.T("重新检测"),Color.Empty);
        readonly ActionButton logsButton = new ActionButton(Language.T("运行日志"),Color.Empty);
        readonly RuntimeLog runtimeLog = new RuntimeLog(Path.Combine(
            Environment.GetEnvironmentVariable("LOCALAPPDATA") ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "AIHubWebOSS","runtime.log"));
        Form logsDialog;
        readonly Queue<ToolRow> pendingAlerts = new Queue<ToolRow>();
        readonly HashSet<ToolRow> queuedAlerts = new HashSet<ToolRow>();
        bool dialogOpen, alertScheduled, closing;

        [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr handle);
        internal bool ConnectOnOpen;

        internal Connector() : this(DesktopOpen, StartDesktopProcess, null) { }

        internal Connector(Func<bool> isRunning, Action<ProcessStartInfo> start, Func<bool> confirm) {
            desktopRunning = isRunning;
            startDesktop = start;
            confirmDisconnect = confirm ?? ConfirmDisconnect;
            SuspendLayout();
            Text = "Codex Hub Client · " + Environment.MachineName;
            Font = new Font("Microsoft YaHei UI",10);
            AutoScaleDimensions = new SizeF(96,96);
            AutoScaleMode = AutoScaleMode.Dpi;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Canvas;
            ClientSize = new Size(548,350);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            Icon = CreateBrandIcon();

            var scroll = new Panel { Dock = DockStyle.Fill, AutoScroll = true, BackColor = Canvas };
            body = Stack(Canvas,new Padding(22,12,22,8));
            Controls.Add(scroll);
            scroll.Controls.Add(body);
            detect.AccessibleName = Language.T("重新检测 Codex 桌面版");
            detect.Click += async delegate { await ReadInstallations(); };
            logsButton.Click += delegate { OpenLogs(); };
            var header = new TableLayoutPanel { Dock = DockStyle.Top, Height = 50, Margin = new Padding(0,0,0,12),
                ColumnCount = 5, RowCount = 1 };
            header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            header.Controls.Add(codex.logo,0,0);
            header.Controls.Add(TextLabel("Codex",18,true),1,0);
            header.Controls.Add(codex.Installation,2,0);
            detect.Anchor = AnchorStyles.Right;
            detect.Margin = Padding.Empty;
            header.Controls.Add(detect,3,0);
            languageButton.Anchor = AnchorStyles.Right;
            languageButton.Margin = new Padding(8,0,0,0);
            languageButton.Text = Language.English ? "中文" : "English";
            header.Controls.Add(languageButton,4,0);
            AddRow(body,header);
            AddRow(body,codex);
            var mode = new TableLayoutPanel { Dock = DockStyle.Top, Height = 44, ColumnCount = 2,
                RowCount = 1, Margin = Padding.Empty };
            mode.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            mode.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            mode.Controls.Add(sharedLabel,0,0);
            mode.Controls.Add(desktopButton,1,0);
            AddRow(body,mode);
            var updates = new TableLayoutPanel { Dock = DockStyle.Top, Height = 46, ColumnCount = 3,
                RowCount = 1, Margin = Padding.Empty };
            updates.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            updates.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            updates.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            updateLabel.AutoSize = false;
            updateLabel.Dock = DockStyle.Fill;
            updateLabel.TextAlign = ContentAlignment.MiddleLeft;
            updateLabel.Margin = new Padding(0,0,6,0);
            logsButton.Anchor = AnchorStyles.Right;
            logsButton.Margin = new Padding(8,0,0,0);
            updates.Controls.Add(updateLabel,0,0);
            updates.Controls.Add(updateButton,1,0);
            updates.Controls.Add(logsButton,2,0);
            AddRow(body,updates);
            updateButton.Click += delegate {
                if (codex.Worker == null || codex.Worker.HasExited) return;
                try {
                    codex.Worker.CheckUpdate();
                    updateButton.Enabled = false;
                    updateLabel.Text = Language.T("正在检查更新…");
                } catch (Exception error) {
                    runtimeLog.Append("Codex",Language.T("错误"),error.Message);
                }
            };
            desktopButton.Click += delegate { LaunchDesktop(); };
            FormClosing += delegate(object sender, FormClosingEventArgs e) {
                if (e.CloseReason == CloseReason.UserClosing && !ConfirmStop()) e.Cancel = true;
            };
            codex.Primary.Click += async delegate {
                if (!codex.Loaded) await ReadSettings(codex,false,true);
                else if (codex.Worker != null) {
                    if (!ConfirmStop()) return;
                    StopWorker(codex);
                    runtimeLog.Append(codex.Title,Language.T("信息"),Language.T("已手动停止连接。"));
                    codex.Error = codex.Signal = "";
                    RefreshRow(codex);
                } else await Connect(codex,false);
            };
            codex.Rebind.Click += async delegate { await Connect(codex,true); };
            codex.Details.Click += delegate { OpenError(codex); };
            RefreshRow(codex);
            languageButton.Click += delegate {
                Language.Toggle();
                languageButton.Text = Language.English ? "中文" : "English";
                detect.Text = detect.Enabled ? Language.T("重新检测") : Language.T("检测中");
                detect.AccessibleName = Language.T("重新检测 Codex 桌面版");
                logsButton.Text = Language.T("运行日志");
                updateButton.Text = Language.T("检查更新");
                sharedLabel.Text = Language.T("共用 App Server");
                codex.Translate();
                RefreshRow(codex);
                if (logsDialog != null) {
                    logsDialog.Close();
                    OpenLogs();
                }
            };

            Shown += async delegate {
                runtimeLog.Append(Language.T("接入端"),Language.T("信息"),Language.T("已打开接入窗口。"));
                FitWindow();
                var detection = ReadInstallations();
                await ReadSettings(codex,true,false);
                if (closing) return;
                await detection;
                if (!closing && ConnectOnOpen && codex.Loaded && codex.Bound) await Connect(codex,false);
            };
            timer.Interval = 1600;
            timer.Tick += delegate {
                if (codex.Worker != null && !codex.Busy) RefreshRow(codex);
            };
            timer.Start();
            FormClosed += delegate {
                closing = true;
                timer.Dispose();
                StopWorker(codex);
                runtimeLog.Append(Language.T("接入端"),Language.T("信息"),Language.T("已关闭接入窗口。"));
                runtimeLog.Dispose();
                Icon.Dispose();
            };
            ResumeLayout(true);
        }

        sealed class ToolRow : TableLayoutPanel {
            internal readonly string Key, Title;
            readonly Label headingText = TextLabel(Language.T("连接状态"),11,true);
            readonly Label caption = TextLabel(Language.T("服务端地址"),9);
            internal bool? Installed;
            internal void Translate() {
                headingText.Text = Language.T("连接状态");
                caption.Text = Language.T("服务端地址");
                Details.Text = Language.T("错误详情");
                Rebind.Text = Language.T("重新绑定");
                logo.AccessibleName = Title + Language.T(" 图标");
                UpdateInstallation(Installed);
            }
            internal readonly Label Status = TextLabel("",9,true);
            internal readonly Label Installation = TextLabel(Language.T("检测安装中"),9);
            internal readonly Label Detail = TextLabel("",10);
            internal readonly Label Server = TextLabel("",10,true);
            internal readonly ActionButton Primary = new ActionButton(Language.T("开始连接"),Teal);
            internal readonly ActionButton Rebind = new ActionButton(Language.T("重新绑定"),Color.Empty);
            internal readonly LinkLabel Details = new LinkLabel {
                Text = Language.T("错误详情"), LinkColor = Red, ActiveLinkColor = Red, AutoSize = true,
                Margin = new Padding(0,2,0,0), Anchor = AnchorStyles.Right
            };
            internal readonly PictureBox logo;
            readonly ToolTip textTooltip = new ToolTip();
            internal Worker Worker;
            internal bool Loaded, Loading = true, Bound, Busy;
            internal string Origin = "", PackageOrigin = "", DataDir, DataRoot, Error = "", Signal = "";

            internal ToolRow(string key, string title) {
                Key = key; Title = title;
                Name = key;
                AccessibleName = title;
                Dock = DockStyle.Top;
                BackColor = Color.White;
                Height = 220;
                Padding = new Padding(21,14,21,16);
                Margin = new Padding(0,0,0,7);
                ColumnCount = 2;
                ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
                ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
                RowCount = 5;
                foreach (int weight in new[] { 18, 20, 18, 17, 27 })
                    RowStyles.Add(new RowStyle(SizeType.Percent,weight));

                logo = new PictureBox {
                    Size = new Size(46,46), SizeMode = PictureBoxSizeMode.Zoom, Padding = new Padding(4),
                    Image = LoadToolLogo(key), Anchor = AnchorStyles.Left, Margin = new Padding(0,0,8,0),
                    AccessibleName = title + Language.T(" 图标")
                };
                Installation.Padding = new Padding(7,3,7,3);
                Installation.Margin = new Padding(9,2,0,0);
                Installation.ForeColor = Muted;
                Installation.BackColor = GrayTint;

                var heading = new FlowLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
                    Anchor = AnchorStyles.Left, WrapContents = false, Margin = Padding.Empty };
                Status.Padding = new Padding(9,3,9,3);
                Status.Margin = new Padding(10,0,0,0);
                heading.Controls.AddRange(new Control[] { headingText, Status });
                Controls.Add(heading,0,0);
                Controls.Add(Details,1,0);

                Detail.AutoSize = false;
                Detail.Dock = DockStyle.Fill;
                Detail.AutoEllipsis = true;
                Detail.ForeColor = Muted;
                Detail.TextAlign = ContentAlignment.MiddleLeft;
                Detail.Margin = new Padding(0,0,0,6);
                Controls.Add(Detail,0,1);
                SetColumnSpan(Detail,2);


                caption.ForeColor = Muted;
                caption.Anchor = AnchorStyles.Bottom | AnchorStyles.Left;
                Controls.Add(caption,0,2);
                Server.AutoSize = false;
                Server.AutoEllipsis = true;
                Server.Dock = DockStyle.Fill;
                Server.TextAlign = ContentAlignment.MiddleLeft;
                Server.Margin = Padding.Empty;
                Controls.Add(Server,0,3);
                SetColumnSpan(Server,2);

                var actions = new TableLayoutPanel { ColumnCount = 2, RowCount = 1, Dock = DockStyle.Fill,
                    Margin = new Padding(0,9,0,0) };
                actions.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
                actions.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
                Rebind.Margin = new Padding(0,0,10,0);
                Rebind.Width = 116;
                Rebind.Dock = DockStyle.Fill;
                Primary.Margin = Padding.Empty;
                Primary.Dock = DockStyle.Fill;
                actions.Controls.Add(Rebind,0,0);
                actions.Controls.Add(Primary,1,0);
                Controls.Add(actions,0,4);
                SetColumnSpan(actions,2);
                Paint += delegate(object sender, PaintEventArgs e) {
                    using (var pen = new Pen(Line))
                        e.Graphics.DrawRectangle(pen,0,0,Width-1,Height-1);
                };
            }
            internal void UpdateStatus(string status, string detail, Color color, Color background) {
                Status.Text = status;
                Status.ForeColor = color;
                Status.BackColor = background;
                string address = String.IsNullOrEmpty(Origin) ? Language.T(Loaded ? "绑定时填写服务端地址" : "正在读取") : Origin;
                if (Detail.Text != detail) {
                    Detail.Text = detail;
                    textTooltip.SetToolTip(Detail,detail);
                }
                if (Server.Text != address) {
                    Server.Text = address;
                    textTooltip.SetToolTip(Server,address);
                }
                Primary.Text = Loading ? Language.T("正在读取") : !Loaded ? Language.T("重试读取") :
                    Busy ? Language.T("正在连接") : Worker != null ? Language.T("停止连接") : Bound ? Language.T("开始连接") : Language.T("绑定并连接");
                Primary.Accent = Worker != null && !Busy ? Red : Teal;
                Primary.Enabled = !Loading && !Busy;
                Rebind.Visible = Bound;
                Rebind.Enabled = Loaded && !Loading && !Busy;
                Details.Visible = Error.Length > 0;
            }
            internal void UpdateInstallation(bool? installed) {
                Installed = installed;
                Installation.Text = !installed.HasValue ? Language.T("未能检测") : installed.Value ? Language.T("已安装") : Language.T("未检测到安装");
                Installation.ForeColor = installed == true ? Green : Muted;
                Installation.BackColor = installed == true ? GreenTint : GrayTint;
            }
            protected override void Dispose(bool disposing) {
                if (disposing) {
                    textTooltip.Dispose();
                    if (logo != null && logo.Image != null) logo.Image.Dispose();
                }
                base.Dispose(disposing);
            }
        }

        void FitWindow() {
            var screen = Screen.FromControl(this).WorkingArea;
            int frameHeight = Height - ClientSize.Height;
            int frameWidth = Width - ClientSize.Width;
            int height = Math.Min(body.Height,screen.Height - frameHeight);
            int width = Math.Min(ClientSize.Width,screen.Width - frameWidth);
            ClientSize = new Size(Math.Max(1,width),Math.Max(1,height));
            Left = Math.Max(screen.Left,Math.Min(Left,screen.Right - Width));
            Top = Math.Max(screen.Top,Math.Min(Top,screen.Bottom - Height));
        }
        static Label TextLabel(string text, int size, bool bold = false) {
            return new Label { Text = text, AutoSize = true, ForeColor = Ink,
                Font = new Font("Microsoft YaHei UI",size,bold ? FontStyle.Bold : FontStyle.Regular),
                Margin = Padding.Empty, Anchor = AnchorStyles.Left };
        }
        static Bitmap LoadToolLogo(string key) {
            using (var stream = typeof(Connector).Assembly.GetManifestResourceStream(key + ".png"))
            using (var original = Image.FromStream(stream)) return new Bitmap(original);
        }
        static void AddRow(TableLayoutPanel parent, Control child) {
            int row = parent.RowCount++;
            parent.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            parent.Controls.Add(child,0,row);
        }
        static TableLayoutPanel Stack(Color fill, Padding padding) {
            var stack = new TableLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
                Dock = DockStyle.Top, BackColor = fill, Padding = padding, Margin = Padding.Empty, ColumnCount = 1 };
            stack.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            return stack;
        }
        static GraphicsPath Rounded(RectangleF box, float radius) {
            var path = new GraphicsPath();
            float diameter = 2*radius;
            path.AddArc(box.Left,box.Top,diameter,diameter,180,90);
            path.AddArc(box.Right-diameter,box.Top,diameter,diameter,270,90);
            path.AddArc(box.Right-diameter,box.Bottom-diameter,diameter,diameter,0,90);
            path.AddArc(box.Left,box.Bottom-diameter,diameter,diameter,90,90);
            path.CloseFigure();
            return path;
        }
        static Icon CreateBrandIcon() {
            using (var bitmap = LoadToolLogo("codex")) {
                IntPtr handle = bitmap.GetHicon();
                try { using (var icon = Icon.FromHandle(handle)) return (Icon)icon.Clone(); }
                finally { DestroyIcon(handle); }
            }
        }
        sealed class ActionButton : Button {
            Color accent;
            bool hover, pressed;
            internal Color Accent {
                set { if (accent != value) { accent = value; Invalidate(); } }
            }
            internal ActionButton(string text, Color accent) {
                this.accent = accent;
                Text = text;
                Font = new Font("Microsoft YaHei UI",10,FontStyle.Bold);
                Size = new Size(103,35);
                FlatStyle = FlatStyle.Flat;
                FlatAppearance.BorderSize = 0;
                SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                    ControlStyles.OptimizedDoubleBuffer | ControlStyles.Opaque,true);
            }
            protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hover = true; Invalidate(); }
            protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hover = pressed = false; Invalidate(); }
            protected override void OnMouseDown(MouseEventArgs e) { base.OnMouseDown(e); pressed = true; Invalidate(); }
            protected override void OnMouseUp(MouseEventArgs e) { base.OnMouseUp(e); pressed = false; Invalidate(); }
            protected override void OnTextChanged(EventArgs e) { base.OnTextChanged(e); Invalidate(); }
            protected override void OnPaint(PaintEventArgs e) {
                var g = e.Graphics;
                using (var background = new SolidBrush(Parent == null ? Color.White : Parent.BackColor))
                    g.FillRectangle(background,ClientRectangle);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                bool primary = !accent.IsEmpty;
                bool focus = Focused && ShowFocusCues;
                Color fill = !Enabled ? Canvas : primary ? (pressed ? ControlPaint.Dark(accent,.28f) :
                    hover ? ControlPaint.Dark(accent,.12f) : accent) : pressed || hover ? GrayTint : Color.White;
                using (var path = Rounded(new RectangleF(1,1,Width-3,Height-3),Height / 5f))
                using (var brush = new SolidBrush(fill))
                using (var border = new Pen(focus ? Ink : primary && Enabled ? fill : Line)) {
                    g.FillPath(brush,path);
                    g.DrawPath(border,path);
                }
                TextRenderer.DrawText(g,Text,Font,ClientRectangle,!Enabled ? Muted : primary ? Color.White : Ink,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            }
        }

        Form CreateDialog(string title, Size size, bool resizable = false) {
            var dialog = new Form();
            dialog.SuspendLayout();
            dialog.Text = title;
            dialog.Font = Font;
            dialog.AutoScaleDimensions = new SizeF(96,96);
            dialog.AutoScaleMode = AutoScaleMode.Dpi;
            dialog.FormBorderStyle = resizable ? FormBorderStyle.Sizable : FormBorderStyle.FixedDialog;
            dialog.ClientSize = size;
            dialog.StartPosition = FormStartPosition.CenterParent;
            dialog.BackColor = Color.White;
            dialog.MinimizeBox = dialog.MaximizeBox = dialog.ShowInTaskbar = false;
            return dialog;
        }
        static FlowLayoutPanel DialogButtons(params Button[] buttons) {
            var bar = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
                FlowDirection = FlowDirection.RightToLeft, Margin = new Padding(0,12,0,0) };
            bar.Controls.AddRange(buttons);
            return bar;
        }
        string AskForCode(ToolRow row, bool rebind, out string origin) {
            bool generic = String.IsNullOrWhiteSpace(row.PackageOrigin);
            int extra = generic ? 80 : 0;
            origin = row.PackageOrigin;
            using (var dialog = CreateDialog(rebind ? Language.T("重新绑定") : Language.T("绑定并连接"),new Size(476,270 + extra)))
            using (var logoImage = LoadToolLogo(row.Key))
            using (var textTooltip = new ToolTip()) {
                dialog.ShowIcon = false;
                var header = new Panel { Name = "pairingHeader", Bounds = new Rectangle(0,0,476,88), BackColor = Canvas };
                var badge = new PictureBox {
                    Image = logoImage, SizeMode = PictureBoxSizeMode.Zoom, Padding = new Padding(9),
                    Bounds = new Rectangle(24,20,48,48), BackColor = Color.White
                };
                var title = TextLabel(row.Title,16,true);
                title.Location = new Point(86,19);
                var destination = TextLabel(generic ? Language.T("填写自建站地址和一次性接入码") : Language.T("服务端  ·  ") + row.PackageOrigin,9);
                destination.AutoSize = false;
                destination.AutoEllipsis = true;
                destination.Bounds = new Rectangle(87,51,365,19);
                destination.ForeColor = Muted;
                textTooltip.SetToolTip(destination,destination.Text);
                header.Controls.AddRange(new Control[] { badge, title, destination });

                using (var address = new TextBox {
                    Name = "pairingOrigin", AccessibleName = Language.T("服务端地址"), Text = generic ? row.Origin : row.PackageOrigin,
                    Bounds = new Rectangle(24,131,428,32), Font = new Font("Segoe UI",11), MaxLength = 512
                }) {
                    if (generic) {
                        var serverLabel = TextLabel(Language.T("服务端地址（HTTP / HTTPS）"),10,true);
                        serverLabel.Location = new Point(24,102);
                        dialog.Controls.AddRange(new Control[] { serverLabel, address });
                    }
                    var label = TextLabel(Language.T("一次性接入码"),10,true);
                    label.Location = new Point(24,107 + extra);
                    var field = new Panel { Bounds = new Rectangle(24,133 + extra,428,48), BackColor = Color.White };
                    var input = new TextBox {
                        Name = "pairingCode", AccessibleName = label.Text, BorderStyle = BorderStyle.None,
                        Bounds = new Rectangle(12,10,318,27), Font = new Font("Consolas",14), ForeColor = Ink, MaxLength = 100
                    };
                    var paste = new ActionButton(Language.T("粘贴"),Color.Empty) {
                        Name = "pastePairingCode", Bounds = new Rectangle(349,7,70,34), AccessibleName = Language.T("从剪贴板粘贴接入码")
                    };
                    field.Layout += delegate { input.Top = Math.Max(2,(field.ClientSize.Height - input.Height) / 2); };
                    field.Paint += delegate(object sender, PaintEventArgs e) {
                        using (var pen = new Pen(input.Focused ? Teal : Line))
                            e.Graphics.DrawRectangle(pen,0,0,field.Width-1,field.Height-1);
                    };
                    input.Enter += delegate { field.Invalidate(); };
                    input.Leave += delegate { field.Invalidate(); };
                    paste.Click += delegate {
                        input.Focus();
                        try { if (Clipboard.ContainsText()) { input.SelectAll(); input.Paste(); } }
                        catch (ExternalException) { /* Standard keyboard paste remains available. */ }
                    };
                    field.Controls.AddRange(new Control[] { input, paste });
                    var help = TextLabel(Language.T("从网页的「添加Codex」复制一次性接入码。"),9);
                    help.Location = new Point(24,190 + extra);
                    help.Name = "pairingHint";
                    string hint = help.Text;

                    var footer = new Panel { Name = "pairingFooter", Bounds = new Rectangle(0,215 + extra,476,55), BackColor = Canvas };
                    var submit = new ActionButton(Language.T("绑定并连接"),Teal) {
                        Bounds = new Rectangle(321,9,131,36), DialogResult = DialogResult.OK, Enabled = false
                    };
                    var cancel = new ActionButton(Language.T("取消"),Color.Empty) {
                        Bounds = new Rectangle(230,9,81,36), DialogResult = DialogResult.Cancel
                    };
                    footer.Controls.AddRange(new Control[] { cancel, submit });
                    dialog.Controls.AddRange(new Control[] { header, label, field, help, footer });
                    EventHandler validate = delegate {
                        bool plain = address.Text.Trim().StartsWith("http:",StringComparison.OrdinalIgnoreCase);
                        help.Text = plain ? Language.T("HTTP 明文传输接入码和会话，请仅在可信网络使用。") : hint;
                        help.ForeColor = plain ? Color.FromArgb(155,72,8) : Muted;
                        submit.Enabled = !String.IsNullOrWhiteSpace(input.Text) && !String.IsNullOrWhiteSpace(address.Text);
                    };
                    input.TextChanged += validate;
                    address.TextChanged += validate;
                    validate(null, EventArgs.Empty);
                    dialog.AcceptButton = submit;
                    dialog.CancelButton = cancel;
                    dialog.ActiveControl = generic && address.Text.Length == 0 ? address : input;
                    dialog.ResumeLayout(true);
                    dialogOpen = true;
                    try {
                        if (dialog.ShowDialog(this) != DialogResult.OK) return null;
                        origin = address.Text.Trim();
                        return input.Text.Trim();
                    }
                    finally { dialogOpen = false; ScheduleAlerts(); }
                }
            }
        }

        void OpenLogs() {
            if (logsDialog != null) { logsDialog.Activate(); return; }
            var dialog = CreateDialog(Language.T("运行日志"),new Size(730,410),true);
            dialog.MinimumSize = new Size(520,310);
            dialog.ShowIcon = false;
            var layout = new TableLayoutPanel { ColumnCount = 1, RowCount = 3, Dock = DockStyle.Fill,
                Padding = new Padding(18,14,18,14), BackColor = Color.White };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent,100));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            var count = TextLabel("",10,true);
            count.Margin = new Padding(0,0,0,9);
            var view = new TextBox {
                Name = "runtimeLogView", AccessibleName = Language.T("运行日志"), Dock = DockStyle.Fill,
                Multiline = true, ReadOnly = true, WordWrap = false, ScrollBars = ScrollBars.Both, MaxLength = int.MaxValue,
                BackColor = Canvas, ForeColor = Ink, Font = new Font("Consolas",10), Margin = Padding.Empty
            };
            var close = new ActionButton(Language.T("关闭"),Color.Empty);
            var refresh = new ActionButton(Language.T("刷新"),Color.Empty);
            var copy = new ActionButton(Language.T("复制日志"),Teal);
            var clear = new ActionButton(Language.T("清除日志"),Color.Empty) { Name = "clearLogs" };
            var confirm = new ActionButton(Language.T("确认清除"),Red) { Name = "confirmClearLogs" };
            var cancel = new ActionButton(Language.T("取消"),Color.Empty) { Name = "cancelClearLogs" };
            Action<bool> confirming = delegate(bool pending) {
                close.Visible = refresh.Visible = copy.Visible = clear.Visible = !pending;
                confirm.Visible = cancel.Visible = pending;
                dialog.CancelButton = pending ? cancel : close;
                count.ForeColor = pending ? Red : Ink;
                if (pending) {
                    count.Text = Language.T("清除本机所有工具的运行日志？此操作无法撤销。");
                    cancel.Focus();
                }
            };
            Action show = delegate {
                confirming(false);
                string warning;
                var rows = runtimeLog.Snapshot(out warning);
                count.Text = (rows.Length == 0 ? Language.T("暂无运行记录") : Language.T("最近 ") + rows.Length.ToString("N0") + Language.T(" 条")) +
                    Language.T("  ·  最多保留 10,000 条") + (warning.Length > 0 ? Language.T("  ·  本地写入失败") : "");
                view.Text = rows.Length == 0 ? "" : String.Join("\r\n",rows);
                view.Select(view.TextLength,0);
                view.ScrollToCaret();
                copy.Enabled = clear.Enabled = rows.Length > 0;
                copy.Text = Language.T("复制日志");
            };
            close.Click += delegate { dialog.Close(); };
            refresh.Click += delegate { show(); };
            clear.Click += delegate { confirming(true); };
            cancel.Click += delegate { show(); };
            confirm.Click += delegate {
                string error = null;
                try { runtimeLog.Clear(); }
                catch (IOException e) { error = e.Message; }
                catch (UnauthorizedAccessException e) { error = e.Message; }
                show();
                if (error != null) {
                    count.ForeColor = Red;
                    count.Text = Language.T("清除失败，日志已保留。请检查文件占用和写入权限。");
                    MessageBox.Show(dialog,error,Language.T("清除日志失败"),MessageBoxButtons.OK,MessageBoxIcon.Warning);
                }
            };
            copy.Click += delegate {
                try { Clipboard.SetText(view.Text); copy.Text = Language.T("已复制"); }
                catch (ExternalException) { view.Focus(); view.SelectAll(); }
            };
            layout.Controls.Add(count,0,0);
            layout.Controls.Add(view,0,1);
            layout.Controls.Add(DialogButtons(close,copy,refresh,clear,cancel,confirm),0,2);
            dialog.Controls.Add(layout);
            confirming(false);
            dialog.FormClosed += delegate { logsDialog = null; };
            logsDialog = dialog;
            dialog.ResumeLayout(true);
            dialog.Show(this);
            show();
        }

        void Report(ToolRow row, string signal, string details, bool notify, string code = null, string logDetails = null) {
            string clean = RuntimeLog.Clean(details,code);
            if (clean.Length == 0) clean = Language.T("接入失败，进程没有提供进一步的诊断信息。");
            bool newSignal = row.Signal != signal;
            if (newSignal || row.Error != clean)
                runtimeLog.Append(row.Title,notify ? Language.T("错误") : Language.T("提示"),logDetails == null ? clean : RuntimeLog.Clean(logDetails,code));
            row.Error = clean;
            row.Signal = signal;
            if (notify && newSignal && queuedAlerts.Add(row)) {
                pendingAlerts.Enqueue(row);
                ScheduleAlerts();
            }
        }
        void ScheduleAlerts() {
            if (dialogOpen || alertScheduled || closing || pendingAlerts.Count == 0 || !IsHandleCreated) return;
            alertScheduled = true;
            BeginInvoke((Action)delegate {
                alertScheduled = false;
                if (dialogOpen || closing || pendingAlerts.Count == 0) return;
                var next = pendingAlerts.Dequeue();
                queuedAlerts.Remove(next);
                if (next.Error.Length > 0) OpenError(next);
                ScheduleAlerts();
            });
        }
        void OpenError(ToolRow row) {
            if (dialogOpen || closing || row.Error.Length == 0) return;
            dialogOpen = true;
            try {
                using (var dialog = CreateDialog(row.Title + Language.T(" · 接入错误"),new Size(620,366),true)) {
                    dialog.MinimumSize = new Size(460,286);
                    var panel = new TableLayoutPanel { ColumnCount = 1, RowCount = 3, Dock = DockStyle.Fill,
                        Padding = new Padding(18,14,18,14), BackColor = Color.White };
                    panel.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                    panel.RowStyles.Add(new RowStyle(SizeType.Percent,100));
                    panel.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                    panel.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
                    var heading = TextLabel(Language.T("错误详情"),14,true);
                    heading.ForeColor = Red;
                    heading.Margin = new Padding(0,0,0,10);
                    var details = new TextBox { Name = "errorDetails", AccessibleName = Language.T("错误详情"),
                        Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Both, WordWrap = false,
                        BackColor = Canvas, ForeColor = Ink, Dock = DockStyle.Fill, Margin = Padding.Empty,
                        Text = Language.T("客户端  ·  ") + row.Title + Language.T("\r\n服务端  ·  ") + row.Origin + "\r\n\r\n" + row.Error };
                    var close = new ActionButton(Language.T("关闭"),Color.Empty) { DialogResult = DialogResult.Cancel };
                    var copy = new ActionButton(Language.T("复制详情"),Teal) { Width = 124 };
                    copy.Click += delegate {
                        try { Clipboard.SetText(details.Text); copy.Text = Language.T("已复制"); }
                        catch (ExternalException) { details.Focus(); details.SelectAll(); }
                    };
                    panel.Controls.Add(heading,0,0);
                    panel.Controls.Add(details,0,1);
                    panel.Controls.Add(DialogButtons(close,copy),0,2);
                    dialog.Controls.Add(panel);
                    dialog.CancelButton = close;
                    dialog.ActiveControl = close;
                    dialog.ResumeLayout(true);
                    dialog.ShowDialog(this);
                }
            } finally { dialogOpen = false; ScheduleAlerts(); }
        }

        async Task<Dictionary<string,object>> Script(ToolRow row, string script, string args, string input = null) {
            var info = new ProcessStartInfo("powershell.exe","-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"scripts\\" +
                script + "\" -Tool " + row.Key + " " + args);
            info.WorkingDirectory = Program.AppDir;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            if (input != null) info.EnvironmentVariables["CODEX_WEB_DATA"] = row.DataRoot;
            info.RedirectStandardInput = info.RedirectStandardOutput = info.RedirectStandardError = true;
            info.StandardOutputEncoding = info.StandardErrorEncoding = Encoding.UTF8;
            using (var process = Process.Start(info)) {
                Task<string> stdout = process.StandardOutput.ReadToEndAsync(), stderr = process.StandardError.ReadToEndAsync();
                try {
                    if (input != null) {
                        var bytes = Encoding.UTF8.GetBytes(input);
                        await process.StandardInput.BaseStream.WriteAsync(bytes,0,bytes.Length);
                    }
                } catch (IOException) {
                    // A script can fail before it reads stdin. Its diagnostic output still carries the cause.
                } finally { process.StandardInput.Close(); }
                await Task.WhenAll(stdout,stderr);
                await Task.Run(() => process.WaitForExit());
                string result = stdout.Result.Trim().TrimStart('\uFEFF');
                if (process.ExitCode != 0)
                    throw new InvalidOperationException(Language.T("接入脚本退出（") + script + Language.T("，退出码 ") + process.ExitCode +
                        Language.T("）。\r\n") + stderr.Result + (result.Length == 0 ? "" : "\r\n" + result));
                return json.Deserialize<Dictionary<string,object>>(result);
            }
        }
        async Task ReadSettings(ToolRow row, bool initialize, bool notify) {
            if (closing) return;
            row.Loading = true;
            RefreshRow(row);
            try {
                var config = await Script(row,"client-ui.ps1",initialize ? "-Action Initialize" : "-Action Status");
                if (closing) return;
                row.Bound = (bool)config["bound"];
                row.DataRoot = (string)config["dataRoot"];
                row.DataDir = (string)config["data"];
                row.Origin = (string)config["origin"];
                row.PackageOrigin = (string)config["packageOrigin"];
                row.Loaded = true;
                if (row.Signal == "settings") row.Error = row.Signal = "";
                Text = "Codex Hub Client v" + config["version"] + " · " + Environment.MachineName;
            } catch (Exception error) {
                if (closing) return;
                row.Loaded = false;
                Report(row,"settings",error.Message,notify);
            } finally {
                row.Loading = false;
                if (!closing) RefreshRow(row);
            }
        }
        async Task ReadInstallations() {
            detect.Enabled = false;
            detect.Text = Language.T("检测中");
            try {
                var installed = await Script(codex,"client-ui.ps1","-Action Detect");
                if (closing) return;
                codex.UpdateInstallation(Flag(installed,codex.Key));
                if (codex.Worker != null && !codex.Busy) RefreshRow(codex);
            } catch (Exception error) {
                if (closing) return;
                runtimeLog.Append(Language.T("接入端"),Language.T("错误"),Language.T("无法检测安装状态。\r\n") + error.Message);
                if (codex.Installed != true) codex.UpdateInstallation(null);
            } finally {
                if (!closing) {
                    detect.Text = Language.T("重新检测");
                    detect.Enabled = true;
                }
            }
        }
        static string Value(Dictionary<string,object> data, string key) {
            object value;
            return data.TryGetValue(key,out value) ? value as string ?? "" : "";
        }
        static bool Flag(Dictionary<string,object> data, string key) {
            object value;
            return data.TryGetValue(key,out value) && value is bool && (bool)value;
        }
        Dictionary<string,object> Heartbeat(ToolRow row) {
            var file = Path.Combine(row.DataDir,"client-status.json");
            try {
                if ((DateTime.UtcNow - File.GetLastWriteTimeUtc(file)).TotalSeconds >= 12) return null;
                var snapshot = json.Deserialize<Dictionary<string,object>>(File.ReadAllText(file));
                object pid;
                if (snapshot != null && snapshot.TryGetValue("pid",out pid) && pid is int && (int)pid == row.Worker.Id)
                    return snapshot;
            } catch (IOException) {
            } catch (ArgumentException) {
            } catch (InvalidOperationException) {
            }
            return null;
        }
        bool ApprovalConfigured() {
            return codex.Loaded && File.Exists(Path.Combine(codex.DataRoot,"web-approval","enabled.json"));
        }
        bool ConfirmStop() {
            return !UsesSharedServer(codex.Origin) || codex.Worker == null || codex.Worker.HasExited || confirmDisconnect();
        }
        bool ConfirmDisconnect() {
            return MessageBox.Show(this,Language.T("停止接入会断开桌面版并中断运行中的任务。请先退出桌面版。确定停止？"),
                Text,MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        }
        static bool DesktopOpen() {
            int session;
            using (var self = Process.GetCurrentProcess()) session = self.SessionId;
            var processes = Process.GetProcessesByName("ChatGPT");
            try {
                foreach (var item in processes) {
                    try {
                        if (item.SessionId != session || item.HasExited) continue;
                        string path = item.MainModule.FileName;
                        if (path.IndexOf(@"\OpenAI.Codex_",StringComparison.OrdinalIgnoreCase) >= 0 &&
                            path.EndsWith(@"\app\ChatGPT.exe",StringComparison.OrdinalIgnoreCase)) return true;
                    } catch (System.ComponentModel.Win32Exception) {
                        // Do not start a second instance when a process cannot be inspected.
                        return true;
                    } catch (InvalidOperationException) { }
                }
                return false;
            } finally {
                foreach (var item in processes) item.Dispose();
            }
        }
        bool WaitForDesktopExit() {
            if (!desktopRunning()) return true;
            using (var dialog = new Form {
                Text = Language.T("请先退出 Codex 桌面版"), Icon = Icon, ShowInTaskbar = false,
                FormBorderStyle = FormBorderStyle.FixedDialog, StartPosition = FormStartPosition.CenterParent,
                MaximizeBox = false, MinimizeBox = false, BackColor = Color.White, Font = Font,
                AutoScaleDimensions = new SizeF(96,96), AutoScaleMode = AutoScaleMode.Dpi, ClientSize = new Size(442,188)
            })
            using (var poll = new Timer { Interval = 600 }) {
                var title = TextLabel(Language.T("Codex 桌面版正在运行"),13,true);
                title.Location = new Point(22,17);
                var note = TextLabel(Language.T("请保存工作并完全退出 Codex。检测到退出后会自动继续连接，并重新打开桌面版。"),10);
                note.ForeColor = Muted;
                note.MaximumSize = new Size(396,0);
                note.Location = new Point(22,57);
                var cancel = new ActionButton(Language.T("取消"),Color.Empty) {
                    Bounds = new Rectangle(316,133,104,36), DialogResult = DialogResult.Cancel
                };
                dialog.Controls.AddRange(new Control[] {title,note,cancel});
                dialog.CancelButton = cancel;
                poll.Tick += delegate {
                    if (!desktopRunning()) dialog.DialogResult = DialogResult.OK;
                };
                poll.Start();
                return dialog.ShowDialog(this) == DialogResult.OK && !closing;
            }
        }
        static void StartDesktopProcess(ProcessStartInfo launch) {
            using (var process = Process.Start(launch)) {
                if (process == null) throw new Exception(Language.T("无法启动桌面版。"));
            }
        }
        void LaunchDesktop() {
            var worker = codex.Worker;
            if (closing || worker == null || worker.DesktopPort == 0 || worker.HasExited) return;
            worker.AutoLaunchPending = false;
            desktopButton.Enabled = false;
            try {
                if (desktopRunning()) throw new Exception(Language.T("请完全退出已打开的 Codex 桌面版，然后重试。"));
                var launch = new ProcessStartInfo(worker.DesktopExe) {
                    UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(worker.DesktopExe)
                };
                launch.EnvironmentVariables.Remove("CODEX_APP_SERVER_FORCE_CLI");
                launch.EnvironmentVariables["CODEX_APP_SERVER_WS_URL"] = "ws://127.0.0.1:" + worker.DesktopPort + "/" + worker.DesktopKey;
                startDesktop(launch);
                worker.LaunchTime = DateTime.UtcNow;
                runtimeLog.Append(codex.Title,Language.T("信息"),Language.T("正在等待桌面版接入。"));
            } catch (Exception error) {
                runtimeLog.Append(codex.Title,Language.T("错误"),error.Message);
                MessageBox.Show(this,error.Message,Text,MessageBoxButtons.OK,MessageBoxIcon.Warning);
            }
        }
        static bool UsesSharedServer(string origin) {
            return !String.IsNullOrEmpty(origin) && origin.StartsWith("https://", StringComparison.OrdinalIgnoreCase);
        }
        void RefreshRow(ToolRow row) {
            bool legacy = row.Bound && !UsesSharedServer(row.Origin);
            sharedLabel.Text = Language.T(legacy ? "桌面模式 · HTTP" : "共用 App Server");
            updateButton.Enabled = false;
            if (row.Worker == null || row.Worker.HasExited) {
                updateLabel.ForeColor = Muted;
                updateLabel.Text = Language.T("未启用签名更新") + Environment.NewLine + Language.T("关闭窗口即断开，下次打开需手动连接。");
            }
            desktopButton.Enabled = false;
            desktopButton.Text = Language.T(legacy ? "请手动打开桌面版" : "桌面自动启动");
            if (row.Loading) { row.UpdateStatus(Language.T("读取中"),Language.T("正在读取本机绑定。"),Muted,GrayTint); return; }
            if (!row.Loaded) { row.UpdateStatus(Language.T("读取失败"),Language.T("无法读取本机接入设置。"),Red,RedTint); return; }
            if (row.Busy) { row.UpdateStatus(Language.T("连接中"),Language.T("正在检查接入并启动连接。"),Amber,AmberTint); return; }
            if (row.Worker == null) {
                if (row.Error.Length > 0) row.UpdateStatus(Language.T("连接失败"),Language.T("打开错误详情查看失败原因。"),Red,RedTint);
                else if (row.Bound) row.UpdateStatus(Language.T("已停止"),Language.T("已保存本机绑定，点击下方按钮即可连接。"),Muted,GrayTint);
                else row.UpdateStatus(Language.T("未绑定"),Language.T("请使用网页中生成的一次性接入码绑定本机。"),Muted,GrayTint);
                return;
            }
            if (row.Worker.HasExited) {
                var details = row.Worker.ExitDetails();
                Report(row,"exit",details,true,logDetails:details.Split('\r')[0]);
                StopWorker(row);
                row.UpdateStatus(Language.T("连接失败"),Language.T("接入进程已退出。"),Red,RedTint);
                return;
            }
            var status = Heartbeat(row);
            if (status == null) {
                if ((DateTime.UtcNow - row.Worker.Started).TotalSeconds > 20)
                    Report(row,"timeout",Language.T("20 秒内没有收到本机接入状态，仍在等待。"),false);
                row.UpdateStatus(Language.T("连接中"),Language.T("正在等待本机接入进程。"),Amber,AmberTint);
                return;
            }
            bool attached = Flag(status,"desktopAttached");
            string state = Value(status,"updateState");
            string version = Value(status,"businessVersion");
            string updateText = state == "manual" ? Language.T("请下载完整包") + " v" + Value(status,"latestVersion") :
                state == "failed" ? Language.T("更新失败，稍后重试") :
                state == "checking" ? Language.T("正在检查更新…") :
                state == "waiting" ? Language.T("等待请求完成") :
                state == "updated" ? Language.T("已自动更新") :
                state == "current" ? Language.T("已是最新版本") : Language.T("未启用签名更新");
            updateLabel.Text = (version.Length > 0 ? Language.T("业务模块") + " v" + version + Environment.NewLine : "") + updateText;
            updateLabel.ForeColor = state == "manual" || state == "failed" ? Amber : state == "updated" ? Teal : Muted;
            updateButton.Enabled = state.Length > 0 && state != "checking" && state != "waiting";
            if (attached) {
                row.Worker.AutoLaunchPending = false;
                row.Worker.LaunchTime = DateTime.MinValue;
                desktopButton.Text = Language.T("桌面已接入");
            }
            if (!Flag(status,"connected")) {
                string error = Value(status,"connectionError");
                bool stopped = Flag(status,"connectionStopped");
                string message = Value(status,"message");
                if (stopped) {
                    string cause = error.Length > 0 ? error : message.Length > 0 ? message :
                        Language.T("连接已停止，请检查接入设置后重试。");
                    Report(row,"relay-terminal",cause + "\r\n" + row.Worker.Output(),true,logDetails:cause);
                } else if (error.Length > 0) {
                    Report(row,"relay",error,false);
                }
                row.UpdateStatus(stopped ? Language.T("连接失败") : error.Length > 0 ? Language.T("重连中") : Language.T("连接中"),
                    message.Length > 0 ? Language.T(message) : Language.T("正在连接聚合服务。"),stopped ? Red : Amber,stopped ? RedTint : AmberTint);
                return;
            }
            bool ready = Flag(status,row.Key);
            if (row.Signal == "relay" || row.Signal == "relay-terminal" || row.Signal == "timeout") {
                runtimeLog.Append(row.Title,Language.T("信息"),Language.T("聚合服务连接已恢复。"));
                row.Error = row.Signal = "";
            }
            if (!ready) {
                string local = Value(status,"localIssue");
                row.UpdateStatus(Language.T("连接中"),local.Length > 0 ? Language.T(local) :
                    Language.T(legacy ? "请手动打开桌面版" : "正在连接本机 App Server。"),Amber,AmberTint);
                return;
            }
            row.UpdateInstallation(true);
            var worker = row.Worker;
            if (legacy) {
                row.UpdateStatus(Language.T("在线"),Language.T("服务端已连接，桌面已就绪。"),Green,GreenTint);
                return;
            }
            if (!attached && worker.DesktopPort == 0) {
                row.UpdateStatus(Language.T("连接中"),Language.T(legacy ? "请手动打开桌面版" : "正在连接本机 App Server。"),Amber,AmberTint);
                return;
            }
            // Consume this once per worker. Reconnects must not reopen a deliberately closed desktop.
            if (worker.AutoLaunchPending) {
                LaunchDesktop();
                if (closing || worker != row.Worker) return;
            }
            bool launching = !attached && (DateTime.UtcNow - worker.LaunchTime).TotalSeconds < 15;
            desktopButton.Enabled = !attached && !launching;
            desktopButton.Text = Language.T(attached ? "桌面已接入" : launching ? "正在启动" : "启动桌面版");
            string detail = attached ? "网页与桌面已共用 App Server。" : launching ? "正在等待桌面版接入。" :
                worker.LaunchTime != DateTime.MinValue ? "桌面未接入，请退出桌面版后重试。" : "网页已就绪，可从下方启动桌面版。";
            row.UpdateStatus(Language.T("在线"),Language.T(detail),Green,GreenTint);
        }
        static void StopWorker(ToolRow row) {
            var worker = row.Worker;
            row.Worker = null;
            if (worker != null) worker.Dispose();
        }
        async Task Connect(ToolRow row, bool rebind) {
            if (!row.Loaded || row.Loading || row.Busy || closing) return;
            if (row.Worker != null) {
                MessageBox.Show(this,Language.T("请先停止连接，再重新绑定。"),Text);
                return;
            }
            string origin = row.Origin;
            string code = rebind || !row.Bound ? AskForCode(row,rebind,out origin) : "";
            if (code == null || closing) return;
            bool shared = UsesSharedServer(origin);
            if (shared && !WaitForDesktopExit()) return;
            bool migrateHook = shared && ApprovalConfigured();
            if (migrateHook && MessageBox.Show(this,
                Language.T("共用 App Server 已支持网页审批。是否移除旧版 Codex Hub 审批钩子并继续连接？"),
                Text,MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            row.Busy = true;
            row.Error = row.Signal = "";
            RefreshRow(row);
            try {
                if (migrateHook) await Script(row,"approvals.ps1","-Action Disable","{}");
                if (closing) return;
                var launch = await Script(row,"connect.ps1","",json.Serialize(new { code, rebind, origin }));
                if (closing) return;
                StopWorker(row);
                if (rebind || !row.Bound) {
                    await ReadSettings(row,false,true);
                    if (closing || !row.Loaded) return;
                }
                if (UsesSharedServer(row.Origin) && !WaitForDesktopExit()) return;
                runtimeLog.Append(row.Title,Language.T("信息"),code.Length > 0 ? Language.T("绑定成功，正在启动接入进程。") : Language.T("正在启动接入进程。"));
                row.Worker = new Worker((string)launch["node"],row.Key,row.Title,row.DataRoot,(string)launch["binary"],runtimeLog,UsesSharedServer(row.Origin));
            } catch (Exception error) {
                if (!closing) Report(row,"connect",error.Message,true,code);
            } finally {
                row.Busy = false;
                if (!closing) RefreshRow(row);
            }
        }
    }
}
