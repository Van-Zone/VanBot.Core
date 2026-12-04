// 主窗口：左侧图标导航栏 + 右侧分页内容
// 只做外壳：启动 node src/index.js、显示输出、开关目录与配置。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace VanBotDesktop
{
    public class MainForm : Form
    {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool CreateHardLink(string newName, string existingName, IntPtr securityAttributes);

        string appDir = "";
        string homeDir = "";
        bool marketOpen;
        string idmapDir = "";
        long frameworkStartedAt = 0;
        readonly FrameworkRunner runner = new FrameworkRunner();
        ConfigSnapshot snap;

        // 顶部
        Panel topBar;
        Panel shellBody;
        Label brand;
        RButton btnTheme;
        RButton btnStart, btnStop;
        CaptionButton btnRestart;
        CaptionButton btnMin, btnClose;
        Image headerArt;

        // 导航
        Panel rail;
        int pageIndex = 0;
        readonly string[] navGlyphs = { "\uE80F", "\uE716", "\uE71D", "\uE7C3", "\uE713" };
        readonly string[] navLabels = { "主页", "账号", "插件", "设置" };

        // 页面容器
        Panel pageHost;
        Panel pageOverview, pageBots, pagePlugins, pageSettings;
        ScrollList botsTable, pluginsTable;
        TableHeader botsHead, pluginsHead;
        ContextMenuStrip botsMenu, pluginsMenu;
        Image logo, sideArt;
        DataGridView logGrid;
        ContextMenuStrip logMenu;
        Font logBlockFont;
        int logBlockRowHeight = 18;
        readonly List<string> logArtLines = new List<string>();
        DateTime logArtTime;
        string logArtSource = "";
        string logArtKind = "";
        readonly List<string> logAsciiLines = new List<string>();
        DateTime logAsciiTime;
        string logAsciiSource = "";
        string logAsciiKind = "";
        int logSeq = 0;
        bool layingOutLogColumns = false;
        long webuiPos = 0;
        string webuiEventFile = "";
        bool logAutoScroll = true;
        string logFilter = "";
        RichTextBox logBox;
        CheckBox chkAutoScroll;


        Panel statusPanel;
        Label statusState, statusPid, statusUptime, statusBots, statusPlugins, statusPath;
        ScrollList dragList;
        Point dragStart;
        TableRow lastRow;
        Marquee marq;
        readonly List<TableRow> dragBase = new List<TableRow>();
        ScrollList marqList;
        TableRow dragRow;
        bool dragCtrl, dragShift;
        Rectangle dragRect;
        NotifyIcon tray;
        ToolTip tips;
        StreamWriter logFile;
        string lastSignature = "";
        bool closing;

        public MainForm()
        {
            appDir = System.IO.Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory);
            RemoteAssets.EnsureLoaded();
            homeDir = LoadFrameworkHome();
            idmapDir = homeDir;
            Text = "VanBot.Core";
            Size = new Size(960, 620);
            FormBorderStyle = FormBorderStyle.None;
            MaximizeBox = false;
            MinimumSize = new Size(960, 620);
            MaximumSize = new Size(960, 620);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Ui.Bg;
            ForeColor = Ui.Text;
            Font = Ui.Font(9f, FontStyle.Regular);
            AutoScaleMode = AutoScaleMode.Dpi;
            DoubleBuffered = true;

            LoadTheme();
            logo = LoadLogo();
            sideArt = LoadSideArt();
            headerArt = LoadHeaderArt();
            ApplyWindowIcon();
            BuildUi();
            WireRunner();
            ClearPreviousLogs();
            OpenLogFile();
            Shown += delegate { Program.Log("main shown " + Left + "," + Top + " " + Width + "x" + Height); };
            // 从最小化还原时强制整窗重排重绘，避免无边框窗口只画出部分控件
            Resize += delegate
            {
                if (WindowState != FormWindowState.Normal) return;
                BeginInvoke((MethodInvoker)delegate
                {
                    if (IsDisposed) return;
                    PerformLayout();
                    if (topBar != null) topBar.Refresh();
                    if (rail != null) rail.Refresh();
                    if (pageHost != null) pageHost.Refresh();
                    Refresh();
                });
            };
            var t = new System.Windows.Forms.Timer();
            t.Interval = 1000;
            t.Tick += delegate
            {
                TickStatus();
                PollWebMessages();
                if (Environment.TickCount % 4000 < 1000) RefreshConfig();
            };
            t.Start();

            ShowPage(0);
            int startPage;            if (int.TryParse(Environment.GetEnvironmentVariable("VANBOT_START_PAGE"), out startPage)
                && startPage >= 0 && startPage < navLabels.Length)
                ShowPage(startPage);
            WriteLog("[ui] 工作目录 " + homeDir, Ui.Text);
            if (!Directory.Exists(homeDir))
                WriteLog("[ui] 当前目录没有 config.json，框架未安装完整", Ui.Red);
        }

        // 远程资源清单里的 logo，白底抠成透明后再缩到 96 见方缓存
        Image LoadLogo()
        {
            try
            {
                var f = RemoteAssets.LocalPath("logo");
                if (f == null) return null;

                var bmp = new Bitmap(128, 128);
                using (var src = Image.FromFile(f))
                using (var g = Graphics.FromImage(bmp))
                {
                    g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
                    g.DrawImage(src, new Rectangle(0, 0, 128, 128));
                }

                for (int y = 0; y < bmp.Height; y++)
                {
                    for (int x = 0; x < bmp.Width; x++)
                    {
                        var c = bmp.GetPixel(x, y);
                        if (c.A == 0) continue; // 已经是透明像素，不要再填回不透明
                        int min = Math.Min(c.R, Math.Min(c.G, c.B));
                        int a;
                        if (min >= 246) a = 0;
                        else if (min <= 205) a = 255;
                        else a = (246 - min) * 255 / 41;
                        a = Math.Min(a, c.A);
                        if (a < 255) bmp.SetPixel(x, y, Color.FromArgb(a, c.R, c.G, c.B));
                    }
                }
                return bmp;
            }
            catch { return null; }
        }

        // 侧边栏底部配图：原比例缩放，保留透明背景，读不到就不画
        Image LoadSideArt()
        {
            try
            {
                var f = RemoteAssets.LocalPath("sidebar");
                if (f == null) return null;
                using (var src = Image.FromFile(f))
                    return new Bitmap(src);
            }
            catch { return null; }
        }

        // 顶部横幅
        Image LoadHeaderArt()
        {
            try
            {
                var f = RemoteAssets.LocalPath("header");
                if (f == null) return null;
                using (var src = Image.FromFile(f))
                    return new Bitmap(src);
            }
            catch { return null; }
        }


        [DllImport("user32.dll")]
        static extern bool ReleaseCapture();
        [DllImport("user32.dll")]
        static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        // 无边框窗口靠顶部区域拖动
        void DragWindow()
        {
            ReleaseCapture();
            SendMessage(Handle, 0xA1, (IntPtr)0x2, IntPtr.Zero);
        }

        // ── 界面 ────────────────────────────────────────────────
        void BuildUi()
        {
            // 底部状态条（先加，Dock Bottom 才不会被内容区盖住）
            // 不画顶边线：否则会被右侧路径标签遮成半截悬空线
            statusPanel = new Panel { Dock = DockStyle.Bottom, Height = 30, BackColor = Ui.Rail };
            statusState = new Label { Text = "已停止", ForeColor = Ui.Muted, AutoSize = false, Size = new Size(72, 30), Location = new Point(16, 0), TextAlign = ContentAlignment.MiddleLeft, Font = Ui.Font(8.5f, FontStyle.Regular) };
            statusPid = new Label { Text = "PID -", ForeColor = Ui.Muted, AutoSize = false, Size = new Size(100, 30), Location = new Point(92, 0), TextAlign = ContentAlignment.MiddleLeft, Font = Ui.Font(8.5f, FontStyle.Regular) };
            statusUptime = new Label { Text = "运行 -", ForeColor = Ui.Muted, AutoSize = false, Size = new Size(100, 30), Location = new Point(198, 0), TextAlign = ContentAlignment.MiddleLeft, Font = Ui.Font(8.5f, FontStyle.Regular) };
            statusBots = new Label { Text = "账号 -", ForeColor = Ui.Muted, AutoSize = false, Size = new Size(120, 30), Location = new Point(302, 0), TextAlign = ContentAlignment.MiddleLeft, Font = Ui.Font(8.5f, FontStyle.Regular) };
            statusPlugins = new Label { Text = "插件 -", ForeColor = Ui.Muted, AutoSize = false, Size = new Size(120, 30), Location = new Point(426, 0), TextAlign = ContentAlignment.MiddleLeft, Font = Ui.Font(8.5f, FontStyle.Regular) };
            statusPath = new Label
            {
                Text = homeDir,
                ForeColor = Ui.Dim,
                AutoSize = false,
                AutoEllipsis = true,
                TextAlign = ContentAlignment.MiddleRight,
                Dock = DockStyle.Right,
                Width = 380,
                Font = Ui.Font(8.5f, FontStyle.Regular),
                Padding = new Padding(0, 0, 16, 0),
            };
            statusPanel.Controls.Add(statusState);
            statusPanel.Controls.Add(statusPid);
            statusPanel.Controls.Add(statusUptime);
            statusPanel.Controls.Add(statusBots);
            statusPanel.Controls.Add(statusPlugins);
            statusPanel.Controls.Add(statusPath);
            statusPanel.Controls.Add(new Panel { Dock = DockStyle.Bottom, Height = 1, BackColor = Ui.Border });

            // 顶部：无系统标题栏，自绘横幅和窗口按钮
            topBar = new Panel { Dock = DockStyle.Top, Height = 110, BackColor = Ui.Bg };
            topBar.Paint += PaintHeader;
            topBar.MouseDown += delegate(object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) DragWindow(); };

            brand = new Label
            {
                Text = "VanBot.Core",
                Font = Ui.Font(13.5f, FontStyle.Bold),
                ForeColor = Color.FromArgb(72, 132, 255),
                AutoSize = true,
                BackColor = Color.Transparent,
            };
            brand.Location = new Point(69, 24 + (48 - brand.PreferredHeight) / 2);
            brand.MouseDown += delegate(object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) DragWindow(); };

            // 中段：日夜切换 / 开启 / 关闭，整体水平居中
            var mid = new Panel
            {
                Size = new Size(244, 30),
                Location = new Point((ClientSize.Width - 244) / 2, 40),
                BackColor = Color.Transparent,
            };
            btnTheme = new RButton("夜间") { Size = new Size(60, 30), Location = new Point(0, 0), Back = Ui.Surface2, BackHover = Theme.IsDark ? Color.FromArgb(38, 43, 51) : Color.FromArgb(222, 228, 237), TextColor = Ui.Text };
            btnTheme.Click += delegate { ToggleTheme(); };
            btnTheme.Text = Theme.IsDark ? "白天" : "夜间";
            btnStart = new RButton("启动") { Size = new Size(84, 30), Location = new Point(68, 0) };
            btnStop = new RButton("停止") { Size = new Size(84, 30), Location = new Point(160, 0), Back = Ui.Surface2, BackHover = Color.FromArgb(38, 43, 51), TextColor = Ui.Text };
            mid.Controls.Add(btnTheme);
            mid.Controls.Add(btnStart);
            mid.Controls.Add(btnStop);

            // 窗口按钮贴右上角
            var win = new Panel
            {
                Size = new Size(110, 30),
                Location = new Point(ClientSize.Width - 110, 0),
                BackColor = Color.Transparent,
            };
            btnRestart = new CaptionButton("\uE72C", false) { Size = new Size(34, 30), Location = new Point(0, 0) };
            btnMin = new CaptionButton("\uE921", false) { Size = new Size(34, 30), Location = new Point(38, 0) };
            btnClose = new CaptionButton("\uE8BB", true) { Size = new Size(34, 30), Location = new Point(76, 0) };
            btnStart.Click += delegate { StartFramework(); };
            btnStop.Click += delegate { StopFramework(); };
            btnRestart.Click += delegate { RestartFramework(); };
            btnMin.Click += delegate { WindowState = FormWindowState.Minimized; };
            btnClose.Click += delegate { Close(); };
            tips = new ToolTip();
            tips.SetToolTip(btnRestart, "重启框架");
            tips.SetToolTip(btnMin, "最小化");
            tips.SetToolTip(btnClose, "关闭");
            win.Controls.Add(btnRestart);
            win.Controls.Add(btnMin);
            win.Controls.Add(btnClose);

            topBar.Controls.Add(brand);
            topBar.Controls.Add(mid);
            topBar.Controls.Add(win);
            topBar.Controls.Add(new Panel { Dock = DockStyle.Bottom, Height = 1, BackColor = Ui.Border });
            topBar.Resize += delegate
            {
                mid.Left = (topBar.ClientSize.Width - mid.Width) / 2;
                win.Left = topBar.ClientSize.Width - win.Width;
            };

            // 导航栏
            rail = new Panel { Dock = DockStyle.Left, Width = 160, BackColor = Ui.Rail };
            rail.Paint += PaintRail;
            rail.MouseMove += delegate(object s, MouseEventArgs e) { rail.Cursor = HitNav(e.Y) >= 0 ? Cursors.Hand : Cursors.Default; };
            rail.MouseClick += delegate(object s, MouseEventArgs e)
            {
                int i = HitNav(e.Y);
                if (i >= 0) ShowPage(i);
            };

            // 内容区
            pageHost = new Panel { Dock = DockStyle.Fill, BackColor = Ui.Bg, Padding = new Padding(20, 8, 20, 12) };

            pageOverview = BuildHomePage();
            pageBots = BuildTablePage(true);
            pagePlugins = BuildTablePage(false);
            pageSettings = BuildSettingsPage();
            foreach (var p in new[] { pageOverview, pageBots, pagePlugins, pageSettings })
            {
                p.Dock = DockStyle.Fill;
                p.Visible = false;
                pageHost.Controls.Add(p);
            }

            // 顶栏 / 底部状态栏 / 中段主体三层分开 Dock，DPI 缩放下也不会错位
            shellBody = new Panel { Dock = DockStyle.Fill, BackColor = Ui.Bg };
            shellBody.Controls.Add(pageHost);
            shellBody.Controls.Add(rail);
            Controls.Add(shellBody);
            Controls.Add(statusPanel);
            Controls.Add(topBar);

            RefreshConfig();
        }

        void PaintHeader(object s, PaintEventArgs e)
        {
            var g = e.Graphics;
            if (headerArt != null)
            {
                float scale = Math.Max((float)topBar.Width / headerArt.Width, (float)topBar.Height / headerArt.Height);
                int w = (int)(headerArt.Width * scale);
                int h = (int)(headerArt.Height * scale);
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.DrawImage(headerArt, new Rectangle((topBar.Width - w) / 2, (topBar.Height - h) / 2, w, h));
            }
            // 压一层主题色，保证横幅上的标题和按钮文字清晰
            using (var b = new SolidBrush(Color.FromArgb(Theme.IsDark ? 200 : 135, Ui.Bg)))
                g.FillRectangle(b, topBar.ClientRectangle);

            var logoRect = new Rectangle(18, 24, 48, 48);
            if (logo != null)
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.DrawImage(logo, logoRect);
            }
            else
            {
                Ui.FillRound(g, Ui.Accent, new Rectangle(18, 24, 48, 48), 8);
                Ui.DrawText(g, "V", Ui.Font(13f, FontStyle.Bold), Color.White, logoRect,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            }
        }

        int HitNav(int y)
        {
            const int startY = 18, itemH = 62;
            int i = (y - startY) / itemH;
            if (y < startY) return -1;
            return i >= 0 && i < navLabels.Length ? i : -1;
        }

        void PaintRail(object s, PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (var p = new Pen(Ui.Border))
                g.DrawLine(p, rail.Width - 1, 0, rail.Width - 1, rail.Height);

            // 顶部 logo 已移到横幅里，侧边栏直接从导航开始
            var glyphFont = new Font("Segoe MDL2 Assets", 15f);
            var labelFont = Ui.Font(10.25f, FontStyle.Regular);

            const int startY = 18, itemH = 62;
            for (int i = 0; i < navLabels.Length; i++)
            {
                var r = new Rectangle(8, startY + i * itemH, rail.Width - 16, 52);
                bool sel = i == pageIndex;
                if (sel) Ui.FillRound(g, Ui.Surface2, r, 8);

                var glyphRect = new Rectangle(r.X + 12, r.Y, 24, r.Height);
                TextRenderer.DrawText(g, navGlyphs[i], glyphFont, glyphRect,
                    sel ? Ui.Accent : Ui.Muted, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
                var labelRect = new Rectangle(r.X + 46, r.Y, r.Width - 52, r.Height);
                TextRenderer.DrawText(g, navLabels[i], labelFont, labelRect,
                    sel ? Ui.Text : Ui.Muted, TextFormatFlags.Left | TextFormatFlags.VerticalCenter);

                if (sel)
                {
                    using (var b = new SolidBrush(Ui.Accent))
                        g.FillRectangle(b, 0, r.Y + 12, 3, 28);
                }
            }

            // 导航下方配图：按原比例贴底摆放；窗口变矮时自动缩小，避免压到导航
            if (sideArt != null)
            {
                int top = 18 + navLabels.Length * 62 + 8;
                int bottom = rail.Height - 8;
                int maxH = bottom - top;
                int w = rail.Width - 14;
                int h = (int)(w * (double)sideArt.Height / sideArt.Width);
                if (h > maxH && maxH > 20)
                {
                    h = maxH;
                    w = (int)(h * (double)sideArt.Width / sideArt.Height);
                }
                var r = new Rectangle(rail.Width - w - 2, bottom - h, w, h);
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.DrawImage(sideArt, r);
            }
        }

        void ShowPage(int i)
        {
            pageIndex = i;
            var pages = new[] { pageOverview, pageBots, pagePlugins, pageSettings };
            for (int k = 0; k < pages.Length; k++) pages[k].Visible = k == i;
            rail.Invalidate();
        }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= 0x02000000;
                return cp;
            }
        }

        void SelectRow(ScrollList list, TableRow row)
        {
            foreach (Control c in list.Inner.Controls)
            {
                var r = c as TableRow;
                if (r != null)
                {
                    r.Selected = r == row;
                    r.Invalidate();
                }
            }
            lastRow = row;
        }

        void ApplyWindowIcon()
        {
            try
            {
                var ico = RemoteAssets.LocalPath("icon");
                if (ico != null && Path.GetExtension(ico).ToLowerInvariant() == ".ico")
                {
                    Icon = new Icon(ico);
                    return;
                }
                if (logo == null) return;
                var bmp = new Bitmap(64, 64);
                using (var g = Graphics.FromImage(bmp))
                {
                    g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                    g.DrawImage(logo, 0, 0, 64, 64);
                }
                Icon = Icon.FromHandle(bmp.GetHicon());
                bmp.Dispose();
            }
            catch { }
        }

        void BeginDrag(ScrollList list, TableRow row, MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left) return;
            dragList = list;
            dragStart = list.Inner.PointToClient(Control.MousePosition);
            dragRow = row;
            dragCtrl = (Control.ModifierKeys & Keys.Control) == Keys.Control;
            dragShift = (Control.ModifierKeys & Keys.Shift) == Keys.Shift;
            dragRect = Rectangle.Empty;
            dragBase.Clear();
            foreach (Control c in list.Inner.Controls)
            {
                var r = c as TableRow;
                if (r != null && r.Selected) dragBase.Add(r);
            }
            if (marqList != list || marq == null)
            {
                if (marq != null) { marq.Dispose(); marq = null; }
                marq = new Marquee { Visible = false };
                list.Controls.Add(marq);
                marqList = list;
            }
            marq.Visible = false;
        }

        void SelectRange(ScrollList list, TableRow from, TableRow to)
        {
            bool on = false;
            foreach (Control c in list.Inner.Controls)
            {
                var r = c as TableRow;
                if (r == null) continue;
                if (r == from || r == to) on = !on;
                r.Selected = on || r == from || r == to;
                r.Invalidate();
            }
            lastRow = to;
        }

        void DragMove(ScrollList list)
        {
            if (dragList != list) return;
            if ((Control.MouseButtons & MouseButtons.Left) != MouseButtons.Left) { EndDrag(list); return; }
            var p = list.Inner.PointToClient(Control.MousePosition);
            var rect = Rectangle.FromLTRB(Math.Min(dragStart.X, p.X), Math.Min(dragStart.Y, p.Y),
                Math.Max(dragStart.X, p.X), Math.Max(dragStart.Y, p.Y));
            if (rect.Width < 5 && rect.Height < 5) return;
            dragRect = rect;
            LiveSelect(list, rect);
            if (marq != null)
            {
                marq.Bounds = new Rectangle(rect.X, rect.Y - list.Offset, rect.Width, rect.Height);
                marq.Visible = true;
                marq.BringToFront();
            }
        }

        void LiveSelect(ScrollList list, Rectangle rect)
        {
            foreach (Control c in list.Inner.Controls)
            {
                var r = c as TableRow;
                if (r == null) continue;
                bool hit = rect.IntersectsWith(r.Bounds);
                bool sel = dragCtrl ? (hit ? !dragBase.Contains(r) : dragBase.Contains(r)) : hit;
                if (r.Selected != sel) { r.Selected = sel; r.Invalidate(); }
            }
        }

        // 拖动过程中实时框选，松手后沿用；单击按行选
        void EndDrag(ScrollList list)
        {
            if (dragList != list) return;
            dragList = null;
            if (marq != null) marq.Visible = false;

            if (dragRect.Width >= 4 || dragRect.Height >= 4)
            {
                dragRect = Rectangle.Empty;
                dragRow = null;
                return;
            }

            dragRect = Rectangle.Empty;
            var row = dragRow;
            dragRow = null;
            if (row == null)
            {
                if (!dragCtrl)
                    foreach (Control c in list.Inner.Controls)
                    {
                        var r = c as TableRow;
                        if (r != null && r.Selected) { r.Selected = false; r.Invalidate(); }
                    }
                return;
            }
            if (dragShift && lastRow != null && lastRow.Parent == list.Inner) SelectRange(list, lastRow, row);
            else if (dragCtrl)
            {
                row.Selected = !row.Selected;
                row.Invalidate();
                lastRow = row;
            }
            else SelectRow(list, row);
        }
        List<TableRow> SelectedRows(ScrollList list)
        {
            var rows = new List<TableRow>();
            foreach (Control c in list.Inner.Controls)
            {
                var r = c as TableRow;
                if (r != null && r.Selected) rows.Add(r);
            }
            return rows;
        }

        void WireRowDrag(ScrollList list, TableRow row)
        {
            row.MouseMove += delegate { DragMove(list); };
            row.MouseUp += delegate { EndDrag(list); };
        }

        void ApplyBotsEnable(bool enable, BotInfo anchor)
        {
            var rows = SelectedRows(botsTable);
            var list = new List<BotInfo>();
            foreach (var r in rows)
            {
                var b = r.Tag as BotInfo;
                if (b != null) list.Add(b);
            }
            if (list.Count == 0 && anchor != null) list.Add(anchor);
            try
            {
                var doc = ConfigDoc.Load(homeDir);
                foreach (var b in list) doc.UpdateBot(b.Id, b.Id, b.Type, enable);
                var bak = doc.Save();
                AfterConfigSaved(bak, list.Count + " 个账号" + (enable ? "启用" : "停用"));
            }
            catch (Exception ex) { Msg("保存失败：" + ex.Message); }
        }

        void ApplyBotsDelete()
        {
            var rows = SelectedRows(botsTable);
            var ids = new List<string>();
            foreach (var r in rows)
            {
                var b = r.Tag as BotInfo;
                if (b != null) ids.Add(b.Id);
            }
            if (ids.Count == 0) return;
            if (MessageBox.Show(this, "确定删除 " + ids.Count + " 个账号？\n" + string.Join("、", ids.ToArray()) +
                "\n（只改 config.json，不删目录）", "删除确认", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
            try
            {
                var doc = ConfigDoc.Load(homeDir);
                foreach (var id in ids) doc.RemoveBot(id);
                var bak = doc.Save();
                AfterConfigSaved(bak, ids.Count + " 个账号");
            }
            catch (Exception ex) { Msg("删除失败：" + ex.Message); }
        }

        // 插件启停写入 config.json
        void ApplyPluginsEnable(bool enable, PluginInfo anchor)
        {
            var rows = SelectedRows(pluginsTable);
            var list = new List<PluginInfo>();
            foreach (var r in rows)
            {
                var p = r.Tag as PluginInfo;
                if (p != null) list.Add(p);
            }
            if (anchor != null && list.Count == 0) list.Add(anchor);
            if (list.Count == 0) return;
            try
            {
                var doc = ConfigDoc.Load(homeDir);
                foreach (var p in list) doc.SetPlugin(p.Name, enable);
                var bak = doc.Save();
                AfterConfigSaved(bak, list.Count + " 个插件" + (enable ? "启用" : "停用"));
            }
            catch (Exception ex) { Msg("保存失败：" + ex.Message); }
        }

        // 删除所选插件：
        //   ts / dev / legacy 这类脚本插件 —— 文件（以及插件的同名附属目录）挪到
        //                                      data\removed-plugins 备份。只删 config 条目的话
        //                                      文件还在 plugin 目录里，刷新一次又回到列表，
        //                                      用起来就是「删不掉」。
        //   mc / xlz 这类 DLL 插件    —— 连 DLL 文件一起删（DLL 是用户拖进来的，不删等于没删）
        // DLL 在框架运行时被占用，删不掉，所以会先停框架；仍删不掉就挪到
        // data\removed-plugins\ 备份，绝不静默失败。
        void ApplyPluginsDelete(PluginInfo anchor = null)
        {
            var rows = SelectedRows(pluginsTable);
            if (rows.Count == 0 && anchor == null) { Msg("先在插件列表里选中要删除的插件"); return; }

            var scripts = new List<PluginInfo>();  // 脚本插件：文件挪备份
            var dlls = new List<PluginInfo>();     // 连文件一起删（mc/xlz 的 DLL、txt 词库）
            foreach (var r in rows)
            {
                var p = r.Tag as PluginInfo;
                if (p == null) continue;
                if (p.Kind == "mc" || p.Kind == "xlz" || p.Kind == "txt") dlls.Add(p);
                else scripts.Add(p);
            }
            // 右键点在没选中的行上：就删这一行（和其它右键操作一致）
            if (anchor != null)
            {
                bool inRows = false;
                foreach (var r in rows) if (ReferenceEquals(r.Tag, anchor)) inRows = true;
                if (!inRows)
                {
                    scripts.Clear();
                    dlls.Clear();
                    if (anchor.Kind == "mc" || anchor.Kind == "xlz" || anchor.Kind == "txt") dlls.Add(anchor);
                    else scripts.Add(anchor);
                }
            }
            if (scripts.Count == 0 && dlls.Count == 0) return;

            var lines = new List<string>();
            foreach (var s in scripts)
                lines.Add("· " + s.Name + (s.Kind == "dev" ? "（整个插件目录移到 data\\removed-plugins 备份）" : "（插件文件与同名目录移到 data\\removed-plugins 备份，可找回）"));
            foreach (var d in dlls)
                lines.Add("· " + d.Name + (d.Kind == "txt" ? "（词库 .txt 移到 data\\removed-plugins 备份，可找回）" : "（连同 DLL 文件一起删）"));
            bool hasDll = false;
            foreach (var d in dlls) if (d.Kind == "mc" || d.Kind == "xlz") hasDll = true;
            // 脚本插件删的是文件，框架跑着也能删，但已加载的模块要重启才会真的退出
            bool running = FrameworkRunning() && (hasDll || scripts.Count > 0);
            var ask = "确定删除以下 " + (scripts.Count + dlls.Count) + " 个插件？\n" + string.Join("\n", lines.ToArray());
            if (running) ask += "\n\n框架正在运行，删除后要重启一次框架，已经在跑的插件才会真正退出。";
            if (MessageBox.Show(this, ask, "删除确认", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;

            string bak;
            try
            {
                var doc = ConfigDoc.Load(homeDir);
                foreach (var s in scripts) doc.RemovePlugin(s.Name);
                foreach (var d in dlls) doc.RemovePlugin(d.Name);
                bak = doc.Save();
            }
            catch (Exception ex) { Msg("保存 config.json 失败：" + ex.Message); return; }

            string failed = "";
            bool stopped = false;
            var trashDir = Path.Combine(homeDir, Path.Combine("data", "removed-plugins"));
            var bad = new List<string>();
            if (dlls.Count > 0 && running)
            {
                try { runner.Stop(); stopped = true; } catch { }
                Thread.Sleep(800);
            }
            // 脚本插件：文件挪走，列表才不会刷新一下又冒出来
            foreach (var s in scripts)
            {
                try { MovePluginToTrash(s, trashDir); }
                catch (Exception ex2) { bad.Add("· " + s.Name + "：" + ex2.Message); }
            }
            foreach (var d in dlls)
            {
                // 词库是用户数据，不做永久删除：统一挪到 data\removed-plugins 里
                if (d.Kind != "txt")
                {
                    try
                    {
                        if (File.Exists(d.File)) File.Delete(d.File);
                        continue;
                    }
                    catch { }
                }
                // 还被占用 / 需要备份：挪走，至少插件不会再被加载
                try
                {
                    if (!Directory.Exists(trashDir)) Directory.CreateDirectory(trashDir);
                    var dst = Path.Combine(trashDir, Path.GetFileNameWithoutExtension(d.File) + "-" +
                        DateTime.Now.ToString("yyyyMMdd-HHmmss") + Path.GetExtension(d.File));
                    File.Move(d.File, dst);
                }
                catch (Exception ex2)
                {
                    bad.Add("· " + d.Name + "：" + ex2.Message);
                }
            }
            if (bad.Count > 0)
                failed = "config 里已经移除，但这些文件删不掉（可能仍被占用）：\n" + string.Join("\n", bad.ToArray()) +
                    "\n\n把框架完全停掉（或重启一次电脑）后再删一次即可。";

            AfterConfigSaved(bak, scripts.Count + dlls.Count + " 个插件");
            if (stopped) WriteLog("[ui] 为了删掉占用的 DLL，框架已停止；点「启动」重新运行", Ui.Amber);
            if (failed.Length > 0) Msg(failed);
        }

        // 脚本插件连同它的同名附属目录（keyword.ts 配 keyword\ 这种）一起挪到备份目录。
        // 只删 .ts 不删附属目录会留残骸；只删 config 条目的话文件还在，刷新一次就复活。
        // 同名的 .ts / .js 两份也要一起挪，否则剩下的那份照样被加载。
        void MovePluginToTrash(PluginInfo p, string trashDir)
        {
            var stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
            if (!Directory.Exists(trashDir)) Directory.CreateDirectory(trashDir);

            if (p.Kind == "dev")
            {
                var pluginDir = Path.GetDirectoryName(p.File);
                if (string.IsNullOrEmpty(pluginDir) || !Directory.Exists(pluginDir)) return;
                Directory.Move(pluginDir, Path.Combine(trashDir, Path.GetFileName(pluginDir) + "-" + stamp));
                return;
            }

            var file = p.File;
            if (string.IsNullOrEmpty(file)) return;
            var dirPath = Path.GetDirectoryName(file);
            var baseName = Path.GetFileNameWithoutExtension(file);

            if (File.Exists(file))
                File.Move(file, Path.Combine(trashDir, baseName + "-" + stamp + Path.GetExtension(file)));

            var ext = Path.GetExtension(file).ToLowerInvariant();
            var twin = Path.Combine(dirPath, baseName + (ext == ".ts" ? ".js" : ".ts"));
            if (File.Exists(twin))
                File.Move(twin, Path.Combine(trashDir, baseName + "-" + stamp + Path.GetExtension(twin)));

            var side = Path.Combine(dirPath, baseName);
            if (Directory.Exists(side))
                Directory.Move(side, Path.Combine(trashDir, baseName + "-dir-" + stamp));
        }

        void LoadTheme()
        {
            Theme.LoadFromDisk();
        }

        void SaveTheme()
        {
            Theme.SaveToDisk();
        }

        void ToggleTheme()
        {
            ApplyTheme(!Theme.IsDark);
        }

        void ApplyTheme(bool dark)
        {
            var oldColors = new[] { Ui.Bg, Ui.Rail, Ui.Surface, Ui.Surface2, Ui.Border, Ui.Text, Ui.Muted, Ui.Dim, Ui.Accent, Ui.Green, Ui.Amber, Ui.Red, Ui.Teal };
            Theme.Apply(dark ? Theme.Mode.Dark : Theme.Mode.Light);
            var newColors = new[] { Ui.Bg, Ui.Rail, Ui.Surface, Ui.Surface2, Ui.Border, Ui.Text, Ui.Muted, Ui.Dim, Ui.Accent, Ui.Green, Ui.Amber, Ui.Red, Ui.Teal };

            BackColor = Ui.Bg;
            ForeColor = Ui.Text;
            Remap(this, oldColors, newColors);
            RemapMenu(botsMenu, oldColors, newColors);
            RemapMenu(pluginsMenu, oldColors, newColors);
            RemapMenu(logMenu, oldColors, newColors);
            btnTheme.Text = dark ? "白天" : "夜间";
            btnTheme.Back = Ui.Surface2;
            btnTheme.BackHover = dark ? Color.FromArgb(38, 43, 51) : Color.FromArgb(222, 228, 237);
            btnTheme.TextColor = Ui.Text;
            btnTheme.Invalidate();
            try { SetWindowTheme(logBox.Handle, dark ? "DarkMode_Explorer" : null, null); } catch { }
            StyleLogGrid();
            try
            {
                int v = dark ? 1 : 0;
                DwmSetWindowAttribute(Handle, 20, ref v, 4);
            }
            catch { }
            SaveTheme();
            lastSignature = "";
            RefreshConfig();
            if (topBar != null) topBar.Invalidate();
            Invalidate(true);
        }

        void LayoutLogColumns()
        {
            if (logGrid == null || logGrid.IsDisposed || logGrid.Columns.Count < 5 || layingOutLogColumns) return;
            int avail = logGrid.DisplayRectangle.Width;
            if (avail <= 0) avail = logGrid.ClientSize.Width;
            if (avail <= 0) return;
            int left = 0;
            for (int i = 0; i < 4; i++) left += logGrid.Columns[i].Width;
            int target = Math.Max(260, avail - left);
            if (logGrid.Columns[4].Width == target) return;
            layingOutLogColumns = true;
            try { logGrid.Columns[4].Width = target; }
            finally { layingOutLogColumns = false; }
        }

        void StyleLogGrid()
        {
            if (logGrid == null) return;
            LayoutLogColumns();
            logGrid.BackgroundColor = Ui.Surface;
            logGrid.GridColor = Ui.Border;
            logGrid.DefaultCellStyle.BackColor = Ui.Surface;
            logGrid.DefaultCellStyle.ForeColor = Ui.Text;
            logGrid.DefaultCellStyle.SelectionBackColor = Ui.Surface2;
            logGrid.DefaultCellStyle.SelectionForeColor = Ui.Text;
            logGrid.RowsDefaultCellStyle.BackColor = Ui.Surface;
            logGrid.RowsDefaultCellStyle.ForeColor = Ui.Text;
            logGrid.RowsDefaultCellStyle.SelectionBackColor = Ui.Surface2;
            logGrid.RowsDefaultCellStyle.SelectionForeColor = Ui.Text;
            logGrid.RowTemplate.DefaultCellStyle.BackColor = Ui.Surface;
            logGrid.RowTemplate.DefaultCellStyle.ForeColor = Ui.Text;
            logGrid.ColumnHeadersDefaultCellStyle.BackColor = Ui.Rail;
            logGrid.ColumnHeadersDefaultCellStyle.ForeColor = Ui.Muted;
            logGrid.ColumnHeadersDefaultCellStyle.SelectionBackColor = Ui.Rail;
            logGrid.ColumnHeadersDefaultCellStyle.SelectionForeColor = Ui.Muted;
            foreach (DataGridViewRow row in logGrid.Rows)
            {
                row.DefaultCellStyle.BackColor = Ui.Surface;
                row.DefaultCellStyle.ForeColor = Ui.Text;
                row.DefaultCellStyle.SelectionBackColor = Ui.Surface2;
                row.DefaultCellStyle.SelectionForeColor = Ui.Text;
            }
            logGrid.Invalidate();
        }

        static Color MapColor(Color c, Color[] from, Color[] to)
        {
            for (int i = 0; i < from.Length; i++)
                if (from[i].ToArgb() == c.ToArgb()) return to[i];
            return c;
        }

        void Remap(Control c, Color[] from, Color[] to)
        {
            if (c.BackColor != Color.Transparent) c.BackColor = MapColor(c.BackColor, from, to);
            c.ForeColor = MapColor(c.ForeColor, from, to);
            var rb = c as RButton;
            if (rb != null)
            {
                rb.Back = MapColor(rb.Back, from, to);
                rb.BackHover = MapColor(rb.BackHover, from, to);
                rb.TextColor = MapColor(rb.TextColor, from, to);
            }
            var rtb = c as RichTextBox;
            if (rtb != null) { rtb.BackColor = Ui.Surface2; rtb.ForeColor = Ui.Text; }
            foreach (Control ch in c.Controls) Remap(ch, from, to);
        }

        void RemapMenu(ContextMenuStrip m, Color[] from, Color[] to)
        {
            if (m == null) return;
            m.BackColor = MapColor(m.BackColor, from, to);
            m.ForeColor = MapColor(m.ForeColor, from, to);
            foreach (ToolStripItem it in m.Items) it.ForeColor = MapColor(it.ForeColor, from, to);
        }

        Panel BuildHomePage()
        {
            var page = new Panel { BackColor = Ui.Bg, Padding = new Padding(0, 4, 0, 0) };

            logGrid = new DataGridView
            {
                Dock = DockStyle.Fill,
                BackgroundColor = Ui.Surface,
                BorderStyle = BorderStyle.None,
                GridColor = Ui.Border,
                CellBorderStyle = DataGridViewCellBorderStyle.SingleHorizontal,
                ColumnHeadersBorderStyle = DataGridViewHeaderBorderStyle.Single,
                EnableHeadersVisualStyles = false,
                ColumnHeadersHeight = 34,
                ColumnHeadersHeightSizeMode = DataGridViewColumnHeadersHeightSizeMode.DisableResizing,
                RowHeadersVisible = false,
                AllowUserToAddRows = false,
                AllowUserToDeleteRows = false,
                AllowUserToResizeRows = false,
                AllowUserToOrderColumns = false,
                ReadOnly = true,
                MultiSelect = false,
                SelectionMode = DataGridViewSelectionMode.FullRowSelect,
                AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.None,
                ScrollBars = ScrollBars.Vertical,
                Font = Ui.Font(9f, FontStyle.Regular),
                DefaultCellStyle = new DataGridViewCellStyle
                {
                    BackColor = Ui.Surface,
                    ForeColor = Ui.Text,
                    SelectionBackColor = Ui.Surface2,
                    SelectionForeColor = Ui.Text,
                    Padding = new Padding(8, 0, 8, 0),
                    Font = Ui.Font(9f, FontStyle.Regular),
                },
                ColumnHeadersDefaultCellStyle = new DataGridViewCellStyle
                {
                    BackColor = Ui.Rail,
                    ForeColor = Ui.Muted,
                    SelectionBackColor = Ui.Rail,
                    SelectionForeColor = Ui.Muted,
                    Alignment = DataGridViewContentAlignment.MiddleLeft,
                    Padding = new Padding(8, 0, 8, 0),
                    Font = Ui.Font(9f, FontStyle.Bold),
                },
                RowTemplate = new DataGridViewRow { Height = 30 },
            };

            logGrid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "ID", AutoSizeMode = DataGridViewAutoSizeColumnMode.AllCells, MinimumWidth = 34, SortMode = DataGridViewColumnSortMode.NotSortable });
            logGrid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "时间", AutoSizeMode = DataGridViewAutoSizeColumnMode.AllCells, MinimumWidth = 58, SortMode = DataGridViewColumnSortMode.NotSortable });
            logGrid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "响应", AutoSizeMode = DataGridViewAutoSizeColumnMode.AllCells, MinimumWidth = 68, SortMode = DataGridViewColumnSortMode.NotSortable });
            logGrid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "类型", AutoSizeMode = DataGridViewAutoSizeColumnMode.AllCells, MinimumWidth = 32, SortMode = DataGridViewColumnSortMode.NotSortable });
            logGrid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "消息", Width = 300, MinimumWidth = 260, SortMode = DataGridViewColumnSortMode.NotSortable });
            logGrid.Resize += delegate { LayoutLogColumns(); };
            logGrid.ColumnWidthChanged += delegate(object s, DataGridViewColumnEventArgs e)
            {
                if (e.Column != null && e.Column.Index < 4) LayoutLogColumns();
            };
            logGrid.RowsAdded += delegate { LayoutLogColumns(); };

            logGrid.CellPainting += delegate(object s, DataGridViewCellPaintingEventArgs e)
            {
                if (e.RowIndex < 0 || e.ColumnIndex != 4) return;
                var bmp = logGrid.Rows[e.RowIndex].Tag as Image;
                if (bmp == null) return;
                var g = e.Graphics;
                var clip = g.Clip;
                // 图片只占单元格内容区，底部留 1px 给日志横线；整格填白会把这条线盖掉。
                var inner = new Rectangle(e.CellBounds.X, e.CellBounds.Y,
                    e.CellBounds.Width, Math.Max(1, e.CellBounds.Height - 1));
                g.SetClip(inner);
                g.FillRectangle(Brushes.White, inner);
                g.DrawImageUnscaled(bmp, e.CellBounds.X + 1, e.CellBounds.Y + 1);
                g.Clip = clip;
                using (var pen = new Pen(logGrid.GridColor))
                    g.DrawLine(pen, e.CellBounds.Left, e.CellBounds.Bottom - 1,
                        e.CellBounds.Right - 1, e.CellBounds.Bottom - 1);
                e.Handled = true;
            };
            logGrid.CellDoubleClick += delegate(object s, DataGridViewCellEventArgs e)
            {
                if (e.RowIndex < 0 || e.ColumnIndex < 0) return;
                var row = logGrid.Rows[e.RowIndex];
                if (row == null) return;
                // 字符画行没有可读文本，给图片；其它行双击就是「查看完整内容」，
                // 表格列宽有限，长日志在格子里本来就看不清
                if (row.Tag is Image) { ShowBlockArtDialog(row.Cells[4]); return; }
                logGrid.CurrentCell = row.Cells[e.ColumnIndex];
                ShowLogContent(false);
            };

            // 二维码 / ASCII logo 是等宽字符画，普通表格的雅黑字体 + 30px 行高会把图形拉散。
            // 命中方块字符的行改用等宽字体，并把行高压到字形高度，行间不画分隔线。
            try
            {
                logBlockFont = new Font("Consolas", 8f, FontStyle.Regular, GraphicsUnit.Point);
                logBlockRowHeight = Math.Max(11, logBlockFont.Height);
            }
            catch
            {
                logBlockFont = new Font("Courier New", 8f, FontStyle.Regular, GraphicsUnit.Point);
                logBlockRowHeight = Math.Max(11, logBlockFont.Height);
            }
            foreach (DataGridViewColumn col in logGrid.Columns)
                if (col.Index < 4)
                {
                    col.DefaultCellStyle.Padding = new Padding(4, 0, 4, 0);
                    col.DefaultCellStyle.Font = Ui.Font(8.5f, FontStyle.Regular);
                    col.HeaderCell.Style.Padding = new Padding(4, 0, 4, 0);
                    col.HeaderCell.Style.Font = Ui.Font(8.5f, FontStyle.Bold);
                }

            logMenu = BuildLogMenu();
            logGrid.ContextMenuStrip = null;
            logGrid.CellMouseDown += delegate(object s, DataGridViewCellMouseEventArgs e)
            {
                if (e.Button == MouseButtons.Right && e.RowIndex >= 0 && e.ColumnIndex >= 0)
                {
                    logGrid.CurrentCell = logGrid.Rows[e.RowIndex].Cells[e.ColumnIndex];
                    logGrid.ClearSelection();
                    logGrid.Rows[e.RowIndex].Selected = true;
                }
            };
            logGrid.MouseDown += delegate(object s, MouseEventArgs e)
            {
                if (e.Button != MouseButtons.Right) return;
                var hit = logGrid.HitTest(e.X, e.Y);
                if (hit.RowIndex >= 0 && hit.ColumnIndex >= 0)
                {
                    logGrid.CurrentCell = logGrid.Rows[hit.RowIndex].Cells[hit.ColumnIndex];
                    logGrid.ClearSelection();
                    logGrid.Rows[hit.RowIndex].Selected = true;
                }
                Size menuSize = logMenu.GetPreferredSize(Size.Empty);
                Point screenPoint = logGrid.PointToScreen(e.Location);
                Rectangle work = Screen.FromControl(logGrid).WorkingArea;
                int mx = Math.Max(work.Left + 4, Math.Min(screenPoint.X, work.Right - menuSize.Width - 4));
                int my = Math.Max(work.Top + 4, Math.Min(screenPoint.Y, work.Bottom - menuSize.Height - 4));
                logMenu.Show(new Point(mx, my));
            };
            logGrid.KeyDown += delegate(object s, KeyEventArgs e)
            {
                if (e.Control && e.KeyCode == Keys.F)
                {
                    ShowLogFilterDialog();
                    e.SuppressKeyPress = true;
                }
            };

            page.Controls.Add(logGrid);
            return page;
        }

        string AutoScrollText()
        {
            return "日志自动滚动：" + (logAutoScroll ? "已开启" : "已关闭");
        }

        ContextMenuStrip BuildLogMenu()
        {
            var menu = NewMenu();
            var copyRow = new ToolStripMenuItem("复制本行内容");
            var copyMsg = new ToolStripMenuItem("复制本条消息");
            var moveDraft = new ToolStripMenuItem("内容移到草稿");
            var viewFull = new ToolStripMenuItem("查看完整内容");
            var clear = new ToolStripMenuItem("清空日志内容");
            var autoScroll = new ToolStripMenuItem(AutoScrollText());
            autoScroll.CheckOnClick = true;
            autoScroll.Checked = logAutoScroll;
            autoScroll.ToolTipText = "勾选后，新日志会自动滚动到底部";
            autoScroll.CheckedChanged += delegate
            {
                logAutoScroll = autoScroll.Checked;
                autoScroll.Text = AutoScrollText();
                if (logAutoScroll) ScrollLogToEnd();
            };
            var filter = new ToolStripMenuItem("筛选日志...");
            filter.ShortcutKeyDisplayString = "Ctrl+F";

            copyRow.Click += delegate { CopyLogRow(false); };
            copyMsg.Click += delegate { CopyLogRow(true); };
            moveDraft.Click += delegate { MoveLogToDraft(); };
            viewFull.Click += delegate { ShowLogContent(false); };
            clear.Click += delegate
            {
                if (logGrid == null || logGrid.Rows.Count == 0) return;
                if (MessageBox.Show(this, "清空当前显示的日志内容？\n（不会删除 logs 目录里的日志文件）", "清空日志",
                    MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
                ClearLogRows();
                logSeq = 0;
                WriteLog("[ui] 已清空日志内容（仅清空当前视图）", Ui.Amber);
            };
            filter.Click += delegate { ShowLogFilterDialog(); };

            menu.Items.Add(copyRow);
            menu.Items.Add(copyMsg);
            menu.Items.Add(moveDraft);
            menu.Items.Add(viewFull);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(clear);
            menu.Items.Add(autoScroll);
            menu.Items.Add(filter);

            menu.Opening += delegate
            {
                bool has = logGrid != null && logGrid.CurrentRow != null;
                copyRow.Enabled = has;
                copyMsg.Enabled = has;
                moveDraft.Enabled = has;
                viewFull.Enabled = has;
                clear.Enabled = logGrid != null && logGrid.Rows.Count > 0;
                autoScroll.Checked = logAutoScroll;
                autoScroll.Text = AutoScrollText();
            };
            return menu;
        }

        string SelectedLogMessage()
        {
            if (logGrid == null || logGrid.CurrentRow == null) return "";
            var cell = logGrid.CurrentRow.Cells[4];
            if (cell == null) return "";
            var raw = cell.Tag as string;
            if (!string.IsNullOrEmpty(raw)) return raw;
            return Convert.ToString(cell.Value);
        }

        void CopyLogRow(bool messageOnly)
        {
            if (logGrid == null || logGrid.CurrentRow == null) return;
            if (messageOnly)
            {
                var text = SelectedLogMessage();
                if (text.Length > 0) Clipboard.SetText(text);
                return;
            }
            var parts = new List<string>();
            foreach (DataGridViewCell c in logGrid.CurrentRow.Cells)
            {
                var raw = c.Tag as string;
                parts.Add(!string.IsNullOrEmpty(raw) ? raw : Convert.ToString(c.Value));
            }
            Clipboard.SetText(string.Join("\t", parts.ToArray()));
        }

        void ShowBlockArtDialog(DataGridViewCell cell)
        {
            if (cell == null || cell.OwningRow == null) return;
            var img = cell.OwningRow.Tag as Image;
            if (img == null) return;
            using (var f = new Form())
            {
                f.Text = "二维码 / 字符画";
                f.Size = new Size(720, 680);
                f.StartPosition = FormStartPosition.CenterParent;
                f.MinimizeBox = false;
                f.ShowIcon = false;
                f.BackColor = Color.White;
                f.Font = Ui.Font(9f, FontStyle.Regular);
                var pic = new PictureBox
                {
                    Dock = DockStyle.Fill,
                    BackColor = Color.White,
                    SizeMode = PictureBoxSizeMode.Zoom,
                    Image = img,
                };
                f.Controls.Add(pic);
                f.ShowDialog(this);
            }
        }

        void ShowLogContent(bool editable)
        {
            if (logGrid == null || logGrid.CurrentRow == null) return;
            var row = logGrid.CurrentRow;
            string text = SelectedLogMessage();
            if (text.Length == 0)
            {
                // 二维码 / 字符画行没有可读文本，直接给图片
                if (row.Cells.Count > 4) ShowBlockArtDialog(row.Cells[4]);
                return;
            }
            // 把序号、时间、来源、类型一起带上：只看一段正文，判断不出这条日志从哪来
            var head = "序号 " + Convert.ToString(row.Cells[0].Value) +
                "    " + Convert.ToString(row.Cells[1].Value) +
                "    " + Convert.ToString(row.Cells[2].Value) +
                "    " + Convert.ToString(row.Cells[3].Value);
            ShowTextDialog(editable ? "内容移到草稿" : "查看完整内容", head, text, editable, row.Tag as string);
        }

        void MoveLogToDraft()
        {
            ShowLogContent(true);
        }

        // 消息段的类型标签，跟 WebUI 的 chip 对齐，两边对着看不会错位
        static string SegLabel(string type)
        {
            switch (type)
            {
                case "image": return "[图片]";
                case "file": return "[文件]";
                case "video": return "[视频]";
                case "record": return "[语音]";
                case "face":
                case "mface": return "[表情]";
                case "at": return "[@]";
                case "reply": return "[回复]";
                case "forward": return "[转发]";
                case "json":
                case "xml": return "[卡片]";
                case "markdown": return "[Markdown]";
                case "button": return "[按钮]";
                case "notice": return "[通知]";
                case "interaction": return "[交互]";
                default: return "[" + type + "]";
            }
        }

        // 原始事件在一行里，格式化后才看得懂结构；解析失败就原样给出，不做二次加工
        static string PrettyJson(string raw)
        {
            try { return JsonWrite.Serialize(MiniJson.Parse(raw)); }
            catch { return raw; }
        }

        void ShowTextDialog(string title, string subtitle, string text, bool editable)
        {
            ShowTextDialog(title, subtitle, text, editable, null);
        }

        void ShowTextDialog(string title, string subtitle, string text, bool editable, string rawJson)
        {
            // 原始事件里带着 segments，图片/文件/at 这些字段只有分段里有；
            // 解析不出来就当普通文本，chip 不出现，不额外制造一个空窗口
            Dictionary<string, object> evt = null;
            List<object> segs = null;
            string uid = "";
            string nick = "";
            if (!string.IsNullOrEmpty(rawJson))
            {
                try
                {
                    evt = MiniJson.AsMap(MiniJson.Parse(rawJson));
                    var d = MiniJson.AsMap(evt.ContainsKey("data") ? evt["data"] : null);
                    segs = MiniJson.AsList(d.ContainsKey("segments") ? d["segments"] : null);
                    uid = MiniJson.Str(d, "userId", "");
                    nick = MiniJson.Str(d, "nickname", "");
                }
                catch { evt = null; segs = null; }
            }
            using (var f = new Form())
            {
                f.Text = title;
                f.Size = new Size(900, 660);
                f.MinimumSize = new Size(520, 360);
                f.StartPosition = FormStartPosition.CenterParent;
                // 长日志（JSON、HTTP 响应、多行堆栈）在固定窗口里只能来回滚，
                // 允许拉大和最大化，换行也可以关掉，按原始排版横向看
                f.FormBorderStyle = FormBorderStyle.Sizable;
                f.MaximizeBox = true;
                f.MinimizeBox = false;
                f.BackColor = Ui.Surface;
                f.ForeColor = Ui.Text;
                f.Font = Ui.Font(9.5f, FontStyle.Regular);
                // 不设 Icon 的话标题栏挂的是系统通用图标，看着像别人的程序；用 exe 自己的 app.ico
                try { f.Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
                catch { f.ShowIcon = false; }

                var box = new TextBox
                {
                    Multiline = true,
                    Dock = DockStyle.Fill,
                    ReadOnly = !editable,
                    ScrollBars = ScrollBars.Vertical,
                    WordWrap = true,
                    ShortcutsEnabled = true,
                    BackColor = Ui.Surface2,
                    ForeColor = Ui.Text,
                    BorderStyle = BorderStyle.FixedSingle,
                    Font = Ui.Font(9.5f, FontStyle.Regular),
                    Text = text,
                };
                var bar = new FlowLayoutPanel
                {
                    Dock = DockStyle.Bottom,
                    Height = 48,
                    FlowDirection = FlowDirection.RightToLeft,
                    Padding = new Padding(0, 8, 12, 0),
                    BackColor = Ui.Surface,
                };
                var close = new Button { Text = "关闭", Width = 88, Height = 30, FlatStyle = FlatStyle.Flat, BackColor = Ui.Surface2, ForeColor = Ui.Text };
                close.FlatAppearance.BorderColor = Ui.Border;
                close.Click += delegate { f.Close(); };
                bar.Controls.Add(close);
                if (editable)
                {
                    var save = new Button { Text = "保存草稿", Width = 96, Height = 30, FlatStyle = FlatStyle.Flat, BackColor = Ui.Accent, ForeColor = Color.White };
                    save.FlatAppearance.BorderColor = Ui.Accent;
                    save.Click += delegate
                    {
                        try
                        {
                            var dir = Path.Combine(homeDir, "data", "logs");
                            Directory.CreateDirectory(dir);
                            var path = Path.Combine(dir, "draft-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".txt");
                            File.WriteAllText(path, box.Text, Encoding.UTF8);
                            WriteLog("[ui] 草稿已保存：" + path, Ui.Green);
                            f.Close();
                        }
                        catch (Exception ex) { MessageBox.Show(f, "保存草稿失败：" + ex.Message, title, MessageBoxButtons.OK, MessageBoxIcon.Warning); }
                    };
                    bar.Controls.Add(save);
                }
                else
                {
                    var copy = new Button { Text = "复制", Width = 88, Height = 30, FlatStyle = FlatStyle.Flat, BackColor = Ui.Surface2, ForeColor = Ui.Text };
                    copy.FlatAppearance.BorderColor = Ui.Border;
                    copy.Click += delegate { Clipboard.SetText(box.Text); };
                    bar.Controls.Add(copy);
                    // 原始日志已经挪到上面的段标签里了，这个位置留给「草稿」：内容搬到可编辑窗口去改
                    var draft = new Button { Text = "草稿", Width = 88, Height = 30, FlatStyle = FlatStyle.Flat, BackColor = Ui.Surface2, ForeColor = Ui.Text };
                    draft.FlatAppearance.BorderColor = Ui.Border;
                    draft.Click += delegate
                    {
                        // 先把当前窗口关掉再开编辑窗口：ShowDialog 嵌套关闭时父窗口仍在模态栈里，
                        // 直接顺序调用会卡住新窗口的消息循环，交给主窗口的消息队列更稳
                        string keep = box.Text;
                        f.Close();
                        BeginInvoke((Action)delegate { ShowTextDialog("内容移到草稿", subtitle, keep, true, null); });
                    };
                    bar.Controls.Add(draft);
                }
                var wrap = new CheckBox
                {
                    Text = "自动换行",
                    Checked = true,
                    AutoSize = true,
                    ForeColor = Ui.Text,
                    Margin = new Padding(0, 9, 16, 0),
                };
                wrap.CheckedChanged += delegate
                {
                    box.WordWrap = wrap.Checked;
                    box.ScrollBars = wrap.Checked ? ScrollBars.Vertical : ScrollBars.Both;
                };
                bar.Controls.Add(wrap);

                f.Controls.Add(box);
                f.Controls.Add(bar);
                if (evt != null)
                {
                    // 仿 WebUI 的事件详情：非文本段各给一个可点标签，点了就把正文换成那一段的 JSON。
                    // 摘要永远是截断过的，看图片/文件/at 的真实字段只能从这里进去
                    var chips = new FlowLayoutPanel
                    {
                        Dock = DockStyle.Top,
                        Height = 42,
                        Padding = new Padding(10, 8, 10, 0),
                        BackColor = Ui.Surface,
                        WrapContents = false,
                        AutoScroll = true,
                    };
                    var group = new List<Button>();
                    Action<Button> mark = delegate(Button on)
                    {
                        foreach (var b in group)
                        {
                            bool active = b == on;
                            b.BackColor = active ? Ui.Accent : Ui.Surface2;
                            b.ForeColor = active ? Color.White : Ui.Text;
                        }
                    };
                    Func<string, Button> mk = delegate(string label)
                    {
                        var b = new Button
                        {
                            Text = label,
                            AutoSize = true,
                            MinimumSize = new Size(0, 26),
                            FlatStyle = FlatStyle.Flat,
                            BackColor = Ui.Surface2,
                            ForeColor = Ui.Text,
                            Margin = new Padding(0, 0, 6, 0),
                            Padding = new Padding(8, 0, 8, 0),
                        };
                        b.FlatAppearance.BorderColor = Ui.Border;
                        group.Add(b);
                        return b;
                    };
                    // 摘要里只有昵称，对不上用户 id；排查转发、艾特、拉黑这类问题最先要的就是它
                    string summary = text;
                    if (uid.Length > 0)
                        summary = summary + "\r\n\r\n发送者：" + (nick.Length > 0 ? nick + " " : "") + "（用户 ID " + uid + "）";
                    var first = mk("摘要");
                    first.Click += delegate { mark(first); box.Text = summary; };
                    chips.Controls.Add(first);
                    mark(first);
                    if (segs != null)
                    {
                        for (int i = 0; i < segs.Count; i++)
                        {
                            var seg = MiniJson.AsMap(segs[i]);
                            string t = MiniJson.Str(seg, "type", "text");
                            if (t == "text") continue;
                            var chip = mk(SegLabel(t) + " " + (i + 1).ToString());
                            int idx = i;
                            chip.Click += delegate { mark(chip); box.Text = PrettyJson(JsonWrite.Serialize(segs[idx])); };
                            chips.Controls.Add(chip);
                        }
                    }
                    var raws = mk("原始日志");
                    raws.Click += delegate { mark(raws); box.Text = PrettyJson(rawJson); };
                    chips.Controls.Add(raws);
                    f.Controls.Add(chips);
                }
                if (!string.IsNullOrEmpty(subtitle))
                {
                    var head = new Label
                    {
                        Text = subtitle,
                        Dock = DockStyle.Top,
                        Height = 32,
                        Padding = new Padding(12, 9, 12, 0),
                        ForeColor = Ui.Muted,
                        AutoEllipsis = true,
                        BackColor = Ui.Surface,
                    };
                    f.Controls.Add(head);
                }
                f.ShowDialog(this);
            }
        }

        void ShowLogFilterDialog()
        {
            using (var f = new Form())
            {
                f.Text = "筛选日志";
                f.Size = new Size(460, 170);
                f.StartPosition = FormStartPosition.CenterParent;
                f.FormBorderStyle = FormBorderStyle.FixedDialog;
                f.MaximizeBox = false;
                f.MinimizeBox = false;
                f.BackColor = Ui.Surface;
                f.ForeColor = Ui.Text;
                f.Font = Ui.Font(9.5f, FontStyle.Regular);

                var label = new Label { Text = "输入要筛选的关键词（留空显示全部）：", AutoSize = true, Location = new Point(18, 18), ForeColor = Ui.Muted };
                var box = new TextBox { Text = logFilter, Location = new Point(18, 46), Width = 414, BackColor = Ui.Surface2, ForeColor = Ui.Text, BorderStyle = BorderStyle.FixedSingle };
                var ok = new Button { Text = "筛选", Location = new Point(246, 90), Width = 88, Height = 30, FlatStyle = FlatStyle.Flat, BackColor = Ui.Accent, ForeColor = Color.White };
                ok.FlatAppearance.BorderColor = Ui.Accent;
                var clear = new Button { Text = "清除", Location = new Point(144, 90), Width = 88, Height = 30, FlatStyle = FlatStyle.Flat, BackColor = Ui.Surface2, ForeColor = Ui.Text };
                clear.FlatAppearance.BorderColor = Ui.Border;
                var cancel = new Button { Text = "取消", Location = new Point(344, 90), Width = 88, Height = 30, FlatStyle = FlatStyle.Flat, BackColor = Ui.Surface2, ForeColor = Ui.Text };
                cancel.FlatAppearance.BorderColor = Ui.Border;

                ok.Click += delegate { logFilter = box.Text.Trim(); ApplyLogFilter(); f.Close(); };
                clear.Click += delegate { logFilter = ""; box.Text = ""; ApplyLogFilter(); f.Close(); };
                cancel.Click += delegate { f.Close(); };

                f.Controls.Add(label);
                f.Controls.Add(box);
                f.Controls.Add(ok);
                f.Controls.Add(clear);
                f.Controls.Add(cancel);
                f.ShowDialog(this);
            }
        }

        void ApplyLogFilter()
        {
            if (logGrid == null) return;
            string q = (logFilter ?? "").ToLowerInvariant();
            foreach (DataGridViewRow row in logGrid.Rows)
            {
                bool match = q.Length == 0;
                if (!match)
                {
                    var sb = new StringBuilder();
                    foreach (DataGridViewCell c in row.Cells) sb.Append(Convert.ToString(c.Value)).Append(' ');
                    match = sb.ToString().ToLowerInvariant().Contains(q);
                }
                try { row.Visible = match; } catch { }
            }
        }

        void LoadRecentHistory()
        {
            if (logGrid == null) return;
            try
            {
                string dir = Path.Combine(homeDir, "data", "logs");
                if (!Directory.Exists(dir)) return;
                var files = Directory.GetFiles(dir, "desktop-*.log");
                Array.Sort(files);
                var tail = new List<string>();
                for (int fi = files.Length - 1; fi >= 0 && tail.Count < 120; fi--)
                {
                    var all = new List<string>();
                    using (var fs = new FileStream(files[fi], FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                    using (var sr = new StreamReader(fs, Encoding.UTF8))
                    {
                        string ln;
                        while ((ln = sr.ReadLine()) != null) all.Add(ln);
                    }
                    int take = Math.Min(all.Count, 120 - tail.Count);
                    if (take > 0) tail.InsertRange(0, all.GetRange(all.Count - take, take));
                }

                logGrid.SuspendLayout();
                ClearLogRows();
                logSeq = 0;
                foreach (string raw in tail)
                {
                    if (string.IsNullOrWhiteSpace(raw)) continue;
                    DateTime ts;
                    string body;
                    SplitHistoryLine(raw, out ts, out body);
                    AddLogRow(ts, body, ColorFor(body));
                }
                FlushLogArt();
                FlushAsciiArt();
                logGrid.ResumeLayout();
                ScrollLogToEnd();
            }
            catch { }
        }

        static void SplitHistoryLine(string raw, out DateTime ts, out string body)
        {
            ts = DateTime.Now;
            body = raw;
            if (raw.Length >= 19)
            {
                DateTime parsed;
                if (DateTime.TryParseExact(raw.Substring(0, 19), "yyyy-MM-dd HH:mm:ss",
                    System.Globalization.CultureInfo.InvariantCulture,
                    System.Globalization.DateTimeStyles.None, out parsed))
                {
                    ts = parsed;
                    body = raw.Substring(19).TrimStart();
                    return;
                }
            }
            if (raw.Length >= 8)
            {
                TimeSpan parsed;
                if (TimeSpan.TryParseExact(raw.Substring(0, 8), @"hh\:mm\:ss",
                    System.Globalization.CultureInfo.InvariantCulture, out parsed))
                {
                    ts = DateTime.Today.Add(parsed);
                    body = raw.Substring(8).TrimStart();
                }
            }
        }

        static void LogParts(string line, out string source, out string kind, out string message)
        {
            source = "框架";
            kind = "日志";
            message = line;

            string tag = "";
            if (line.StartsWith("["))
            {
                int end = line.IndexOf(']');
                if (end > 1) { tag = line.Substring(1, end - 1); message = line.Substring(end + 1).Trim(); }
            }

            if (tag == "ui") source = "界面";
            else if (tag == "插件" || tag.Contains("host")) source = "插件";
            else if (tag == "WebUI") source = "WebUI";
            else if (tag == "启动" || tag == "配置" || tag == "安全" || tag == "适配器" || tag == "exit") source = "框架";
            else if (tag.Length > 0) source = tag;

            string lower = message.ToLowerInvariant();
            if (lower.Contains("失败") || lower.Contains("错误") || lower.Contains("异常") ||
                lower.Contains("error") || lower.Contains("拒绝访问") || lower.Contains("exit"))
                kind = "错误";
            else if (message.Contains("公告")) kind = "公告";
            else if (message.Contains("警告") || lower.Contains("warn")) kind = "警告";
            else if (source == "插件") kind = "插件";
            else if (message.Contains("正在") || message.Contains("已") || message.Contains("完成") ||
                     message.Contains("成功") || message.Contains("加载"))
                kind = "提示";
            if (string.IsNullOrWhiteSpace(message)) message = line;
        }

        void AddLogRow(DateTime ts, string line, Color color)
        {
            if (logGrid == null || logGrid.IsDisposed) return;
            string source, kind, message;
            LogParts(line, out source, out kind, out message);

            // 空白行不单独显示：它要么是字符画内部的留白，要么是日志分组的分隔。
            // 字符画正在缓冲时保留这条空白，避免二维码上下静区/LOGO 行距丢失。
            if (string.IsNullOrWhiteSpace(message))
            {
                if (logArtLines.Count > 0) { logArtLines.Add(message); return; }
                if (logAsciiLines.Count > 0) { logAsciiLines.Add(message); return; }
                return;
            }

            // 二维码和 ASCII logo 是多行字符画，逐行塞进 30px 的表格行会被拉散。
            // 先按连续方块行缓冲，结束后合成一张位图，作为一行图片显示。
            if (IsBlockArt(message))
            {
                FlushAsciiArt();
                if (logArtLines.Count == 0)
                {
                    logArtTime = ts;
                    logArtSource = source;
                    logArtKind = kind;
                }
                logArtLines.Add(message);
                return;
            }

            if (IsAsciiArtLine(message))
            {
                FlushLogArt();
                if (logAsciiLines.Count == 0)
                {
                    logAsciiTime = ts;
                    logAsciiSource = source;
                    logAsciiKind = kind;
                }
                logAsciiLines.Add(message);
                return;
            }

            FlushLogArt();
            FlushAsciiArt();
            AddTableRow(ts, source, kind, message);
        }

        void FlushAsciiArt()
        {
            if (logAsciiLines.Count == 0) return;
            var lines = new List<string>(logAsciiLines);
            logAsciiLines.Clear();
            // 只要出现 ASCII 字符画，就按图片行显示；不再要求最少行数/宽度。
            if (lines.Count > 0)
            {
                AddAsciiArtRow(logAsciiTime, logAsciiSource, logAsciiKind, lines);
                return;
            }
            foreach (var line in lines) AddTableRow(logAsciiTime, logAsciiSource, logAsciiKind, line);
        }

        void FlushLogArt()
        {
            if (logArtLines.Count == 0) return;
            var lines = new List<string>(logArtLines);
            logArtLines.Clear();
            // 只要出现方块字符画，就按图片行显示；不再要求最少行数/宽度。
            if (lines.Count > 0)
            {
                AddBlockArtRow(logArtTime, logArtSource, logArtKind, lines);
                return;
            }
            foreach (var line in lines) AddTableRow(logArtTime, logArtSource, logArtKind, line);
        }

        void AddTableRow(DateTime ts, string source, string kind, string message)
        {
            AddTableRow(ts, source, kind, message, null);
        }

        // rawJson：这一行对应的原始事件（webui-events.jsonl 里那一整行），
        // 消息内容在表格里只显示摘要，图片/文件这类要回原始 JSON 才看得到真实字段。
        void AddTableRow(DateTime ts, string source, string kind, string message, string rawJson)
        {
            if (logGrid == null || logGrid.IsDisposed) return;
            logSeq++;
            bool follow = true;
            try
            {
                if (logGrid.Rows.Count > 0 && logGrid.FirstDisplayedScrollingRowIndex >= 0)
                {
                    int shown = logGrid.DisplayedRowCount(false);
                    if (shown > 0 && logGrid.FirstDisplayedScrollingRowIndex + shown < logGrid.Rows.Count - 2)
                        follow = false;
                }
            }
            catch { }

            try
            {
                int index = logGrid.Rows.Add(logSeq.ToString(), ts.ToString("HH:mm:ss"), source, kind, message);
                DataGridViewRow row = logGrid.Rows[index];
                if (IsBlockArt(message)) StyleBlockRow(row);
                else if (IsAsciiArtLine(message)) StyleConsoleRow(row);
                // 原始事件挂在行上，右键「查看完整内容」里才有完整 JSON 可看
                if (!string.IsNullOrEmpty(rawJson)) row.Tag = rawJson;
                if (logFilter.Length > 0 && !RowMatchesFilter(row))
                    row.Visible = false;
                if (logGrid.Rows.Count > 600) logGrid.Rows.RemoveAt(0);
                if (follow && logAutoScroll && row.Visible && logGrid.Rows.Count > 0)
                    logGrid.FirstDisplayedScrollingRowIndex = logGrid.Rows.Count - 1;
            }
            catch { }
        }

        void AddBlockArtRow(DateTime ts, string source, string kind, List<string> lines)
        {
            if (logGrid == null || logGrid.IsDisposed) return;
            var bmp = RenderBlockArt(lines);
            if (bmp == null)
            {
                foreach (var line in lines) AddTableRow(ts, source, kind, line);
                return;
            }
            logSeq++;
            bool follow = true;
            try
            {
                if (logGrid.Rows.Count > 0 && logGrid.FirstDisplayedScrollingRowIndex >= 0)
                {
                    int shown = logGrid.DisplayedRowCount(false);
                    if (shown > 0 && logGrid.FirstDisplayedScrollingRowIndex + shown < logGrid.Rows.Count - 2)
                        follow = false;
                }
            }
            catch { }

            try
            {
                int index = logGrid.Rows.Add(logSeq.ToString(), ts.ToString("HH:mm:ss"), source, kind, "[二维码/字符画]");
                DataGridViewRow row = logGrid.Rows[index];
                row.Tag = bmp;
                row.Height = bmp.Height + 2;
                row.DividerHeight = 0;
                for (int i = 0; i < 4; i++)
                {
                    row.Cells[i].Style.Font = logBlockFont;
                    row.Cells[i].Style.Padding = new Padding(4, 0, 4, 0);
                }
                var cell = row.Cells[4];
                cell.Tag = string.Join("\n", lines.ToArray());
                cell.Style.Padding = new Padding(0);
                cell.Style.WrapMode = DataGridViewTriState.False;
                cell.Style.BackColor = Color.White;
                cell.Style.SelectionBackColor = Color.White;

                if (logFilter.Length > 0 && !RowMatchesFilter(row))
                    row.Visible = false;
                if (logGrid.Rows.Count > 600)
                {
                    var old = logGrid.Rows[0];
                    var oldBmp = old.Tag as Image;
                    logGrid.Rows.RemoveAt(0);
                    if (oldBmp != null) oldBmp.Dispose();
                }
                if (follow && logAutoScroll && row.Visible && logGrid.Rows.Count > 0)
                    logGrid.FirstDisplayedScrollingRowIndex = logGrid.Rows.Count - 1;
            }
            catch
            {
                bmp.Dispose();
            }
        }

        void AddAsciiArtRow(DateTime ts, string source, string kind, List<string> lines)
        {
            if (logGrid == null || logGrid.IsDisposed) return;
            var bmp = RenderTextArt(lines, logBlockFont);
            if (bmp == null)
            {
                foreach (var line in lines) AddTableRow(ts, source, kind, line);
                return;
            }
            logSeq++;
            bool follow = true;
            try
            {
                if (logGrid.Rows.Count > 0 && logGrid.FirstDisplayedScrollingRowIndex >= 0)
                {
                    int shown = logGrid.DisplayedRowCount(false);
                    if (shown > 0 && logGrid.FirstDisplayedScrollingRowIndex + shown < logGrid.Rows.Count - 2)
                        follow = false;
                }
            }
            catch { }

            try
            {
                int index = logGrid.Rows.Add(logSeq.ToString(), ts.ToString("HH:mm:ss"), source, kind, "[ASCII 图形]");
                DataGridViewRow row = logGrid.Rows[index];
                row.Tag = bmp;
                row.Height = bmp.Height + 2;
                row.DividerHeight = 0;
                for (int i = 0; i < 4; i++)
                {
                    row.Cells[i].Style.Font = logBlockFont;
                    row.Cells[i].Style.Padding = new Padding(4, 0, 4, 0);
                }
                var cell = row.Cells[4];
                cell.Tag = string.Join("\n", lines.ToArray());
                cell.Style.Padding = new Padding(0);
                cell.Style.WrapMode = DataGridViewTriState.False;
                cell.Style.BackColor = Color.White;
                cell.Style.SelectionBackColor = Color.White;

                if (logFilter.Length > 0 && !RowMatchesFilter(row))
                    row.Visible = false;
                if (logGrid.Rows.Count > 600)
                {
                    var old = logGrid.Rows[0];
                    var oldBmp = old.Tag as Image;
                    logGrid.Rows.RemoveAt(0);
                    if (oldBmp != null) oldBmp.Dispose();
                }
                if (follow && logAutoScroll && row.Visible && logGrid.Rows.Count > 0)
                    logGrid.FirstDisplayedScrollingRowIndex = logGrid.Rows.Count - 1;
            }
            catch
            {
                bmp.Dispose();
            }
        }

        static Bitmap RenderTextArt(List<string> lines, Font font)
        {
            try
            {
                if (font == null || lines.Count == 0) return null;
                int lineHeight = font.Height;
                int width = 40;
                using (var measure = new Bitmap(1, 1))
                using (var mg = Graphics.FromImage(measure))
                {
                    foreach (var line in lines)
                    {
                        var text = (line ?? "").Replace("\t", "    ").TrimEnd();
                        var size = TextRenderer.MeasureText(mg, text, font, new Size(4096, lineHeight),
                            TextFormatFlags.NoPadding);
                        if (size.Width > width) width = size.Width;
                    }
                }
                width = Math.Min(2400, width + 12);
                int height = lines.Count * lineHeight + 12;
                var img = new Bitmap(width, height);
                using (var g = Graphics.FromImage(img))
                {
                    g.Clear(Color.White);
                    g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                    for (int i = 0; i < lines.Count; i++)
                    {
                        var text = (lines[i] ?? "").Replace("\t", "    ").TrimEnd();
                        TextRenderer.DrawText(g, text, font, new Point(6, 6 + i * lineHeight),
                            Color.Black, Color.White, TextFormatFlags.NoPadding);
                    }
                }
                return img;
            }
            catch { return null; }
        }

        static Bitmap RenderBlockArt(List<string> lines)
        {
            try
            {
                int cols = 0;
                foreach (var line in lines) if (line != null && line.Length > cols) cols = line.Length;
                if (cols <= 0 || lines.Count <= 0) return null;

                int rows = lines.Count * 2;
                using (var raw = new Bitmap(cols, rows))
                {
                    for (int y = 0; y < lines.Count; y++)
                    {
                        string line = lines[y] ?? "";
                        int top = y * 2;
                        int bottom = top + 1;
                        for (int x = 0; x < line.Length; x++)
                        {
                            char c = line[x];
                            if (c == ' ') continue;
                            bool fillTop = c == '█' || c == '▀' || c == '▌' || c == '▐' || c == '░' || c == '▒' || c == '▓';
                            bool fillBottom = c == '█' || c == '▄' || c == '▌' || c == '▐' || c == '░' || c == '▒' || c == '▓';
                            if (fillTop) raw.SetPixel(x, top, Color.Black);
                            if (fillBottom) raw.SetPixel(x, bottom, Color.Black);
                        }
                    }

                    // 4 个模块的白边 + 4 倍最近邻放大，保证扫码器能识别。
                    const int scale = 4;
                    const int margin = 4;
                    var img = new Bitmap((cols + margin * 2) * scale, (rows + margin * 2) * scale);
                    using (var g = Graphics.FromImage(img))
                    {
                        g.Clear(Color.White);
                        g.InterpolationMode = InterpolationMode.NearestNeighbor;
                        g.PixelOffsetMode = PixelOffsetMode.Half;
                        g.DrawImage(raw, new Rectangle(margin * scale, margin * scale, cols * scale, rows * scale));
                    }
                    return img;
                }
            }
            catch { return null; }
        }

        bool RowMatchesFilter(DataGridViewRow row)
        {
            string q = (logFilter ?? "").ToLowerInvariant();
            if (q.Length == 0) return true;
            var sb = new StringBuilder();
            foreach (DataGridViewCell c in row.Cells)
            {
                sb.Append(Convert.ToString(c.Value)).Append(' ');
                var raw = c.Tag as string;
                if (!string.IsNullOrEmpty(raw)) sb.Append(raw).Append(' ');
            }
            return sb.ToString().ToLowerInvariant().Contains(q);
        }

        static bool IsBlockArt(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            int blocks = 0;
            int visible = 0;
            foreach (char c in text)
            {
                if (c == ' ' || c == '\t' || c == '\u3000') continue;
                visible++;
                if ("█▀▄▌▐░▒▓".IndexOf(c) >= 0) blocks++;
            }
            // 普通日志偶尔带一个方块字符不处理；二维码/字符画几乎是整行方块。
            return blocks >= 3 && blocks * 2 >= visible;
        }

        static bool IsAsciiArtLine(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            var trimmed = text.Trim();
            if (trimmed.Length < 6 || trimmed.StartsWith("[")) return false;
            int art = 0;
            int visible = 0;
            foreach (char c in trimmed)
            {
                if (char.IsWhiteSpace(c)) continue;
                // 有中文/日文的正常日志不参与字符画判定。
                if (c >= '\u4e00' && c <= '\u9fff') return false;
                visible++;
                if ("/\\_-|".IndexOf(c) >= 0) art++;
            }
            return art >= 4 && art * 3 >= visible;
        }

        void StyleConsoleRow(DataGridViewRow row)
        {
            if (row == null || row.Cells.Count < 5 || logBlockFont == null) return;
            row.Height = logBlockRowHeight;
            row.DividerHeight = 0;
            for (int i = 0; i < 4; i++)
            {
                row.Cells[i].Style.Font = logBlockFont;
                row.Cells[i].Style.Padding = new Padding(4, 0, 4, 0);
            }
            var cell = row.Cells[4];
            cell.Style.Font = logBlockFont;
            cell.Style.Padding = new Padding(2, 0, 0, 0);
            cell.Style.WrapMode = DataGridViewTriState.False;
            cell.Style.Alignment = DataGridViewContentAlignment.TopLeft;
        }

        void StyleBlockRow(DataGridViewRow row)
        {
            if (row == null || row.Cells.Count < 5 || logBlockFont == null) return;
            row.Height = logBlockRowHeight;
            row.DividerHeight = 0;
            for (int i = 0; i < 4; i++)
            {
                row.Cells[i].Style.Font = logBlockFont;
                row.Cells[i].Style.Padding = new Padding(4, 0, 4, 0);
            }
            var cell = row.Cells[4];
            cell.Style.Font = logBlockFont;
            cell.Style.Padding = new Padding(2, 0, 0, 0);
            cell.Style.WrapMode = DataGridViewTriState.False;
            cell.Style.Alignment = DataGridViewContentAlignment.TopLeft;
            // 二维码必须是深色模块 + 白底；夜间主题反色后很多扫码器识别不了。
            cell.Style.BackColor = Color.White;
            cell.Style.ForeColor = Color.Black;
            cell.Style.SelectionBackColor = Color.White;
            cell.Style.SelectionForeColor = Color.Black;
        }

        void InitWebMessageTail()
        {
            webuiEventFile = Path.Combine(homeDir, "data", "logs", "webui-events.jsonl");
            webuiPos = 0;
            try
            {
                if (!File.Exists(webuiEventFile)) return;
                // 不加载上一次运行的消息，只从当前文件末尾开始监听，
                // 这样每次打开框架日志表都是新一次运行的记录。
                webuiPos = new FileInfo(webuiEventFile).Length;
            }
            catch { webuiPos = 0; }
        }

        void PollWebMessages()
        {
            if (string.IsNullOrEmpty(webuiEventFile))
                webuiEventFile = Path.Combine(homeDir, "data", "logs", "webui-events.jsonl");
            try
            {
                if (!File.Exists(webuiEventFile)) return;
                long length = new FileInfo(webuiEventFile).Length;
                if (length < webuiPos) webuiPos = 0;
                if (length <= webuiPos) return;

                long start = webuiPos;
                int count = (int)Math.Min(length - start, 1024 * 1024);
                byte[] bytes;
                using (var fs = new FileStream(webuiEventFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                {
                    fs.Seek(start, SeekOrigin.Begin);
                    bytes = new byte[count];
                    int read = fs.Read(bytes, 0, count);
                    if (read < count) Array.Resize(ref bytes, read);
                }
                int lastNl = Array.LastIndexOf(bytes, (byte)'\n');
                if (lastNl < 0) return;
                string text = Encoding.UTF8.GetString(bytes, 0, lastNl + 1);
                webuiPos = start + lastNl + 1;
                foreach (string ln in text.Split('\n'))
                    AddWebMessageLine(ln);
            }
            catch { }
        }

        void AddWebMessageLine(string line)
        {
            if (string.IsNullOrWhiteSpace(line)) return;
            try
            {
                var root = MiniJson.AsMap(MiniJson.Parse(line));
                if (MiniJson.Str(root, "type", "") != "message") return;
                var data = MiniJson.AsMap(root.ContainsKey("data") ? root["data"] : null);

                DateTime ts = DateTime.Now;
                double epoch;
                if (double.TryParse(MiniJson.Str(data, "time", ""), out epoch))
                    ts = UnixTime.FromSeconds((long)epoch).LocalDateTime;

                string direction = MiniJson.Str(data, "direction", "in");
                string botId = MiniJson.Str(data, "botId", "");
                string userId = MiniJson.Str(data, "userId", "");
                string groupId = MiniJson.Str(data, "groupId", "");
                string nickname = MiniJson.Str(data, "nickname", "");
                string content = MiniJson.Str(data, "content", "").Replace("\r", " ").Replace("\n", " / ").Trim();
                if (content.Length > 600) content = content.Substring(0, 600) + "…";

                string who = string.IsNullOrEmpty(nickname) ? (string.IsNullOrEmpty(userId) ? "未知用户" : userId) : nickname;
                string target = !string.IsNullOrEmpty(groupId) ? "群 " + groupId : (!string.IsNullOrEmpty(userId) ? "私聊 " + userId : "");
                string source = string.IsNullOrEmpty(botId) ? "消息" : "消息/" + botId;
                string kind = direction == "out" ? "发送" : "接收";
                string message = (target.Length > 0 ? "[" + target + "] " : "") + who + ": " + content;
                // 表格里只放摘要（内容还被截到 600 字），原始行留一份给「完整 JSON」，
                // 图片/文件/富媒体消息的真实字段只有原始事件里有。过大的行不缓存，免得几千行占满内存。
                string raw = line.Length <= 256 * 1024 ? line : null;
                AddTableRow(ts, source, kind, message, raw);
            }
            catch { }
        }

        void ScrollLogToEnd()
        {
            try
            {
                if (logGrid != null && logGrid.Rows.Count > 0)
                    logGrid.FirstDisplayedScrollingRowIndex = logGrid.Rows.Count - 1;
            }
            catch { }
        }


        Panel BuildTablePage(bool bots)
        {
            var page = new Panel { BackColor = Ui.Bg };

            var head = new TableHeader
            {
                Dock = DockStyle.Top,
                Cells = bots ? new[] { "ID", "状态", "账号", "适配器", "号码" } : new[] { "ID", "状态", "插件", "来源" },
                ColX = bots ? new[] { 16, 62, 128, 366, 586 } : new[] { 16, 62, 128, 396 },
            };
            if (bots) botsHead = head; else pluginsHead = head;

            var list = new ScrollList { Dock = DockStyle.Fill };
            if (bots) { botsTable = list; botsMenu = BuildBotsMenu(); }
            else { pluginsTable = list; pluginsMenu = BuildPluginsMenu(); }
            list.GridEnabled = true;
            list.GridCols = head.ColX;
            list.GridRowHeight = 38;
            list.Inner.ContextMenuStrip = bots ? botsMenu : pluginsMenu;
            list.Inner.Resize += delegate
            {
                foreach (Control c in list.Inner.Controls) c.Width = list.Inner.ClientSize.Width;
            };
            list.Inner.MouseDown += delegate(object s, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Right) { (bots ? botsMenu : pluginsMenu).Tag = null; return; }
                BeginDrag(list, null, e);
            };
            list.Inner.MouseMove += delegate { DragMove(list); };
            list.Inner.MouseUp += delegate { EndDrag(list); };

            var body = new Panel { Dock = DockStyle.Fill, BackColor = Ui.Bg };
            body.Controls.Add(list);
            body.Controls.Add(head);

            if (!bots)
            {
                // 插件页支持从资源管理器直接拖入插件文件，自动归类到 plugin\mc / xlz / ts
                WirePluginDrop(page);
                WirePluginDrop(body);
                WirePluginDrop(head);
                WirePluginDrop(list);
                WirePluginDrop(list.Inner);
            }

            page.Controls.Add(body);
            return page;
        }

        void WirePluginDrop(Control c)
        {
            c.AllowDrop = true;
            c.DragEnter += delegate(object s, DragEventArgs e)
            {
                if (e.Data != null && e.Data.GetDataPresent(DataFormats.FileDrop))
                    e.Effect = DragDropEffects.Copy;
                else
                    e.Effect = DragDropEffects.None;
            };
            c.DragDrop += delegate(object s, DragEventArgs e)
            {
                var files = e.Data == null ? null : e.Data.GetData(DataFormats.FileDrop) as string[];
                if (files != null && files.Length > 0) InstallPluginFiles(files);
            };
        }

        void OpenMarket(bool adapter)
        {
            if (marketOpen) return;
            marketOpen = true;
            try
            {
                using (var f = new MarketForm(appDir, homeDir, adapter))
                {
                    f.ShowDialog(this);
                }
                RefreshConfig();
            }
            finally { marketOpen = false; }
        }

        // ── 右键菜单 ─────────────────────────────────────────────
        ContextMenuStrip NewMenu()
        {
            var m = new ContextMenuStrip
            {
                BackColor = Ui.Surface,
                ForeColor = Ui.Text,
                Font = Ui.Font(9f, FontStyle.Regular),
                ShowImageMargin = false,
                Renderer = new ToolStripProfessionalRenderer(new DarkColorTable()),
            };
            return m;
        }

        ContextMenuStrip BuildBotsMenu()
        {
            var m = NewMenu();
            var miEdit = new ToolStripMenuItem("编辑");
            miEdit.Click += delegate
            {
                var rows = SelectedRows(botsTable);
                if (rows.Count != 1) return;
                var b = rows[0].Tag as BotInfo;
                if (b != null) EditBot(b);
            };
            var miOn = new ToolStripMenuItem("启用所选");
            miOn.Click += delegate { var b = m.Tag as BotInfo; ApplyBotsEnable(true, b); };
            var miOff = new ToolStripMenuItem("停用所选");
            miOff.Click += delegate { var b = m.Tag as BotInfo; ApplyBotsEnable(false, b); };
            var miDel = new ToolStripMenuItem("删除所选");
            miDel.Click += delegate { ApplyBotsDelete(); };
            var miAdd = new ToolStripMenuItem("新增账号");
            miAdd.Click += delegate { EditBot(null); };
            m.Items.Add(miEdit);
            m.Items.Add(new ToolStripSeparator());
            m.Items.Add(miOn);
            m.Items.Add(miOff);
            m.Items.Add(miDel);
            m.Items.Add(new ToolStripSeparator());
            m.Items.Add(miAdd);
            return m;
        }

        ContextMenuStrip BuildPluginsMenu()
        {
            var m = NewMenu();
            var miAdd = new ToolStripMenuItem("新增插件");
            miAdd.Click += delegate { ImportPlugins(); };
            var miOn = new ToolStripMenuItem("启用所选");
            miOn.Click += delegate { var p = m.Tag as PluginInfo; ApplyPluginsEnable(true, p); };
            var miOff = new ToolStripMenuItem("停用所选");
            miOff.Click += delegate { var p = m.Tag as PluginInfo; ApplyPluginsEnable(false, p); };
            var miDel = new ToolStripMenuItem("删除所选");
            miDel.Click += delegate { ApplyPluginsDelete(m.Tag as PluginInfo); };
            m.Items.Add(miAdd);
            m.Items.Add(new ToolStripSeparator());
            m.Items.Add(miOn);
            m.Items.Add(miOff);
            m.Items.Add(miDel);
            return m;
        }

        void Msg(string text)
        {
            MessageBox.Show(this, text, "VanBot.Core", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        void AfterConfigSaved(string backup, string what)
        {
            lastSignature = "";
            RefreshConfig();
            WriteLog("[ui] 已修改 " + what + "，config.json 已备份为 " + Path.GetFileName(backup) + "；点「重启」生效", Ui.Green);
        }

        string[] BotTypes()
        {
            var set = new System.Collections.Generic.List<string>();
            foreach (var t in new[] { "sandbox", "qq", "onebot11", "telegram" })
                if (!set.Contains(t)) set.Add(t);
            foreach (var b in snap.Bots)
                if (!string.IsNullOrEmpty(b.Type) && !set.Contains(b.Type)) set.Add(b.Type);
            return set.ToArray();
        }

        void EditBot(BotInfo b)
        {
            var isNew = b == null;
            var adapters = AdapterCatalog.Load(homeDir);
            if (adapters.Count == 0)
            {
                foreach (var t in BotTypes())
                {
                    var a = new AdapterDef();
                    a.Type = t;
                    adapters.Add(a);
                }
            }
            var dlg = new BotDialog(isNew ? "新增账号" : "编辑账号",
                isNew ? "" : b.Id, isNew ? "sandbox" : b.Type, isNew ? true : b.Enabled,
                adapters, isNew ? null : b.Fields, homeDir);
            if (dlg.ShowDialog(this) != DialogResult.OK) return;
            if (dlg.ResultName.Length == 0) return;

            try
            {
                var doc = ConfigDoc.Load(homeDir);
                if (isNew)
                {
                    foreach (var x in snap.Bots)
                        if (x.Id == dlg.ResultName) { Msg("已经有同名账号了"); return; }
                    doc.AddBot(dlg.ResultName, dlg.ResultType, dlg.ResultEnabled, dlg.ResultFields);
                }
                else
                {
                    doc.UpdateBot(b.Id, dlg.ResultName, dlg.ResultType, dlg.ResultEnabled, dlg.ResultFields);
                }
                var bak = doc.Save();
                AfterConfigSaved(bak, isNew ? ("新增账号 " + dlg.ResultName) : ("账号 " + b.Id));
            }
            catch (Exception ex) { Msg("保存失败：" + ex.Message); }
        }

        void EditPlugin(PluginInfo p)
        {
            if (p == null) { ImportPlugins(); return; }
            SetPluginEnable(p, !p.Enabled);
        }

        // 托管 DLL 引用了 SDK；原生 DLL 读不出程序集名
        static bool IsManaged(string file)
        {
            try { System.Reflection.AssemblyName.GetAssemblyName(file); return true; }
            catch { return false; }
        }

        // 新增插件：选文件 → 按类型复制到 plugin\ts 或 plugin\mc → 写入 config
        void ImportPlugins()
        {
            var ofd = new OpenFileDialog();
            ofd.Title = "选择插件文件";
            ofd.Filter = "插件 (*.dll;*.js;*.mjs;*.ts;*.txt)|*.dll;*.js;*.mjs;*.ts;*.txt|所有文件 (*.*)|*.*";
            ofd.Multiselect = true;
            if (ofd.ShowDialog(this) != DialogResult.OK) return;
            InstallPluginFiles(ofd.FileNames);
        }

        // 插件页拖放、右键新增共用：按扩展名/程序集类型自动归类并刷新列表。
        // 同名插件已存在时不再盲目覆盖：
        //   内容一致 → 判定「已是最新版本」，一个字节都不动，也不碰 config；
        //   内容不同 → 判定为更新，先把旧文件备份成 xxx.bak-时间戳 再写入；
        //   框架在跑时，ts/js 插件靠插件目录监听自动热重载，写完再回读运行快照报告结果；
        //   DLL 由宿主进程加载，文件被占用时装不上，只能停框架后再更新。
        void InstallPluginFiles(string[] files)
        {
            if (files == null || files.Length == 0) return;
            var tsDir = Path.Combine(homeDir, "plugin", "ts");
            var mcDir = Path.Combine(homeDir, "plugin", "mc");
            var xlzDir = Path.Combine(homeDir, "plugin", "xlz");
            var txtDir = Path.Combine(homeDir, "plugin", "txt");
            try
            {
                Directory.CreateDirectory(tsDir);
                Directory.CreateDirectory(mcDir);
                Directory.CreateDirectory(xlzDir);
                Directory.CreateDirectory(txtDir);
            }
            catch (Exception e) { Msg("创建插件目录失败：" + e.Message); return; }

            var added = new List<string>();      // 新装：文件显示名
            var addedTs = new List<string>();    // 新装里要写进 config 打开的插件名
            var updated = new List<string[]>();  // 更新：[插件名, 备份文件名, 类别, 旧版本, 新版本]
            var sameList = new List<string>();   // 内容一致，没动
            var errors = new List<string>();
            int skipped = 0, unsupported = 0;
            var stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
            bool alive = FrameworkRunning();

            foreach (var f in files)
            {
                if (string.IsNullOrEmpty(f) || !File.Exists(f)) continue;
                var ext = Path.GetExtension(f).ToLowerInvariant();
                bool isTs = ext == ".js" || ext == ".mjs" || ext == ".ts";
                bool isMc = ext == ".dll" && !IsManaged(f);
                bool isXlz = ext == ".dll" && !isMc;
                bool isTxt = ext == ".txt";   // 手机框架词库，放 plugin\txt，txt_host 热加载
                if (!isTs && !isMc && !isXlz && !isTxt)
                {
                    unsupported++;
                    continue;
                }

                var dst = Path.Combine(isTs ? tsDir : isMc ? mcDir : isXlz ? xlzDir : txtDir, Path.GetFileName(f));
                if (string.Equals(Path.GetFullPath(f), Path.GetFullPath(dst), StringComparison.OrdinalIgnoreCase))
                {
                    skipped++;   // 拖进来的就是目录里那份，没必要自己复制自己
                    continue;
                }

                var label = Path.GetFileName(f);
                var pluginName = Path.GetFileNameWithoutExtension(f);
                var dir = Path.GetDirectoryName(dst);
                bool existed = File.Exists(dst);
                if (existed && SameContent(f, dst))
                {
                    sameList.Add(label);   // 已经是同一个版本
                    continue;
                }

                var oldVer = existed ? VersionOf(dst) : "";
                var newVer = VersionOf(f);
                string backupName = null;
                if (existed)
                {
                    try
                    {
                        backupName = Path.GetFileName(dst) + ".bak-" + stamp;
                        File.Copy(dst, Path.Combine(dir, backupName), true);
                    }
                    catch (Exception e)
                    {
                        errors.Add(label + "：旧版本备份失败（" + e.Message + "）");
                        continue;
                    }
                }
                try
                {
                    File.Copy(f, dst, true);
                }
                catch (Exception e)
                {
                    // 写不进去就把备份还原回去，别留下半个新版本
                    if (backupName != null)
                    {
                        try { File.Copy(Path.Combine(dir, backupName), dst, true); } catch { }
                    }
                    errors.Add(label + (existed && (isMc || isXlz)
                        ? "：DLL 可能正被框架占用，请先停止框架再更新（" + e.Message + "）"
                        : "：" + e.Message));
                    continue;
                }
                if (existed)
                    updated.Add(new string[] { pluginName, backupName ?? "", isTs ? "ts" : isTxt ? "txt" : "dll", oldVer, newVer });
                else
                {
                    added.Add(label);
                    if (isTs || isTxt) addedTs.Add(pluginName);
                }
            }

            // 只有「新装」才替用户打开开关；更新保留用户原来的启用/停用状态
            if (addedTs.Count > 0)
            {
                try
                {
                    var doc = ConfigDoc.Load(homeDir);
                    foreach (var n in addedTs) doc.SetPlugin(n, true);
                    var bak = doc.Save();
                    WriteLog("[ui] 已启用插件：" + string.Join("、", addedTs.ToArray()) + "，备份 " + Path.GetFileName(bak), Ui.Green);
                }
                catch (Exception e) { Msg("写入 config.json 失败：" + e.Message); }
            }

            foreach (var u in updated)
            {
                var ver = VersionPair(u[3], u[4]);
                var tail = u[2] == "ts"
                    ? (alive ? "，正在热重载…" : "，启动框架后生效")
                    : "，DLL 需重启框架后生效";
                WriteLog("[ui] 已更新插件 " + u[0] + ver + (u[1] != "" ? "（旧版本备份 " + u[1] + "）" : "") + tail, Ui.Green);
            }
            if (added.Count > 0)
                WriteLog("[ui] 已添加插件：" + string.Join("、", added.ToArray()) + (alive ? "，框架运行中，正在热加载…" : "，启动框架后生效"), Ui.Green);
            if (sameList.Count > 0)
                WriteLog("[ui] 已是最新版本，未改动：" + string.Join("、", sameList.ToArray()), Ui.Dim);

            // 运行中 + 有 ts/js 变动：等文件监听的去抖（1s）走完，回读运行快照确认真的加载上了
            var verify = new List<string>();
            verify.AddRange(addedTs);
            foreach (var u in updated) if (u[2] == "ts") verify.Add(u[0]);
            if (alive && verify.Count > 0) VerifyPluginReload(verify);

            if (added.Count == 0 && updated.Count == 0 && skipped > 0) Msg("插件已经在对应目录里，没有重复复制");
            else if (added.Count == 0 && updated.Count == 0 && unsupported > 0) Msg("只支持拖入 .dll、.js、.mjs、.ts 插件文件");
            if (errors.Count > 0) Msg("以下插件处理失败：\n" + string.Join("\n", errors.ToArray()));
            lastSignature = "";
            RefreshConfig();
        }

        // 写完插件后回读 desktop-status.json，报告热重载到底成没成（不靠猜）
        void VerifyPluginReload(List<string> names)
        {
            var timer = new System.Windows.Forms.Timer();
            timer.Interval = 2800;
            timer.Tick += delegate
            {
                timer.Stop();
                timer.Dispose();
                foreach (var n in names)
                {
                    var st = PluginRuntimeState(n);
                    if (st == null)
                        WriteLog("[ui] " + n + "：框架还没上报该插件状态（可能没启用），热加载结果请看日志", Ui.Amber);
                    else if (st.StartsWith("error:"))
                        WriteLog("[ui] " + n + " 热重载失败：" + st.Substring(6) + "（当前仍跑旧版本，修好后重启生效）", Ui.Red);
                    else if (st == "notloaded")
                        WriteLog("[ui] " + n + " 已写入但没加载（config 里没启用？）", Ui.Amber);
                    else
                        WriteLog("[ui] " + n + " 已热重载生效，无需重启框架", Ui.Green);
                }
            };
            timer.Start();
        }

        // 框架是否在跑：优先看自己拉起的进程；用户命令行跑的框架靠状态快照是否还在刷新判断
        bool FrameworkRunning()
        {
            if (runner.Running) return true;
            try
            {
                var p = Path.Combine(homeDir, "data", "logs", "desktop-status.json");
                if (!File.Exists(p)) return false;
                return (DateTime.Now - File.GetLastWriteTime(p)).TotalSeconds < 12;
            }
            catch { return false; }
        }

        // 运行快照里某个插件的状态：null=没上报 / "notloaded" / "error:原因" / "ok"
        string PluginRuntimeState(string name)
        {
            try
            {
                var p = Path.Combine(homeDir, "data", "logs", "desktop-status.json");
                if (!File.Exists(p)) return null;
                if ((DateTime.Now - File.GetLastWriteTime(p)).TotalSeconds > 20) return null;
                var root = MiniJson.AsMap(MiniJson.Parse(File.ReadAllText(p)));
                object arr;
                if (!root.TryGetValue("plugins", out arr)) return null;
                foreach (var it in MiniJson.AsList(arr))
                {
                    var m = MiniJson.AsMap(it);
                    if (!string.Equals(MiniJson.Str(m, "name", ""), name, StringComparison.OrdinalIgnoreCase)) continue;
                    var err = MiniJson.Str(m, "error", "");
                    if (!string.IsNullOrEmpty(err)) return "error:" + err;
                    return MiniJson.Bool(m, "loaded", false) ? "ok" : "notloaded";
                }
                return null;
            }
            catch { return null; }
        }

        // 逐字节比内容：相同就不覆盖（同版本重复拖进来不该产生备份垃圾）
        static bool SameContent(string a, string b)
        {
            try
            {
                var fa = new FileInfo(a);
                var fb = new FileInfo(b);
                if (fa.Length != fb.Length) return false;
                using (var sa = File.OpenRead(a))
                using (var sb = File.OpenRead(b))
                {
                    var ba = new byte[65536];
                    var bb = new byte[65536];
                    while (true)
                    {
                        int na = sa.Read(ba, 0, ba.Length);
                        int nb = sb.Read(bb, 0, bb.Length);
                        if (na != nb) return false;
                        if (na == 0) return true;
                        for (int i = 0; i < na; i++) if (ba[i] != bb[i]) return false;
                    }
                }
            }
            catch { return false; }
        }

        // 插件源码里 definePlugin 的 version: "x.y.z"；DLL 读不出，返回空
        static string VersionOf(string file)
        {
            try
            {
                var ext = Path.GetExtension(file).ToLowerInvariant();
                if (ext != ".ts" && ext != ".js" && ext != ".mjs") return "";
                var text = File.ReadAllText(file);
                var m = System.Text.RegularExpressions.Regex.Match(text, "version\\s*:\\s*[\"']([0-9][0-9A-Za-z.\\-+]*)");
                return m.Success ? m.Groups[1].Value : "";
            }
            catch { return ""; }
        }

        static string VersionPair(string oldVer, string newVer)
        {
            if (string.IsNullOrEmpty(oldVer) && string.IsNullOrEmpty(newVer)) return "";
            if (string.IsNullOrEmpty(oldVer)) return "（v" + newVer + "）";
            if (string.IsNullOrEmpty(newVer)) return "（原 v" + oldVer + "）";
            if (oldVer == newVer) return "（v" + newVer + "）";
            return "（v" + oldVer + " → v" + newVer + "）";
        }

        void SetPluginEnable(PluginInfo p, bool enable)
        {
            try
            {
                var doc = ConfigDoc.Load(homeDir);
                doc.SetPlugin(p.Name, enable);
                var bak = doc.Save();
                AfterConfigSaved(bak, "插件 " + p.Name + (enable ? " 已启用" : " 已停用"));
            }
            catch (Exception ex) { Msg("保存失败：" + ex.Message); }
        }

        Panel BuildLogPage()
        {
            var page = new Panel { BackColor = Ui.Bg };
            var bar = new Panel { Dock = DockStyle.Top, Height = 42, BackColor = Ui.Bg };
            chkAutoScroll = new CheckBox
            {
                Text = "自动滚动",
                Checked = true,
                ForeColor = Ui.Muted,
                AutoSize = true,
                Location = new Point(2, 12),
            };
            var btnClear = new RButton("清空") { Size = new Size(72, 28), Location = new Point(96, 6), Back = Ui.Surface2, BackHover = Color.FromArgb(38, 43, 51), TextColor = Ui.Text };
            btnClear.Click += delegate { logBox.Clear(); };
            var btnSave = new RButton("导出") { Size = new Size(72, 28), Location = new Point(176, 6), Back = Ui.Surface2, BackHover = Color.FromArgb(38, 43, 51), TextColor = Ui.Text };
            btnSave.Click += delegate { SaveLog(); };
            bar.Controls.Add(chkAutoScroll);
            bar.Controls.Add(btnClear);
            bar.Controls.Add(btnSave);

            var wrap = new Panel { Dock = DockStyle.Fill, BackColor = Ui.Surface, Padding = new Padding(12) };
            wrap.Paint += delegate(object s, PaintEventArgs e)
            {
                e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                var r = new Rectangle(0, 0, wrap.Width - 1, wrap.Height - 1);
                Ui.FillRound(e.Graphics, Ui.Surface, r, 10);
                Ui.StrokeRound(e.Graphics, Ui.Border, r, 10);
            };

            logBox = new RichTextBox
            {
                Dock = DockStyle.Fill,
                BackColor = Ui.Surface2,
                ForeColor = Ui.Text,
                BorderStyle = BorderStyle.None,
                Font = new Font("Consolas", 9f),
                ReadOnly = true,
                WordWrap = false,
                ScrollBars = RichTextBoxScrollBars.Both,
                DetectUrls = false,
                HideSelection = false,
            };
            wrap.Controls.Add(logBox);

            page.Controls.Add(wrap);
            page.Controls.Add(bar);
            return page;
        }

        Panel BuildSettingsPage()
        {
            var page = new Panel { BackColor = Ui.Bg };
            var flow = new FlowLayoutPanel
            {
                Dock = DockStyle.Fill,
                FlowDirection = FlowDirection.TopDown,
                WrapContents = false,
                AutoScroll = true,
                BackColor = Ui.Bg,
                Padding = new Padding(0, 6, 6, 6),
            };

            var pathBox = new TextBox
            {
                Text = homeDir,
                ReadOnly = true,
                Width = 640,
                BackColor = Ui.Surface2,
                ForeColor = Ui.Text,
                BorderStyle = BorderStyle.None,
                Font = Ui.Font(9f, FontStyle.Regular),
                Margin = new Padding(0, 0, 0, 12),
                Cursor = Cursors.Hand,
            };
            pathBox.Click += delegate { ChooseFrameworkDirectory(pathBox); };
            tips.SetToolTip(pathBox, "点击选择框架目录");

            var dirLabel = SectionLabel("框架目录");
            dirLabel.Cursor = Cursors.Hand;
            dirLabel.Click += delegate { ChooseFrameworkDirectory(pathBox); };
            tips.SetToolTip(dirLabel, "点击选择框架目录");
            flow.Controls.Add(dirLabel);
            flow.Controls.Add(pathBox);

            flow.Controls.Add(SectionLabel("快捷入口"));
            var row1 = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new Padding(0, 0, 0, 10) };
            row1.Controls.Add(MakeOpenButton("选择框架目录", delegate { ChooseFrameworkDirectory(pathBox); }));
            row1.Controls.Add(MakeOpenButton("打开配置", delegate { OpenFile(Path.Combine(homeDir, "config.json")); }));
            row1.Controls.Add(MakeOpenButton("打开日志", delegate { OpenPath(Path.Combine(homeDir, "data", "logs")); }));
            flow.Controls.Add(row1);

            flow.Controls.Add(SectionLabel("插件与运行时"));
            // 只保留三个运行时入口，单行排列
            var row2 = new TableLayoutPanel
            {
                Width = 650,
                Height = 38,
                ColumnCount = 3,
                RowCount = 1,
                Margin = new Padding(0, 0, 0, 6),
            };
            for (int c = 0; c < 3; c++) row2.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 33.33f));
            row2.RowStyles.Add(new RowStyle(SizeType.Percent, 100f));
            var runtimeButtons = new[]
            {
                new[] { "plugin/ts", Path.Combine(homeDir, "plugin", "ts") },
                new[] { "plugin/mc", Path.Combine(homeDir, "plugin", "mc") },
                new[] { "plugin/xlz", Path.Combine(homeDir, "plugin", "xlz") },
            };
            for (int i = 0; i < runtimeButtons.Length; i++)
            {
                string target = runtimeButtons[i][1];
                var b = MakeOpenButton(runtimeButtons[i][0], delegate { OpenPath(target); });
                b.Dock = DockStyle.Fill;
                b.Margin = new Padding(0, 0, 8, 8);
                row2.Controls.Add(b, i % 3, i / 3);
            }
            flow.Controls.Add(row2);

            flow.Controls.Add(SectionLabel("社区市场"));
            var marketRow = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new Padding(0, 0, 0, 10) };
            marketRow.Controls.Add(MakeOpenButton("插件市场", delegate { OpenMarket(false); }));
            marketRow.Controls.Add(MakeOpenButton("适配器市场", delegate { OpenMarket(true); }));
            flow.Controls.Add(marketRow);

            flow.Controls.Add(SectionLabel("用户协议"));
            var agreementRow = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new Padding(0, 0, 0, 10) };
            agreementRow.Controls.Add(MakeOpenButton("查看用户协议", delegate { ShowUserAgreement(); }));
            flow.Controls.Add(agreementRow);

            flow.Resize += delegate
            {
                int w = Math.Max(320, flow.ClientSize.Width - 10);
                pathBox.Width = w;
                row2.Width = w;
            };

            page.Controls.Add(flow);
            return page;
        }

        Label SectionLabel(string text)
        {
            return new Label
            {
                Text = text,
                ForeColor = Ui.Muted,
                Font = Ui.Font(8.75f, FontStyle.Bold),
                AutoSize = true,
                Margin = new Padding(0, 6, 0, 6),
            };
        }

        RButton MakeOpenButton(string text, EventHandler click)
        {
            var b = new RButton(text)
            {
                Size = new Size(120, 30),
                Back = Ui.Surface2,
                BackHover = Color.FromArgb(38, 43, 51),
                TextColor = Ui.Text,
                Margin = new Padding(0, 0, 8, 0),
            };
            b.MouseUp += delegate(object s, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left) click(s, EventArgs.Empty);
            };
            return b;
        }

        void ShowUserAgreement()
        {
            using (var f = new LicenseForm(AgreementForm.CurrentTitle, AgreementForm.CurrentText))
            {
                f.ShowDialog(this);
            }
        }

        // ── 运行逻辑 ────────────────────────────────────────────
        void WireRunner()
        {
            runner.OutputLine += delegate(string line)
            {
                if (closing) return;
                try { BeginInvoke((MethodInvoker)delegate { WriteLog(line, ColorFor(line)); }); }
                catch { }
            };
            runner.Exited += delegate(int code)
            {
                if (closing) return;
                try { BeginInvoke((MethodInvoker)delegate { UpdateButtons(); }); }
                catch { }
            };
        }

        Color ColorFor(string line)
        {
            var lower = line.ToLowerInvariant();
            if (lower.Contains("[exit]") || lower.Contains("error") || lower.Contains("失败") || lower.Contains("异常")) return Ui.Red;
            if (lower.Contains("[mcif")) return Ui.Teal;
            if (lower.Contains("[插件")) return Color.FromArgb(147, 187, 255);
            if (lower.Contains("[适配器") || lower.Contains("[bot")) return Ui.Amber;
            return Ui.Text;
        }

        void StartFramework()
        {
            if (runner.Running) return;
            if (!Directory.Exists(homeDir))
            {
                WriteLog("[ui] 当前目录缺少 config.json：" + homeDir, Ui.Red);
                return;
            }
            ClearLogViewForNewRun();
            try
            {
                // 本次启动时间：旧状态快照即使还有 connected 字段，也不能用于新进程。
                frameworkStartedAt = UnixTime.NowMs();
                runner.Start(homeDir);
                WriteLog("[ui] 已启动 node src/index.js（PID " + runner.Pid + "）", Ui.Green);
            }
            catch (Exception e)
            {
                WriteLog("[ui] 启动失败：" + e.Message, Ui.Red);
                WriteLog("[ui] 缺少内置 runtime\\node.exe，也没有 PATH 里的 node", Ui.Red);
            }
            UpdateButtons();
        }

        void StopFramework()
        {
            if (!runner.Running)
            {
                runner.Stop();
                UpdateButtons();
                return;
            }
            WriteLog("[ui] 正在停止框架…", Ui.Amber);
            runner.Stop();
            WriteLog("[ui] 已停止", Ui.Muted);
            UpdateButtons();
        }

        void RestartFramework()
        {
            if (!runner.Running) { StartFramework(); return; }
            WriteLog("[ui] 重启中…", Ui.Amber);
            var th = new Thread(delegate()
            {
                runner.Stop();
                Thread.Sleep(500);
                try { BeginInvoke((MethodInvoker)delegate { StartFramework(); }); }
                catch { }
            });
            th.IsBackground = true;
            th.Start();
        }

        void UpdateButtons()
        {
            var running = runner.Running;
            btnStart.Enabled = !running;
            btnStop.Enabled = running;
            btnRestart.Enabled = running;
            btnStart.Back = running ? Ui.Surface2 : Ui.Accent;
            btnStart.Invalidate();
        }

        void TickStatus()
        {
            UpdateButtons();
            if (runner.Running)
            {
                statusState.Text = "运行中";
                statusState.ForeColor = Ui.Green;
                statusPid.Text = "PID " + runner.Pid;
                statusUptime.Text = "运行 " + runner.UptimeText();
            }
            else
            {
                statusState.Text = "已停止";
                statusState.ForeColor = Ui.Muted;
                statusPid.Text = "PID -";
                statusUptime.Text = "运行 -";
            }
            UpdateOverview();
        }

        void UpdateOverview()
        {
            if (statusBots == null || statusPlugins == null) return;
            if (snap == null)
            {
                statusBots.Text = "账号 -";
                statusPlugins.Text = "插件 -";
                return;
            }

            statusBots.Text = "账号 " + snap.EnabledBots + "/" + snap.Bots.Count;
            int enabled = 0;
            foreach (var p in snap.Plugins) if (p.Enabled) enabled++;
            statusPlugins.Text = "插件 " + enabled + "/" + snap.Plugins.Count;
        }


        Dictionary<string, string> ReadRuntimeSelfIds()
        {
            var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (!runner.Running) return result;
            try
            {
                var f = Path.Combine(homeDir, "data", "logs", "desktop-status.json");
                if (!File.Exists(f)) return result;
                var root = MiniJson.AsMap(MiniJson.Parse(File.ReadAllText(f)));
                object atObj;
                if (!root.TryGetValue("at", out atObj) || atObj == null) return result;
                double atMs;
                if (!double.TryParse(Convert.ToString(atObj), out atMs)) return result;
                // 只接受本次启动后写入的快照，避免重启瞬间读到上一次运行的号码。
                if (atMs < frameworkStartedAt) return result;
                // WebUI 每 3 秒写一次；超过 20 秒说明是上一次运行留下的旧快照。
                if (Math.Abs(UnixTime.NowMs() - atMs) > 20000) return result;
                foreach (var item in MiniJson.AsList(root.ContainsKey("bots") ? root["bots"] : null))
                {
                    var m = MiniJson.AsMap(item);
                    if (!MiniJson.Bool(m, "connected", false)) continue;
                    var botId = MiniJson.Str(m, "botId", "");
                    var selfId = MiniJson.Str(m, "selfId", "");
                    if (botId.Length > 0 && selfId.Length > 0)
                        result[botId] = selfId;
                }
            }
            catch { }
            return result;
        }

        void RefreshConfig()
        {
            try { snap = ConfigSnapshot.Load(homeDir, idmapDir); }
            catch { return; }

            // 号码只取“当前运行中且已连接”的 WebUI 状态，不再从配置/Cookie/旧日志
            // 静态推断；未启动、未连接或已停用的一律显示未生成。
            var runtimeSelfIds = ReadRuntimeSelfIds();
            foreach (var b in snap.Bots)
            {
                string selfId;
                if (runtimeSelfIds.TryGetValue(b.Id, out selfId) && selfId.Length > 0)
                {
                    b.SelfId = selfId;
                    b.Aiqq = ConfigSnapshot.BuildAiqq(selfId, b.Id, idmapDir);
                }
                else
                {
                    b.SelfId = "";
                    b.Aiqq = "";
                }
            }

            var sig = new StringBuilder();
            foreach (var b in snap.Bots) sig.Append(b.Id).Append(b.Enabled).Append(b.SelfId).Append(b.Aiqq).Append('|');
            foreach (var p in snap.Plugins) sig.Append(p.Name).Append(p.Enabled).Append('|');
            if (sig.ToString() == lastSignature) return;
            lastSignature = sig.ToString();

            if (botsTable != null)
            {
                botsTable.Inner.SuspendLayout();
                botsTable.Inner.Controls.Clear();
                int bi = 0;
                foreach (var b in snap.Bots)
                {
                    bi++;
                    string numberCell = b.SelfId.Length > 0 ? b.SelfId : "—";
                    if (b.Aiqq.Length > 0)
                    {
                        // 纯数字 selfId 会原样作为号码，不再重复显示两行
                        if (b.SelfId.Length == 0 || b.Aiqq != b.SelfId) numberCell += "\n" + b.Aiqq;
                    }
                    else
                    {
                        numberCell += "\n未生成";
                    }
                    var row = new TableRow
                    {
                        Cells = new[] { bi.ToString(), b.Enabled ? "启用" : "停用", b.Id, b.Type, numberCell },
                        ColX = new[] { 16, 62, 128, 366, 586 },
                        CellColors = new[] { Ui.Dim, b.Enabled ? Ui.Green : Ui.Muted, Ui.Text, Ui.Muted, Ui.Text },
                    };
                    row.Tag = b;
                    row.Width = botsTable.Inner.ClientSize.Width;
                    row.Margin = new Padding(0);
                    row.ContextMenuStrip = botsMenu;
                    row.MouseDown += delegate(object s, MouseEventArgs e)
                    {
                        if (e.Button == MouseButtons.Right)
                        {
                            botsMenu.Tag = ((Control)s).Tag;
                            if (!((TableRow)s).Selected) SelectRow(botsTable, (TableRow)s);
                            return;
                        }
                        BeginDrag(botsTable, (TableRow)s, e);
                    };
                    WireRowDrag(botsTable, row);
                    botsTable.Inner.Controls.Add(row);
                }
                botsTable.Inner.ResumeLayout();
                botsTable.RecalcHeight();
            }

            if (pluginsTable != null)
            {
                pluginsTable.Inner.SuspendLayout();
                pluginsTable.Inner.Controls.Clear();
                int pi = 0;
                foreach (var p in snap.Plugins)
                {
                    pi++;
                    var src = p.Kind == "mc" ? "plugin/mc" : p.Kind == "xlz" ? "plugin/xlz" : p.Kind == "txt" ? "plugin/txt" : p.Kind == "dev" ? "plugin/dev" : p.Kind == "legacy" ? "plugin/" : "plugin/ts";
                    // DLL / 词库：自己开着但宿主没开 → 单独标出来，否则用户以为开了却没反应
                    bool waitingHost = (p.Kind == "mc" || p.Kind == "txt") && p.SelfEnabled && !p.HostOn;
                    var stateText = waitingHost ? "宿主未开" : p.Enabled ? "启用" : "停用";
                    var row = new TableRow
                    {
                        Cells = new[] { pi.ToString(), stateText, p.Name, src },
                        ColX = new[] { 16, 62, 128, 396 },
                        CellColors = new[] { Ui.Dim, p.Enabled ? Ui.Green : waitingHost ? Ui.Amber : Ui.Muted, Ui.Text, Ui.Muted },
                    };
                    row.Tag = p;
                    row.Width = pluginsTable.Inner.ClientSize.Width;
                    row.Margin = new Padding(0);
                    row.ContextMenuStrip = pluginsMenu;
                    WirePluginDrop(row);
                    row.MouseDown += delegate(object s, MouseEventArgs e)
                    {
                        if (e.Button == MouseButtons.Right)
                        {
                            pluginsMenu.Tag = ((Control)s).Tag;
                            if (!((TableRow)s).Selected) SelectRow(pluginsTable, (TableRow)s);
                            return;
                        }
                        BeginDrag(pluginsTable, (TableRow)s, e);
                    };
                    WireRowDrag(pluginsTable, row);
                    pluginsTable.Inner.Controls.Add(row);
                }
                pluginsTable.Inner.ResumeLayout();
                pluginsTable.RecalcHeight();
            }
        }

        // ── 日志 ────────────────────────────────────────────────
        static string StripAnsi(string s)
        {
            if (string.IsNullOrEmpty(s)) return s;
            s = System.Text.RegularExpressions.Regex.Replace(s, @"\x1B\[[0-9;]*[A-Za-z]", "");
            return System.Text.RegularExpressions.Regex.Replace(s, "</?b>|</?strong>|</?color[^>]*>", "", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        }

        void WriteLog(string line, Color color)
        {
            line = StripAnsi(line);
            AddLogRow(DateTime.Now, line, color);
            try
            {
                if (logBox != null)
                {
                    if (logBox.Lines.Length > 4000) logBox.Clear();
                    logBox.SelectionStart = logBox.TextLength;
                    logBox.SelectionLength = 0;
                    logBox.SelectionColor = Ui.Dim;
                    logBox.AppendText(DateTime.Now.ToString("HH:mm:ss") + "  ");
                    logBox.SelectionColor = color;
                    logBox.AppendText(line + Environment.NewLine);
                    if (chkAutoScroll != null && chkAutoScroll.Checked)
                    {
                        logBox.SelectionStart = logBox.TextLength;
                        logBox.ScrollToCaret();
                    }
                }
            }
            catch { }

            try
            {
                if (logFile != null) logFile.WriteLine(DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + line);
            }
            catch { }
        }

        void ClearPreviousLogs()
        {
            ClearLogViewForNewRun();
            try
            {
                var dir = Path.Combine(homeDir, "data", "logs");
                if (Directory.Exists(dir))
                {
                    foreach (var f in Directory.GetFiles(dir, "desktop-*.log"))
                    {
                        try { File.Delete(f); } catch { }
                    }
                }
            }
            catch { }
        }

        void ClearLogRows()
        {
            logArtLines.Clear();
            logAsciiLines.Clear();
            if (logGrid == null || logGrid.IsDisposed) return;
            foreach (DataGridViewRow row in logGrid.Rows)
            {
                var bmp = row.Tag as Image;
                if (bmp != null) bmp.Dispose();
            }
            logGrid.Rows.Clear();
        }

        void ClearLogViewForNewRun()
        {
            try
            {
                if (logGrid != null)
                {
                    ClearLogRows();
                    logSeq = 0;
                }
                if (logBox != null) logBox.Clear();
            }
            catch { }

            try
            {
                if (string.IsNullOrEmpty(webuiEventFile))
                    webuiEventFile = Path.Combine(homeDir, "data", "logs", "webui-events.jsonl");
                if (File.Exists(webuiEventFile))
                    webuiPos = new FileInfo(webuiEventFile).Length;
            }
            catch { }
        }

        void OpenLogFile()
        {
            try
            {
                var dir = Path.Combine(homeDir, "data", "logs");
                Directory.CreateDirectory(dir);
                logFile = new StreamWriter(Path.Combine(dir, "desktop-" + DateTime.Now.ToString("yyyyMMdd") + ".log"), true, Encoding.UTF8);
                logFile.AutoFlush = true;
            }
            catch { logFile = null; }
        }

        void SaveLog()
        {
            try
            {
                var dir = Path.Combine(homeDir, "data", "logs");
                Directory.CreateDirectory(dir);
                var f = Path.Combine(dir, "export-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".txt");
                File.WriteAllText(f, logBox != null ? logBox.Text : "", Encoding.UTF8);
                WriteLog("[ui] 日志已导出 " + f, Ui.Green);
            }
            catch (Exception e) { WriteLog("[ui] 导出失败：" + e.Message, Ui.Red); }
        }

        string LoadFrameworkHome()
        {
            // 桌面端设置存在 HKCU，不再依赖 exe 旁边的 data\framework-home.txt。
            return DesktopSettings.LoadFrameworkHome(appDir);
        }

        void SaveFrameworkHome(string path)
        {
            if (!DesktopSettings.SaveFrameworkHome(appDir, path))
                WriteLog("[ui] 框架目录已切换，但写入桌面端设置失败；下次启动可能回到默认目录", Ui.Red);
        }

        void ChooseFrameworkDirectory(TextBox pathBox)
        {
            if (runner.Running)
            {
                Msg("请先停止框架，再切换框架目录。");
                return;
            }
            try
            {
                using (var dlg = new FolderBrowserDialog())
                {
                    dlg.Description = "选择 VanBot.Core 目录（需包含 src/index.js）";
                    dlg.ShowNewFolderButton = false;
                    dlg.SelectedPath = Directory.Exists(homeDir) ? homeDir : appDir;
                    if (dlg.ShowDialog(this) != DialogResult.OK) return;

                    var selected = Path.GetFullPath(dlg.SelectedPath);
                    if (!File.Exists(Path.Combine(selected, "src", "index.js")))
                    {
                        Msg("所选目录不是有效的框架目录：\n" + selected + "\n\n请选择包含 src/index.js 的目录。");
                        return;
                    }

                    homeDir = selected;
                    idmapDir = homeDir;
                    SaveFrameworkHome(homeDir);
                    if (pathBox != null) pathBox.Text = homeDir;
                    if (statusPath != null) statusPath.Text = homeDir;
                    lastSignature = "";
                    RefreshConfig();
                    UpdateOverview();
                    WriteLog("[ui] 框架目录已切换：" + homeDir, Ui.Green);
                    Program.Log("framework home: " + homeDir);
                }
            }
            catch (Exception e)
            {
                Msg("选择框架目录失败：" + e.Message);
            }
        }

        void OpenPath(string p)
        {
            try
            {
                if (!Directory.Exists(p)) { WriteLog("[ui] 目录不存在：" + p, Ui.Red); return; }
                // 走 shell 的 start，避免直接拉 explorer.exe 时弹出 Application Error，也不会被主窗压在后面
                Process.Start(new ProcessStartInfo
                {
                    FileName = "cmd.exe",
                    Arguments = "/c start \"\" \"" + p + "\"",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden,
                });
                var t = new System.Windows.Forms.Timer { Interval = 500 };
                t.Tick += delegate
                {
                    t.Stop();
                    t.Dispose();
                    BringExplorerToFront(p);
                };
                t.Start();
            }
            catch (Exception e) { WriteLog("[ui] 打开失败：" + e.Message, Ui.Red); }
        }

        void OpenFile(string p)
        {
            try
            {
                if (!File.Exists(p)) { WriteLog("[ui] 文件不存在：" + p, Ui.Red); return; }
                Process.Start("notepad.exe", "\"" + p + "\"");
            }
            catch (Exception e) { WriteLog("[ui] 打开失败：" + e.Message, Ui.Red); }
        }

        delegate bool EnumWindowProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        static extern bool EnumWindows(EnumWindowProc proc, IntPtr lParam);
        [DllImport("user32.dll")]
        static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder text, int count);
        [DllImport("user32.dll")]
        static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
        [DllImport("user32.dll")]
        static extern bool IsWindowVisible(IntPtr hWnd);
        [DllImport("user32.dll")]
        static extern bool ShowWindow(IntPtr hWnd, int cmd);
        [DllImport("user32.dll")]
        static extern bool SetForegroundWindow(IntPtr hWnd);

        void BringExplorerToFront(string path)
        {
            string name = Path.GetFileName(path.TrimEnd('\\'));
            IntPtr found = IntPtr.Zero;
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                if (!IsWindowVisible(h)) return true;
                var cls = new System.Text.StringBuilder(128);
                GetClassName(h, cls, cls.Capacity);
                string c = cls.ToString();
                if (c != "CabinetWClass" && c != "ExploreWClass") return true;
                var title = new System.Text.StringBuilder(300);
                GetWindowText(h, title, title.Capacity);
                if (string.IsNullOrEmpty(name) || title.ToString().Contains(name))
                {
                    found = h;
                    return false;
                }
                return true;
            }, IntPtr.Zero);
            if (found != IntPtr.Zero)
            {
                ShowWindow(found, 9);
                SetForegroundWindow(found);
            }
        }

        // ── 标题栏 & 托盘 ──────────────────────────────────────
        [System.Runtime.InteropServices.DllImport("uxtheme.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
        static extern int SetWindowTheme(IntPtr hwnd, string sub, string id);

        [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        void ApplyDarkTitleBar()
        {
            try
            {
                int on = Theme.IsDark ? 1 : 0;
                DwmSetWindowAttribute(Handle, 20, ref on, 4);
            }
            catch { }
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            ApplyDarkTitleBar();
            InitWebMessageTail();
            try { SetWindowTheme(logBox.Handle, Theme.IsDark ? "DarkMode_Explorer" : null, null); } catch { }
            StyleLogGrid();

            var menu = new ContextMenuStrip();
            menu.Items.Add("显示主界面", null, delegate { Show(); WindowState = FormWindowState.Normal; Activate(); });
            menu.Items.Add("启动框架", null, delegate { StartFramework(); });
            menu.Items.Add("停止框架", null, delegate { StopFramework(); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出", null, delegate { Close(); });

            tray = new NotifyIcon();
            tray.Text = "VanBot.Core";
            Icon trayIcon = Icon != null ? (Icon)Icon.Clone() : null;
            if (trayIcon == null)
            {
                try { trayIcon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
                catch { }
            }
            tray.Icon = trayIcon ?? SystemIcons.Application;
            tray.ContextMenuStrip = menu;
            tray.Visible = true;
            tray.DoubleClick += delegate { Show(); WindowState = FormWindowState.Normal; Activate(); };

            // 启动链改为“开屏 → 协议 → 主界面”后，这里再做一次前台归位，
            // 避免 Windows 把焦点交还给启动前的其他程序。
            BeginInvoke((MethodInvoker)delegate
            {
                if (IsDisposed) return;
                TopMost = true;
                TopMost = false;
                Activate();
                BringToFront();
            });
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            closing = true;
            try { runner.Stop(); } catch { }
            if (tray != null) { tray.Visible = false; tray.Dispose(); }
            try { if (logFile != null) logFile.Close(); } catch { }
            base.OnFormClosing(e);
        }
    }
}























































