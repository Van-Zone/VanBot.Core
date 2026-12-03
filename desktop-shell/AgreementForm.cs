using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace VanBotDesktop
{
    // 首次启动协议确认窗口：必须滚动阅读并勾选后才能进入主界面。
    sealed class AgreementForm : Form
    {
        public const string FallbackVersion = "2026-11-21";
        public const string FallbackTitle = "VanBot.Core 使用须知";
        const string FallbackAgreementText = @"VanBot.Core 使用须知

VanBot.Core 是按 GNU Affero General Public License v3.0 发布的机器人框架。本程序不提供任何担保，作者不对使用过程中产生的账号限制、数据丢失或其它损失负责。

一、使用范围
1. 请在遵守所在地法律法规以及所接入平台的服务条款的前提下使用本程序。
2. 不得利用本程序从事赌博、诈骗、传播违法信息、批量骚扰等行为。
3. 本程序只提供框架与接口，插件由使用者自行选择，插件的行为和后果由使用者承担。

二、账号与凭证
1. 登录凭证保存在本机 config.json 与 data 目录，请自行保管，不要上传到公开仓库或发给他人。
2. 平台对自动化行为有自己的判定规则，账号受限的风险由使用者自行承担。

三、第三方代码
1. 从市场安装的适配器和插件属于第三方代码，安装前请阅读源码。
2. 框架提供风险提示，但不做隔离，第三方代码以本程序相同的系统权限运行。

四、协议
本程序按 AGPL-3.0 授权，完整条款见仓库根目录的 LICENSE 文件。继续使用即表示你已阅读并接受上述内容。";

        readonly RichTextBox agreementBox;
        readonly CheckBox agreeCheck;
        readonly RButton acceptButton;

        public AgreementForm()
        {
            string titleText = CurrentTitle;
            Text = titleText;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(780, 640);
            MaximizeBox = false;
            MinimizeBox = false;
            ControlBox = false;
            ShowInTaskbar = true;
            AutoScaleMode = AutoScaleMode.None;
            TopMost = true;

            try
            {
                Theme.LoadFromDisk();
            }
            catch { }

            BackColor = Ui.Bg;
            ForeColor = Ui.Text;

            var title = new Label
            {
                Text = titleText,
                Font = Ui.Font(15f, FontStyle.Bold),
                ForeColor = Ui.Accent,
                BackColor = Color.Transparent,
                Location = new Point(24, 20),
                Size = new Size(730, 32),
            };
            var subtitle = new Label
            {
                Text = "请完整阅读以下条款；勾选“我已阅读并同意”后才能继续。",
                Font = Ui.Font(9f, FontStyle.Regular),
                ForeColor = Ui.Muted,
                BackColor = Color.Transparent,
                Location = new Point(24, 54),
                Size = new Size(730, 22),
            };

            agreementBox = new RichTextBox
            {
                Text = CurrentText,
                ReadOnly = true,
                BorderStyle = BorderStyle.FixedSingle,
                BackColor = Ui.Surface2,
                ForeColor = Ui.Text,
                Font = Ui.Font(9.5f, FontStyle.Regular),
                Location = new Point(24, 84),
                Size = new Size(732, 428),
                ScrollBars = RichTextBoxScrollBars.Vertical,
                DetectUrls = false,
                WordWrap = true,
                HideSelection = true,
                TabStop = true,
            };

            agreeCheck = new CheckBox
            {
                Text = "我已阅读并同意上述协议",
                Font = Ui.Font(9.5f, FontStyle.Regular),
                ForeColor = Ui.Text,
                BackColor = Color.Transparent,
                Location = new Point(24, 526),
                Size = new Size(450, 28),
                Checked = false,
            };
            agreeCheck.CheckedChanged += delegate { acceptButton.Enabled = agreeCheck.Checked; };

            acceptButton = new RButton("同意并继续")
            {
                Location = new Point(644, 520),
                Size = new Size(112, 38),
                Enabled = false,
            };
            acceptButton.Click += delegate
            {
                if (!agreeCheck.Checked) return;
                DialogResult = DialogResult.OK;
                Close();
            };

            var declineButton = new RButton("拒绝并退出")
            {
                Location = new Point(512, 520),
                Size = new Size(120, 38),
                Back = Ui.Surface2,
                BackHover = Ui.Border,
                TextColor = Ui.Text,
            };
            declineButton.Click += delegate
            {
                DialogResult = DialogResult.Cancel;
                Close();
            };

            var hint = new Label
            {
                Text = "点击关闭或“拒绝并退出”将不会启动框架；之后再次打开会重新显示本协议。",
                Font = Ui.Font(8.5f, FontStyle.Regular),
                ForeColor = Ui.Dim,
                BackColor = Color.Transparent,
                Location = new Point(24, 570),
                Size = new Size(732, 22),
            };

            Controls.Add(title);
            Controls.Add(subtitle);
            Controls.Add(agreementBox);
            Controls.Add(agreeCheck);
            Controls.Add(acceptButton);
            Controls.Add(declineButton);
            Controls.Add(hint);
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            Activate();
            agreementBox.Focus();
            agreementBox.SelectionStart = 0;
            agreementBox.SelectionLength = 0;
        }

        public static string CurrentVersion
        {
            get
            {
                return string.IsNullOrEmpty(RemoteAssets.AgreementVersion)
                    ? FallbackVersion : RemoteAssets.AgreementVersion;
            }
        }

        public static string CurrentTitle
        {
            get
            {
                return string.IsNullOrEmpty(RemoteAssets.AgreementTitle)
                    ? FallbackTitle : RemoteAssets.AgreementTitle;
            }
        }

        public static string CurrentText
        {
            get
            {
                return RemoteAssets.HasAgreement ? RemoteAssets.AgreementText : FallbackAgreementText;
            }
        }

        public static string MarkerPath
        {
            get
            {
                return Path.Combine(RemoteAssets.HomeDir, "data", "agreement.json");
            }
        }

        public static string LegacyMarkerPath
        {
            get
            {
                return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "data", "agreement.json");
            }
        }

        static void MigrateLegacyMarker()
        {
            try
            {
                if (File.Exists(MarkerPath) || !File.Exists(LegacyMarkerPath)) return;
                var dir = Path.GetDirectoryName(MarkerPath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                try
                {
                    File.Move(LegacyMarkerPath, MarkerPath);
                }
                catch
                {
                    File.Copy(LegacyMarkerPath, MarkerPath, true);
                    File.Delete(LegacyMarkerPath);
                }
            }
            catch { }
        }

        public static bool IsAccepted()
        {
            try
            {
                MigrateLegacyMarker();
                if (!File.Exists(MarkerPath)) return false;
                var text = File.ReadAllText(MarkerPath, Encoding.UTF8);
                return text.IndexOf("\"version\":\"" + CurrentVersion + "\"", StringComparison.Ordinal) >= 0
                    || text.IndexOf("\"version\": \"" + CurrentVersion + "\"", StringComparison.Ordinal) >= 0;
            }
            catch { return false; }
        }

        public static void MarkAccepted()
        {
            try
            {
                var dir = Path.GetDirectoryName(MarkerPath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                var json = "{\r\n  \"version\": \"" + CurrentVersion + "\",\r\n"
                    + "  \"acceptedAt\": \"" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "\"\r\n}\r\n";
                File.WriteAllText(MarkerPath, json, Encoding.UTF8);
            }
            catch { }
        }
    }
}
