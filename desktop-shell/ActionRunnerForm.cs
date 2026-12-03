// 通用「适配器动作」执行窗口：跑一条 van 子命令，显示日志，最后解析 __RESULT__ 那一行
// 桌面端本身不认识任何具体适配器，动作全部由 config.schema.json 里的 action 字段声明
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace VanBotDesktop
{
    public class ActionRunnerForm : Form
    {
        public Dictionary<string, object> Result = new Dictionary<string, object>();
        public string ResultError = "";

        readonly string homeDir;
        readonly string[] cliArgs;
        readonly TextBox logBox;
        readonly RButton start;
        Process proc;

        // 二维码：很多扫码登录的脚本会把码打成 █▀▄ 半块字符，终端里很难扫，
        // 这里从日志里认出来重绘成真正的位图，直接能扫。
        readonly PictureBox qrBox;
        readonly Label qrTip;
        readonly List<string> rawLines = new List<string>();
        string lastQrHash = "";

        public ActionRunnerForm(string homeDir, string title, string warning, string[] cliArgs)
        {
            this.homeDir = homeDir ?? "";
            this.cliArgs = cliArgs ?? new string[0];

            Text = title;
            BackColor = Ui.Bg;
            ForeColor = Ui.Text;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterParent;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = false;
            ClientSize = new Size(668, 480);
            Font = Ui.Font(9f, FontStyle.Regular);

            var titleLabel = new Label
            {
                Text = title,
                ForeColor = Ui.Text,
                Font = Ui.Font(11f, FontStyle.Bold),
                AutoSize = true,
                Location = new Point(18, 14),
            };
            var warn = new Label
            {
                Text = warning ?? "",
                ForeColor = Ui.Amber,
                Font = Ui.Font(8.5f, FontStyle.Regular),
                AutoSize = false,
                Size = new Size(632, 42),
                Location = new Point(18, 42),
            };
            logBox = new TextBox
            {
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                Location = new Point(18, 92),
                Size = new Size(632, 320),
                BackColor = Ui.Surface,
                ForeColor = Ui.Text,
                BorderStyle = BorderStyle.FixedSingle,
                Font = new Font("Consolas", 9f),
                WordWrap = false,
            };
            qrTip = new Label
            {
                Text = "用手机扫描右侧二维码",
                ForeColor = Ui.Amber,
                Font = Ui.Font(9f, FontStyle.Bold),
                AutoSize = false,
                Size = new Size(300, 20),
                Location = new Point(668, 72),
                Visible = false,
            };
            qrBox = new PictureBox
            {
                Location = new Point(668, 94),
                Size = new Size(300, 300),
                SizeMode = PictureBoxSizeMode.Zoom,
                BackColor = Color.White,
                BorderStyle = BorderStyle.FixedSingle,
                Visible = false,
            };
            start = new RButton("开始") { Size = new Size(120, 34), Location = new Point(424, 424) };
            var close = new RButton("关闭")
            {
                Size = new Size(96, 34),
                Location = new Point(554, 424),
                Back = Ui.Surface2,
                BackHover = Color.FromArgb(38, 43, 51),
                TextColor = Ui.Text,
            };
            start.Click += delegate { StartRun(); };
            close.Click += delegate { Close(); };

            Controls.Add(titleLabel);
            Controls.Add(warn);
            Controls.Add(logBox);
            Controls.Add(qrTip);
            Controls.Add(qrBox);
            Controls.Add(start);
            Controls.Add(close);

            FormClosing += delegate(object s, FormClosingEventArgs e)
            {
                if (proc != null && !proc.HasExited)
                {
                    if (MessageBox.Show(this, "任务还在进行，关闭会中止它。确定关闭吗？", "确认",
                        MessageBoxButtons.OKCancel, MessageBoxIcon.Warning) != DialogResult.OK)
                    {
                        e.Cancel = true;
                        return;
                    }
                    try { proc.Kill(); } catch { }
                }
            };
        }

        void Append(string line)
        {
            if (logBox.IsDisposed) return;
            if (logBox.InvokeRequired)
            {
                try { logBox.BeginInvoke((Action)delegate { Append(line); }); } catch { }
                return;
            }
            rawLines.Add(line);
            if (IsQrLine(line))
            {
                // 半块字符拼的二维码：先攒着，等整块打完再一次性画成图，不进日志框
                qrRun.Add(line.TrimEnd('\r'));
                return;
            }
            FlushQrRun();
            logBox.AppendText(line + "\r\n");
        }

        readonly List<string> qrRun = new List<string>();

        // █=上下都黑 ▀=上半黑 ▄=下半黑 空格=全白，这是终端二维码的标准画法
        static bool IsQrChar(char c)
        {
            return c == '█' || c == '▀' || c == '▄' || c == ' ';
        }

        static bool IsQrLine(string line)
        {
            string s = (line ?? "").TrimEnd('\r');
            if (s.Length < 10) return false;
            for (int i = 0; i < s.Length; i++) if (!IsQrChar(s[i])) return false;
            // 二维码四周的静区就是整行空格，所以空行也要算进块里；
            // 是不是真二维码交给 FlushQrRun 按"整块有没有黑点"判断
            return true;
        }

        void FlushQrRun()
        {
            if (qrRun.Count == 0) return;
            var rows = new List<string>(qrRun);
            qrRun.Clear();
            bool hasBlock = false;
            foreach (var r in rows) { if (r.IndexOfAny(new char[] { '█', '▀', '▄' }) >= 0) { hasBlock = true; break; } }
            // 太矮、或者整块全是空格（普通空行）就不当二维码，原样打回日志
            if (rows.Count < 10 || !hasBlock)
            {
                foreach (var r in rows) logBox.AppendText(r + "\r\n");
                return;
            }
            ShowQr(rows);
        }

        void ShowQr(List<string> rows)
        {
            var sb = new StringBuilder();
            int w = 0;
            foreach (var r in rows) { if (r.Length > w) w = r.Length; sb.Append(r).Append('\n'); }
            string key = w + "x" + rows.Count + ":" + sb.ToString().GetHashCode();
            if (key == lastQrHash) return; // 同一个码不重复画（进程可能会分两次输出）
            lastQrHash = key;

            int h = rows.Count * 2;
            int scale = Math.Max(1, Math.Min(8, 300 / Math.Max(w, h)));
            int pad = scale * 2; // 再留一圈白边，静区大一点更好扫
            var bmp = new Bitmap(w * scale + pad * 2, h * scale + pad * 2);
            using (var g = Graphics.FromImage(bmp))
            {
                g.Clear(Color.White);
                using (var black = new SolidBrush(Color.Black))
                {
                    for (int y = 0; y < rows.Count; y++)
                    {
                        string r = rows[y];
                        for (int x = 0; x < r.Length; x++)
                        {
                            char c = r[x];
                            bool top = c == '█' || c == '▀';
                            bool bottom = c == '█' || c == '▄';
                            if (top) g.FillRectangle(black, pad + x * scale, pad + (y * 2) * scale, scale, scale);
                            if (bottom) g.FillRectangle(black, pad + x * scale, pad + (y * 2 + 1) * scale, scale, scale);
                        }
                    }
                }
            }

            if (qrBox.Image != null) qrBox.Image.Dispose();
            qrBox.Image = bmp;
            qrBox.Visible = true;
            qrTip.Visible = true;
            if (ClientSize.Width < 990)
            {
                ClientSize = new Size(990, ClientSize.Height);
                start.Location = new Point(744, 424);
                if (Controls.Count > 0)
                {
                    foreach (Control c in Controls)
                    {
                        if (c is RButton && c != start && c.Text == "关闭")
                        {
                            c.Location = new Point(876, 424);
                            break;
                        }
                    }
                }
            }
        }

        void StartRun()
        {
            if (homeDir.Length == 0 || !Directory.Exists(homeDir))
            {
                Append("[错误] 找不到框架目录：" + homeDir);
                return;
            }
            if (cliArgs.Length == 0)
            {
                Append("[错误] 适配器没有声明要执行的命令");
                return;
            }

            start.Enabled = false;
            Result = new Dictionary<string, object>();
            ResultError = "";
            logBox.Clear();
            rawLines.Clear();
            qrRun.Clear();
            lastQrHash = "";
            qrBox.Visible = false;
            qrTip.Visible = false;

            string nodeExe = Path.Combine(Path.Combine(homeDir, "runtime"), "node.exe");
            if (!File.Exists(nodeExe)) nodeExe = "node";
            string tsx = Path.Combine(homeDir, Path.Combine(Path.Combine(Path.Combine("node_modules", "tsx"), "dist"), "cli.mjs"));
            string args = File.Exists(tsx)
                ? "\"node_modules/tsx/dist/cli.mjs\" \"bin/van.mjs\""
                : "\"bin/van.mjs\"";
            foreach (var a in cliArgs)
            {
                args += " ";
                args += (a.IndexOf(' ') >= 0 || a.Length == 0) ? "\"" + a.Replace("\"", "\\\"") + "\"" : a;
            }

            try
            {
                var psi = new ProcessStartInfo(nodeExe, args);
                psi.WorkingDirectory = homeDir;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                try
                {
                    psi.StandardOutputEncoding = Encoding.UTF8;
                    psi.StandardErrorEncoding = Encoding.UTF8;
                }
                catch { }

                proc = new Process();
                proc.StartInfo = psi;
                proc.EnableRaisingEvents = true;
                proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) OnLine(e.Data); };
                proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) OnLine("[stderr] " + e.Data); };
                proc.Exited += delegate { OnExit(); };
                proc.Start();
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                Append("[开始] " + args);
            }
            catch (Exception ex)
            {
                Append("[错误] 启动失败：" + ex.Message);
                start.Enabled = true;
            }
        }

        void OnLine(string line)
        {
            if (line.StartsWith("__RESULT__ "))
            {
                var json = line.Substring("__RESULT__ ".Length);
                try
                {
                    Result = MiniJson.AsMap(MiniJson.Parse(json));
                    if (!MiniJson.Bool(Result, "ok", false)) ResultError = MiniJson.Str(Result, "error", "执行失败");
                }
                catch
                {
                    ResultError = "结果解析失败";
                }
                return;
            }
            Append(line);
        }

        void OnExit()
        {
            try
            {
                if (start.IsDisposed) return;
                if (start.InvokeRequired)
                {
                    try { start.BeginInvoke((Action)delegate { OnExit(); }); } catch { }
                    return;
                }
                start.Enabled = true;
                start.Text = "重新执行";
                FlushQrRun(); // 二维码可能是进程的最后一段输出，退出时要补画
                if (MiniJson.Bool(Result, "ok", false)) Append("[完成] 见上面对话框提示。");
                else Append("[失败] " + (ResultError.Length > 0 ? ResultError : "没有拿到结果"));
            }
            catch { }
        }
    }
}
