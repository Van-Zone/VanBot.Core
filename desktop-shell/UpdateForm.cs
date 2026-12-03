using System;
using System.Drawing;
using System.Windows.Forms;

namespace VanBotDesktop
{
    // 启动时发现远程版本更高，询问用户是否更新
    sealed class UpdateForm : Form
    {
        public UpdateForm(string currentVersion, string remoteVersion)
        {
            Text = "发现新版本";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(540, 230);
            MaximizeBox = false;
            MinimizeBox = false;
            ControlBox = true;
            ShowInTaskbar = true;
            TopMost = true;
            AutoScaleMode = AutoScaleMode.None;

            try { Theme.LoadFromDisk(); } catch { }
            BackColor = Ui.Bg;
            ForeColor = Ui.Text;

            var title = new Label
            {
                Text = "发现新版本",
                Font = Ui.Font(15f, FontStyle.Bold),
                ForeColor = Ui.Accent,
                BackColor = Color.Transparent,
                Location = new Point(24, 18),
                Size = new Size(490, 32),
            };
            var message = new Label
            {
                Text = "当前版本：" + currentVersion + "\r\n远程版本：" + remoteVersion
                    + "\r\n\r\n是否现在下载并更新桌面端？",
                Font = Ui.Font(10f, FontStyle.Regular),
                ForeColor = Ui.Text,
                BackColor = Color.Transparent,
                Location = new Point(24, 58),
                Size = new Size(490, 90),
            };
            var hint = new Label
            {
                Text = "更新会退出当前桌面端，下载完成后自动替换并重新启动。",
                Font = Ui.Font(8.5f, FontStyle.Regular),
                ForeColor = Ui.Dim,
                BackColor = Color.Transparent,
                Location = new Point(24, 150),
                Size = new Size(490, 22),
            };

            var updateButton = new RButton("立即更新")
            {
                Location = new Point(370, 176),
                Size = new Size(146, 36),
            };
            updateButton.Click += delegate
            {
                DialogResult = DialogResult.OK;
                Close();
            };

            var laterButton = new RButton("稍后")
            {
                Location = new Point(254, 176),
                Size = new Size(100, 36),
                Back = Ui.Surface2,
                BackHover = Ui.Border,
                TextColor = Ui.Text,
            };
            laterButton.Click += delegate
            {
                DialogResult = DialogResult.Cancel;
                Close();
            };

            Controls.Add(title);
            Controls.Add(message);
            Controls.Add(hint);
            Controls.Add(updateButton);
            Controls.Add(laterButton);
        }
    }
}
