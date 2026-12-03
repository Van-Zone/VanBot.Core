// 协议查看窗：只展示可复制的文本，不执行插件代码。
using System;
using System.Drawing;
using System.Windows.Forms;

namespace VanBotDesktop
{
    public class LicenseForm : Form
    {
        readonly TextBox box;
        readonly Label hint;

        public LicenseForm(string title, string body)
        {
            Text = title;
            Size = new Size(720, 560);
            MinimumSize = new Size(520, 400);
            StartPosition = FormStartPosition.CenterParent;
            BackColor = Ui.Bg;
            ForeColor = Ui.Text;
            Font = Ui.Font(9f, FontStyle.Regular);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = false;

            box = new TextBox
            {
                Dock = DockStyle.Fill,
                Multiline = true,
                ReadOnly = true,
                WordWrap = true,
                ScrollBars = ScrollBars.Vertical,
                BackColor = Ui.Surface,
                ForeColor = Ui.Text,
                BorderStyle = BorderStyle.None,
                Font = Ui.Font(9f, FontStyle.Regular),
                Text = body ?? "",
                TabStop = false,
            };
            var bodyPanel = new Panel { Dock = DockStyle.Fill, BackColor = Ui.Surface, Padding = new Padding(16, 14, 16, 14) };
            bodyPanel.Controls.Add(box);

            var bottom = new Panel { Dock = DockStyle.Bottom, Height = 54, BackColor = Ui.Bg };
            hint = new Label
            {
                Text = "可直接全选复制，粘贴保存。",
                AutoSize = true,
                ForeColor = Ui.Dim,
                Font = Ui.Font(8.5f, FontStyle.Regular),
                Location = new Point(16, 18),
            };
            var copy = new RButton("复制全文")
            {
                Size = new Size(96, 30),
                Top = 12,
                Left = 0,
                Anchor = AnchorStyles.Top | AnchorStyles.Right,
                Back = Ui.Accent,
                BackHover = Color.FromArgb(96, 156, 255),
                TextColor = Color.White,
            };
            copy.Click += delegate
            {
                try
                {
                    Clipboard.SetText(box.Text);
                    hint.Text = "已复制到剪贴板。";
                    hint.ForeColor = Ui.Green;
                }
                catch (Exception e)
                {
                    hint.Text = "复制失败：" + e.Message;
                    hint.ForeColor = Ui.Red;
                }
            };
            var close = new RButton("关闭")
            {
                Size = new Size(78, 30),
                Top = 12,
                Left = 0,
                Anchor = AnchorStyles.Top | AnchorStyles.Right,
                Back = Ui.Surface2,
                BackHover = Color.FromArgb(38, 43, 51),
                TextColor = Ui.Text,
            };
            close.Click += delegate { Close(); };
            bottom.Controls.Add(hint);
            bottom.Controls.Add(copy);
            bottom.Controls.Add(close);
            bottom.Resize += delegate
            {
                copy.Left = Math.Max(0, bottom.ClientSize.Width - copy.Width - 16);
                close.Left = Math.Max(0, copy.Left - close.Width - 8);
            };

            Controls.Add(bodyPanel);
            Controls.Add(bottom);
            Shown += delegate
            {
                box.SelectionStart = 0;
                box.SelectionLength = 0;
            };
        }
    }
}
