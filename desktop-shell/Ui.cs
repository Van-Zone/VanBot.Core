// 界面工具：圆角绘制、自绘按钮/导航项/列表行。
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace VanBotDesktop
{
    static class Ui
    {
        public static Color Bg { get { return Theme.Bg; } }
        public static Color Rail { get { return Theme.Rail; } }
        public static Color Surface { get { return Theme.Surface; } }
        public static Color Surface2 { get { return Theme.Surface2; } }
        public static Color Border { get { return Theme.Border; } }
        public static Color Text { get { return Theme.Text; } }
        public static Color Muted { get { return Theme.Muted; } }
        public static Color Dim { get { return Theme.Dim; } }
        public static Color Accent { get { return Theme.Accent; } }
        public static Color Green { get { return Theme.Green; } }
        public static Color Amber { get { return Theme.Amber; } }
        public static Color Red { get { return Theme.Red; } }
        public static Color Teal { get { return Theme.Teal; } }
        // 按钮悬停底色：跟主题走，不要在控件里写死颜色
        public static Color Hover { get { return Theme.Hover; } }

        public static Font Font(float size, FontStyle style)
        {
            return new Font("Microsoft YaHei UI", size, style);
        }

        public static GraphicsPath Round(Rectangle r, int radius)
        {
            var p = new GraphicsPath();
            int d = radius * 2;
            if (r.Width <= d || r.Height <= d) { p.AddRectangle(r); p.CloseFigure(); return p; }
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        public static void FillRound(Graphics g, Color c, Rectangle r, int radius)
        {
            using (var path = Round(r, radius))
            using (var b = new SolidBrush(c))
                g.FillPath(b, path);
        }

        public static void StrokeRound(Graphics g, Color c, Rectangle r, int radius)
        {
            using (var path = Round(r, radius))
            using (var p = new Pen(c, 1f))
                g.DrawPath(p, path);
        }

        public static void DrawText(Graphics g, string s, Font f, Color c, Rectangle r, TextFormatFlags flags)
        {
            TextRenderer.DrawText(g, s, f, r, c, flags);
        }
    }

    // 圆角按钮，带 hover
    public class RButton : Control
    {
        public Color Back = Ui.Accent;
        public Color BackHover = Color.FromArgb(96, 156, 255);
        public Color TextColor = Color.White;
        public int Radius = 6;
        bool hover;

        public RButton(string text)
        {
            Text = text;
            Font = Ui.Font(9.5f, FontStyle.Regular);
            Cursor = Cursors.Hand;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
        }

        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; Invalidate(); base.OnMouseLeave(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var r = new Rectangle(0, 0, Width - 1, Height - 1);
            var bg = Enabled ? (hover ? BackHover : Back) : Ui.Surface2;
            Ui.FillRound(g, bg, r, Radius);
            Ui.DrawText(g, Text, Font, Enabled ? TextColor : Ui.Dim, r,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        }
    }

    // 无边框窗口的最小化 / 关闭按钮
    public class CaptionButton : Control
    {
        public string Glyph = "\uE921";
        public bool Danger;
        bool hover;

        public CaptionButton(string glyph, bool danger)
        {
            Glyph = glyph;
            Danger = danger;
            Font = new Font("Segoe MDL2 Assets", 10f);
            Cursor = Cursors.Hand;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
        }

        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; Invalidate(); base.OnMouseLeave(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var r = new Rectangle(0, 0, Width - 1, Height - 1);
            if (hover && Enabled)
                Ui.FillRound(g, Danger ? Ui.Red : Ui.Surface2, r, 6);
            Ui.DrawText(g, Glyph, Font, !Enabled ? Ui.Dim : (hover && Danger ? Color.White : Ui.Muted), r,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        }
    }

    // 状态胶囊：小圆点 + 文字
    public class StatusPill : Control
    {
        public Color DotColor = Ui.Dim;
        public string Caption = "已停止";

        public StatusPill()
        {
            Size = new Size(96, 28);
            Font = Ui.Font(9f, FontStyle.Bold);
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
        }

        public void Set(Color dot, string text)
        {
            DotColor = dot;
            Caption = text;
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            Ui.FillRound(g, Ui.Surface2, new Rectangle(0, 0, Width - 1, Height - 1), 14);
            using (var b = new SolidBrush(DotColor))
                g.FillEllipse(b, 12, Height / 2 - 4, 8, 8);
            Ui.DrawText(g, Caption, Font, Ui.Text, new Rectangle(26, 0, Width - 30, Height),
                TextFormatFlags.VerticalCenter | TextFormatFlags.Left);
        }
    }

    // 列表行：左侧圆点 + 标题/副标题 + 右侧标签
    public class RowItem : Panel
    {
        readonly Color dotColor;
        readonly string title;
        readonly string subtitle;
        readonly string chip;
        readonly Color chipColor;
        bool hover;

        public RowItem(string title, string subtitle, string chip, Color dot, Color chipColor)
        {
            this.title = title;
            this.subtitle = subtitle;
            this.chip = chip;
            this.chipColor = chipColor;
            this.dotColor = dot;
            Height = 64;
            BackColor = Ui.Surface;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
        }

        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; Invalidate(); base.OnMouseLeave(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var r = new Rectangle(0, 0, Width - 1, Height - 1);
            Ui.FillRound(g, hover ? Ui.Surface2 : Ui.Surface, r, 8);
            Ui.StrokeRound(g, Ui.Border, r, 8);

            using (var b = new SolidBrush(dotColor))
                g.FillEllipse(b, 16, Height / 2 - 4, 8, 8);

            var fTitle = Ui.Font(10f, FontStyle.Bold);
            var fSub = Ui.Font(8.5f, FontStyle.Regular);
            Ui.DrawText(g, title, fTitle, Ui.Text, new Rectangle(34, 12, Width - 160, 22), TextFormatFlags.Left);
            Ui.DrawText(g, subtitle, fSub, Ui.Muted, new Rectangle(34, 34, Width - 160, 20), TextFormatFlags.Left);

            if (!string.IsNullOrEmpty(chip))
            {
                var cf = Ui.Font(8.25f, FontStyle.Regular);
                var size = TextRenderer.MeasureText(chip, cf);
                var chipRect = new Rectangle(Width - size.Width - 34, Height / 2 - 11, size.Width + 18, 22);
                Ui.FillRound(g, Color.FromArgb(28, chipColor), chipRect, 11);
                Ui.DrawText(g, chip, cf, chipColor, chipRect, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            }
        }
    }

    // 自绘滚动列表：WinForms 的 AutoScroll 滚动条是系统白色，深色界面里很突兀
    public class ScrollList : Panel
    {
        public readonly FlowLayoutPanel Inner;
        public int[] GridCols = new int[0];
        public int GridRowHeight = 38;
        public bool GridEnabled;
        int offset;
        public int Offset { get { return offset; } }
        bool dragging;
        int dragStartY, dragStartOffset;
        Rectangle thumbRect;

        public ScrollList()
        {
            BackColor = Ui.Bg;
            DoubleBuffered = true;
            Inner = new FlowLayoutPanel
            {
                FlowDirection = FlowDirection.TopDown,
                WrapContents = false,
                AutoScroll = false,
                BackColor = Ui.Bg,
                Location = new Point(0, 0),
            };
            Controls.Add(Inner);
            // 最底层的一条边界：Inner 盖住了父控件的绘制，单独放一条在最上面才能保证表格底部封口
            var bottomLine = new Panel { Dock = DockStyle.Bottom, Height = 1, BackColor = Ui.Border };
            Controls.Add(bottomLine);
            bottomLine.BringToFront();
            Inner.Paint += delegate(object s, PaintEventArgs e) { PaintGrid(e.Graphics); };
            Inner.Resize += delegate { UpdateSize(); };
            MouseWheel += delegate(object s, MouseEventArgs e) { ScrollBy(-e.Delta / 4); };
            Resize += delegate { UpdateSize(); };
            MouseDown += delegate(object s, MouseEventArgs e)
            {
                if (thumbRect.Contains(e.Location)) { dragging = true; dragStartY = e.Y; dragStartOffset = offset; }
            };
            MouseMove += delegate(object s, MouseEventArgs e)
            {
                Cursor = thumbRect.Contains(e.Location) ? Cursors.Hand : Cursors.Default;
                if (!dragging) return;
                int max = MaxOffset();
                if (max <= 0) return;
                int travel = ClientSize.Height - thumbRect.Height;
                if (travel <= 0) return;
                offset = dragStartOffset + (e.Y - dragStartY) * max / travel;
                Clamp();
                ApplyOffset();
            };
            MouseUp += delegate { dragging = false; };
        }

        void PaintGrid(Graphics g)
        {
            if (!GridEnabled || GridCols.Length == 0) return;
            using (var p = new Pen(Ui.Border))
            {
                for (int y = GridRowHeight - 1; y < Inner.Height; y += GridRowHeight)
                    g.DrawLine(p, 0, y, Inner.Width, y);
                // 竖线最后画，且画满整条，不要被横线截断
                int bottom = Math.Max(Inner.Height, ClientSize.Height);
                for (int i = 1; i < GridCols.Length; i++)
                    g.DrawLine(p, GridCols[i] - 8, 0, GridCols[i] - 8, bottom);
            }
        }

        int MaxOffset()
        {
            return Math.Max(0, Inner.Height - ClientSize.Height);
        }

        public void ScrollBy(int dy)
        {
            offset += dy;
            Clamp();
            ApplyOffset();
        }

        void Clamp()
        {
            offset = Math.Min(Math.Max(0, offset), MaxOffset());
        }

        void ApplyOffset()
        {
            Inner.Top = -offset;
            Invalidate();
        }

        void UpdateSize()
        {
            // 行宽铺满列表，避免右侧留下一条 10px 的白边，看起来像表格断线
            Inner.Width = Math.Max(40, ClientSize.Width);
            RecalcHeight();
            Clamp();
            ApplyOffset();
        }

        // FlowLayoutPanel 不自动撑高，按子控件累加算一遍
        public void RecalcHeight()
        {
            int h = Inner.Padding.Top + Inner.Padding.Bottom;
            foreach (Control c in Inner.Controls) h += c.Height + c.Margin.Top + c.Margin.Bottom;
            Inner.Height = Math.Max(ClientSize.Height, h + 4);
            Clamp();
            ApplyOffset();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            using (var b = new SolidBrush(Ui.Bg))
                e.Graphics.FillRectangle(b, new Rectangle(ClientSize.Width - 10, 0, 10, ClientSize.Height));
            if (GridEnabled)
            {
                using (var p = new Pen(Ui.Border))
                {
                    int by = Math.Max(0, ClientSize.Height - 1);
                    // 先画横线，再画竖线：竖线贯穿整个列表高度，和表头、状态栏都能接上
                    e.Graphics.DrawLine(p, 0, by, ClientSize.Width, by);
                    for (int i = 1; i < GridCols.Length; i++)
                        e.Graphics.DrawLine(p, GridCols[i] - 8, 0, GridCols[i] - 8, ClientSize.Height);

                    // 内容下方的空白区域也铺满整格，避免最后一行只画到一半、右边断线
                    int contentH = Inner.Padding.Top + Inner.Padding.Bottom;
                    foreach (Control c in Inner.Controls) contentH += c.Height + c.Margin.Top + c.Margin.Bottom;
                    int y0 = Inner.Top + contentH - 1;
                    if (y0 < 0) y0 += ((-y0 + GridRowHeight - 1) / GridRowHeight) * GridRowHeight;
                    for (int gy = y0; gy < ClientSize.Height; gy += GridRowHeight)
                        e.Graphics.DrawLine(p, 0, gy, ClientSize.Width, gy);
                }
            }
            int max = MaxOffset();
            if (max <= 0) { thumbRect = Rectangle.Empty; return; }
            int trackH = ClientSize.Height;
            int thumbH = Math.Max(28, trackH * trackH / Inner.Height);
            int y = offset * (trackH - thumbH) / max;
            thumbRect = new Rectangle(ClientSize.Width - 7, y, 4, thumbH);
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            Ui.FillRound(e.Graphics, Ui.Border, thumbRect, 2);
        }
    }

    // 表格行：多列文字，网格线 + 选中整行
    public class TableRow : Control
    {
        public string[] Cells = new string[0];
        public int[] ColX = new int[0];
        public Color[] CellColors;
        public bool Selected;
        bool hover;

        public TableRow()
        {
            Height = 38;
            BackColor = Ui.Bg;
            Cursor = Cursors.Default;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
        }

        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; Invalidate(); base.OnMouseLeave(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            var full = new Rectangle(0, 0, Width, Height);
            using (var b = new SolidBrush(hover ? Ui.Surface2 : Ui.Bg))
                g.FillRectangle(b, full);
            if (Selected)
                using (var b = new SolidBrush(Color.FromArgb(30, Ui.Accent)))
                    g.FillRectangle(b, full);

            using (var p = new Pen(Ui.Border))
            {
                // 横线先画、竖线后画，交界处就不会出现被盖掉的缺口
                g.DrawLine(p, 0, Height - 1, Width, Height - 1);
                for (int i = 1; i < ColX.Length; i++)
                    g.DrawLine(p, ColX[i] - 8, -1, ColX[i] - 8, Height);
            }
            if (Selected)
                using (var bar = new SolidBrush(Ui.Accent))
                    g.FillRectangle(bar, 0, 0, 3, Height);

            var fBold = Ui.Font(9.25f, FontStyle.Bold);
            var fNorm = Ui.Font(9.25f, FontStyle.Regular);
            var fSmall = Ui.Font(8.25f, FontStyle.Regular);
            var fSmallBold = Ui.Font(9f, FontStyle.Bold);
            for (int i = 0; i < Cells.Length && i < ColX.Length; i++)
            {
                int next = i + 1 < ColX.Length ? ColX[i + 1] - 8 : Width;
                int w = Math.Max(20, next - ColX[i] - 4);
                Color c = CellColors != null && i < CellColors.Length && CellColors[i] != Color.Empty
                    ? CellColors[i]
                    : i == 0 ? Ui.Dim : i == 2 ? Ui.Text : Ui.Muted;
                string text = Cells[i] ?? "";
                if (text.IndexOf('\n') >= 0)
                {
                    var parts = text.Split('\n');
                    Ui.DrawText(g, parts[0], fSmall, Ui.Muted,
                        new Rectangle(ColX[i], 1, w, 17),
                        TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
                    if (parts.Length > 1)
                        Ui.DrawText(g, parts[1], fSmallBold, c,
                            new Rectangle(ColX[i], 18, w, 17),
                            TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
                }
                else
                {
                    Ui.DrawText(g, text, i == 2 ? fBold : fNorm, c,
                        new Rectangle(ColX[i], 0, w, Height - 1),
                        TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
                }
            }
        }
    }

    // 框选时的空心选框：只画边框，内部留空
    public class Marquee : Control
    {
        public Marquee()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
            BackColor = Ui.Accent;
        }

        void UpdateRegion()
        {
            if (Width < 4 || Height < 4) { Region = null; return; }
            var region = new Region(new Rectangle(0, 0, Width, Height));
            region.Exclude(new Rectangle(2, 2, Width - 4, Height - 4));
            Region = region;
        }

        protected override void OnResize(EventArgs e) { base.OnResize(e); UpdateRegion(); }
    }

    // 表头
    public class TableHeader : Control
    {
        public string[] Cells = new string[0];
        public int[] ColX = new int[0];

        public TableHeader()
        {
            Height = 34;
            BackColor = Ui.Bg;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            using (var b = new SolidBrush(Ui.Bg))
                g.FillRectangle(b, new Rectangle(0, 0, Width, Height - 1));
            var f = Ui.Font(8.75f, FontStyle.Bold);
            using (var p = new Pen(Ui.Border))
                g.DrawLine(p, 0, Height - 1, Width, Height - 1);
            for (int i = 1; i < ColX.Length; i++)
                using (var p = new Pen(Ui.Border))
                    g.DrawLine(p, ColX[i] - 8, 0, ColX[i] - 8, Height);
            for (int i = 0; i < Cells.Length && i < ColX.Length; i++)
            {
                int next = i + 1 < ColX.Length ? ColX[i + 1] - 8 : Width;
                Ui.DrawText(g, Cells[i], f, Ui.Text, new Rectangle(ColX[i], 0, Math.Max(20, next - ColX[i] - 4), Height),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter);
            }
        }
    }

    // 深色右键菜单配色
    public class DarkColorTable : ProfessionalColorTable
    {
        public override Color ToolStripDropDownBackground { get { return Ui.Surface; } }
        public override Color ImageMarginGradientBegin { get { return Ui.Surface; } }
        public override Color ImageMarginGradientMiddle { get { return Ui.Surface; } }
        public override Color ImageMarginGradientEnd { get { return Ui.Surface; } }
        public override Color MenuBorder { get { return Ui.Border; } }
        public override Color MenuItemBorder { get { return Ui.Accent; } }
        public override Color MenuItemSelected { get { return Ui.Surface2; } }
        public override Color MenuItemSelectedGradientBegin { get { return Ui.Surface2; } }
        public override Color MenuItemSelectedGradientEnd { get { return Ui.Surface2; } }
        public override Color SeparatorDark { get { return Ui.Border; } }
        public override Color SeparatorLight { get { return Ui.Border; } }
    }

    public class StatTile : Control
    {
        public string Caption = "";
        public string Value = "-";
        public int Tone = 0;

        public StatTile(string caption, string value)
        {
            Caption = caption;
            Value = value;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var r = new Rectangle(0, 0, Width - 1, Height - 1);
            Ui.FillRound(g, Ui.Surface, r, 10);
            Ui.StrokeRound(g, Ui.Border, r, 10);
            Ui.DrawText(g, Caption, Ui.Font(8.5f, FontStyle.Regular), Ui.Muted,
                new Rectangle(16, 12, Width - 24, 18), TextFormatFlags.Left);
            Color vc = Tone == 2 ? Ui.Green : Tone == 1 ? Ui.Muted : Tone == 3 ? Ui.Red : Tone == 4 ? Ui.Amber : Ui.Text;
            Ui.DrawText(g, Value, Ui.Font(17f, FontStyle.Bold), vc,
                new Rectangle(16, 30, Width - 24, 34), TextFormatFlags.Left);
        }
    }
}






