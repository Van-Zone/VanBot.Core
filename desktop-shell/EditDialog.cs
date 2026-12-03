// 深色的小编辑弹窗：名称 + 类型 + 启用
using System;
using System.Drawing;
using System.Windows.Forms;

namespace VanBotDesktop
{
    public class EditDialog : Form
    {
        [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int val, int size);
        public string ResultName = "";
        public string ResultType = "";
        public bool ResultEnabled = true;

        readonly TextBox nameBox;
        readonly TextBox typeBox;
        readonly CheckBox chk;
        readonly Label err;

        public EditDialog(string title, string name, string type, bool enabled, bool withType, string[] typeOptions)
        {
            Text = title;
            BackColor = Ui.Bg;
            ForeColor = Ui.Text;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterParent;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = false;
            ClientSize = new Size(440, withType ? 292 : 250);
            Font = Ui.Font(9f, FontStyle.Regular);

            var card = new Panel { Location = new Point(18, 16), Size = new Size(404, withType ? 196 : 150), BackColor = Ui.Surface };
            card.Paint += delegate(object s, PaintEventArgs e)
            {
                e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                var r = new Rectangle(0, 0, card.Width - 1, card.Height - 1);
                Ui.FillRound(e.Graphics, Ui.Surface, r, 10);
                Ui.StrokeRound(e.Graphics, Ui.Border, r, 10);
            };

            var lblName = new Label { Text = withType ? "机器人名称（botId）" : "插件名称", ForeColor = Ui.Muted, Font = Ui.Font(8.5f, FontStyle.Regular), AutoSize = true, Location = new Point(18, 18) };
            nameBox = new TextBox
            {
                Text = name,
                Location = new Point(18, 40),
                Size = new Size(368, 24),
                BackColor = Ui.Surface2,
                ForeColor = Ui.Text,
                BorderStyle = BorderStyle.None,
                Font = Ui.Font(9.5f, FontStyle.Regular),
            };

            card.Controls.Add(lblName);
            card.Controls.Add(nameBox);

            if (withType)
            {
                var lblType = new Label { Text = "适配器类型", ForeColor = Ui.Muted, Font = Ui.Font(8.5f, FontStyle.Regular), AutoSize = true, Location = new Point(18, 78) };
                typeBox = new TextBox
                {
                    Text = type,
                    Location = new Point(18, 100),
                    Size = new Size(240, 24),
                    BackColor = Ui.Surface2,
                    ForeColor = Ui.Text,
                    BorderStyle = BorderStyle.None,
                    Font = Ui.Font(9.5f, FontStyle.Regular),
                };
                var lblTypeHint = new Label
                {
                    Text = "常用：sandbox / qq / onebot11 / telegram",
                    ForeColor = Ui.Dim,
                    Font = Ui.Font(8f, FontStyle.Regular),
                    AutoSize = true,
                    Location = new Point(18, 126),
                };
                card.Controls.Add(lblType);
                card.Controls.Add(typeBox);
                card.Controls.Add(lblTypeHint);
            }

            chk = new CheckBox
            {
                Text = "启用",
                Checked = enabled,
                ForeColor = Ui.Text,
                AutoSize = true,
                Location = new Point(18, withType ? 150 : 100),
            };
            card.Controls.Add(chk);

            err = new Label
            {
                ForeColor = Ui.Red,
                Font = Ui.Font(8.5f, FontStyle.Regular),
                AutoSize = true,
                Location = new Point(20, withType ? 224 : 180),
                Text = "",
            };

            var ok = new RButton("保存") { Size = new Size(88, 30), Location = new Point(334, withType ? 240 : 202) };
            var cancel = new RButton("取消") { Size = new Size(88, 30), Back = Ui.Surface2, BackHover = Color.FromArgb(38, 43, 51), TextColor = Ui.Text, Location = new Point(238, withType ? 240 : 202) };
            ok.Click += delegate { Commit(); };
            cancel.Click += delegate { DialogResult = DialogResult.Cancel; Close(); };

            Controls.Add(card);
            Controls.Add(err);
            Controls.Add(ok);
            Controls.Add(cancel);
            AcceptButton = null;
            CancelButton = null;
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try { int v = 1; DwmSetWindowAttribute(Handle, 20, ref v, 4); } catch { }
        }

        void Commit()
        {
            var n = nameBox.Text.Trim();
            if (n.Length == 0) { err.Text = "名称不能为空"; return; }
            ResultName = n;
            ResultType = typeBox != null ? typeBox.Text.Trim() : "";
            ResultEnabled = chk.Checked;
            DialogResult = DialogResult.OK;
            Close();
        }
    }
}



