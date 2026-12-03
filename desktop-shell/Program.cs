using System;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace VanBotDesktop
{
    static class Program
    {
        static string logHome = "";

        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.ThreadException += delegate(object s, System.Threading.ThreadExceptionEventArgs e)
            {
                Crash(e.Exception);
            };
            AppDomain.CurrentDomain.UnhandledException += delegate(object s, UnhandledExceptionEventArgs e)
            {
                Crash((Exception)e.ExceptionObject);
            };
            try
            {
                var appDir = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory);
                // 市场地址只读框架目录的 config.json，清掉旧版本写在注册表里的市场值。
                DesktopSettings.CleanupLegacyMarketSettings();
                // 默认使用当前 exe 旁边的 app；只有它缺失或无效时才让用户选目录。
                // 后面的资源缓存、协议标记、日志都按这个目录走。
                var homeDir = EnsureFrameworkHome(appDir);
                if (string.IsNullOrEmpty(homeDir))
                {
                    Log("framework selection cancelled");
                    return;
                }
                logHome = homeDir;
                RemoteAssets.SetHomeDir(homeDir);
                Log("boot");
                Log("framework home: " + homeDir);

                // 协议与图片/视频都从远程资源清单读取，先拉清单
                RemoteAssets.EnsureLoaded();

                // 每次启动检查远程版本；用户同意更新时退出当前进程，由脚本替换并重启
                if (UpdateChecker.CheckAndPrompt()) return;

                // 首启先让用户明确同意协议，再播放开屏视频，最后进入主界面。
                if (!AgreementForm.IsAccepted())
                {
                    using (var agreement = new AgreementForm())
                    {
                        if (agreement.ShowDialog() != DialogResult.OK)
                        {
                            Log("agreement: rejected");
                            return;
                        }
                        AgreementForm.MarkAccepted();
                    }
                }

                // 图片/视频只从远程资源清单加载，清单已在启动时读取并缓存
                if (Environment.GetEnvironmentVariable("VANBOT_NO_SPLASH") != "1" && RemoteAssets.HasOpenScreen)
                {
                    try
                    {
                        using (var splash = new SplashForm())
                            splash.ShowDialog();
                    }
                    catch (Exception e)
                    {
                        Log("splash failed: " + e.Message);
                    }
                }
                else if (!RemoteAssets.HasOpenScreen)
                {
                    Log("splash skipped: no openscreen");
                }

                Log("main ctor");
                var main = new MainForm();
                Log("main ctor done");
                Application.Run(main);
            }
            catch (Exception e)
            {
                Crash(e);
            }
        }

        static string EnsureFrameworkHome(string appDir)
        {
            if (DesktopSettings.HasFrameworkHome(appDir))
                return DesktopSettings.LoadFrameworkHome(appDir);

            while (true)
            {
                using (var dlg = new FolderBrowserDialog())
                {
                    dlg.Description = "未找到默认框架目录：请选择 VanBot.Core 目录（需包含 src/index.js）";
                    dlg.ShowNewFolderButton = false;
                    var fallback = Path.Combine(appDir, "app");
                    dlg.SelectedPath = Directory.Exists(fallback) ? fallback : appDir;
                    if (dlg.ShowDialog() != DialogResult.OK)
                    {
                        MessageBox.Show("必须先选择框架目录，框架才会启动。", "VanBot.Core",
                            MessageBoxButtons.OK, MessageBoxIcon.Information);
                        return "";
                    }

                    var selected = Path.GetFullPath(dlg.SelectedPath);
                    if (!File.Exists(Path.Combine(selected, "src", "index.js")))
                    {
                        MessageBox.Show("所选目录不是有效的框架目录：\n" + selected +
                            "\n\n请选择包含 src/index.js 的目录。", "VanBot.Core",
                            MessageBoxButtons.OK, MessageBoxIcon.Warning);
                        continue;
                    }
                    if (!DesktopSettings.SaveFrameworkHome(appDir, selected))
                    {
                        MessageBox.Show("无法保存框架目录设置，请检查当前用户注册表权限。", "VanBot.Core",
                            MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return "";
                    }
                    return selected;
                }
            }
        }

        internal static void Log(string msg)
        {
            try
            {
                var home = string.IsNullOrEmpty(logHome)
                    ? Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app")
                    : logHome;
                var dir = Path.Combine(home, "data", "logs");
                Directory.CreateDirectory(dir);
                File.AppendAllText(Path.Combine(dir, "boot.txt"),
                    DateTime.Now.ToString("HH:mm:ss.fff") + "  " + msg + "\r\n");
            }
            catch { }
        }

        static void Crash(Exception e)
        {
            try
            {
                var home = string.IsNullOrEmpty(logHome)
                    ? Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app")
                    : logHome;
                var dir = Path.Combine(home, "data", "logs");
                Directory.CreateDirectory(dir);
                var f = Path.Combine(dir, "crash.txt");
                File.AppendAllText(f, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "\r\n" + e + "\r\n\r\n");
            }
            catch { }
            MessageBox.Show(e.Message, "VanBot.Core启动失败");
        }
    }
}



