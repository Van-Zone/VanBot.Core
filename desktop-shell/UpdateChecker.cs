// 启动版本检查：远程 config.json 的 version 高于本地版本时询问用户是否更新。
// 更新文件来自远程 desktop/desktopUrl 字段，下载后由 cmd 脚本等待当前进程退出再替换 exe。
using System;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Net;
using System.Text;
using System.Windows.Forms;

namespace VanBotDesktop
{
    public static class UpdateChecker
    {
        public const string BuildVersion = "1.0.1";

        public static string VersionFile
        {
            get
            {
                return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app", "data", "version.txt");
            }
        }

        public static string CurrentVersion
        {
            get
            {
                try
                {
                    if (File.Exists(VersionFile))
                    {
                        string v = File.ReadAllText(VersionFile, Encoding.UTF8).Trim();
                        // 不能因为分发目录里残留了更低的 version.txt，就允许远程旧 exe
                        // 把刚替换的新桌面端又“更新”回去。
                        if (v.Length > 0 && IsNewer(v, BuildVersion)) return v;
                    }
                }
                catch { }
                return BuildVersion;
            }
        }

        // 返回 true 表示已经启动更新脚本，调用方应立即退出当前进程
        public static bool CheckAndPrompt()
        {
            if (Environment.GetEnvironmentVariable("VANBOT_NO_UPDATE") == "1") return false;

            string remote = (RemoteAssets.ManifestVersion ?? "").Trim();
            string local = CurrentVersion;
            if (remote.Length == 0 || !IsNewer(remote, local)) return false;

            if (string.IsNullOrEmpty(RemoteAssets.DesktopUrl))
            {
                Program.Log("update: remote version " + remote + " but desktop url missing");
                return false;
            }

            using (var form = new UpdateForm(local, remote))
            {
                Program.Log("update: prompt " + local + " -> " + remote);
                var result = form.ShowDialog();
                Program.Log("update: prompt result=" + result);
                if (result != DialogResult.OK) return false;
            }

            try
            {
                string downloaded = Download(RemoteAssets.DesktopUrl);
                LaunchUpdater(downloaded, remote);
                Program.Log("update: downloaded " + remote + " and launched updater");
                return true;
            }
            catch (Exception e)
            {
                Program.Log("update: failed " + e.Message);
                MessageBox.Show("更新失败：" + e.Message, "VanBot.Core", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return false;
            }
        }

        static bool IsNewer(string remote, string local)
        {
            Version r, l;
            if (Version.TryParse(remote.TrimStart('v', 'V'), out r)
                && Version.TryParse(local.TrimStart('v', 'V'), out l))
                return r > l;
            return string.Compare(remote, local, StringComparison.OrdinalIgnoreCase) > 0;
        }

        static string Download(string url)
        {
            string dir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app", "data", "update");
            Directory.CreateDirectory(dir);
            string dest = Path.Combine(dir, "VanBotDesktop.new.exe");
            string part = dest + ".part";

            try { ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; } catch { }

            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "GET";
                req.UserAgent = "VanBotDesktop/" + CurrentVersion;
                req.Timeout = 30000;
                req.ReadWriteTimeout = 60000;
                req.AllowAutoRedirect = true;

                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var input = resp.GetResponseStream())
                using (var output = new FileStream(part, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    if (resp.ContentLength > 100L * 1024 * 1024)
                        throw new IOException("更新文件超过 100MB");

                    byte[] buf = new byte[81920];
                    long total = 0;
                    while (true)
                    {
                        int n = input.Read(buf, 0, buf.Length);
                        if (n <= 0) break;
                        total += n;
                        if (total > 100L * 1024 * 1024) throw new IOException("更新文件超过 100MB");
                        output.Write(buf, 0, n);
                    }
                    if (total < 50 * 1024) throw new IOException("更新文件过小，可能不是有效的桌面端程序");
                }

                if (File.Exists(dest)) File.Delete(dest);
                File.Move(part, dest);
                return dest;
            }
            catch
            {
                try { if (File.Exists(part)) File.Delete(part); } catch { }
                throw;
            }
        }

        static void LaunchUpdater(string downloaded, string remoteVersion)
        {
            string target = Path.GetFullPath(Application.ExecutablePath);
            string dir = Path.GetDirectoryName(target);
            string backup = Path.Combine(dir, "VanBotDesktop.old.exe");
            string script = Path.Combine(Path.GetDirectoryName(downloaded), "apply-update.cmd");
            string versionFile = VersionFile;
            string applyLog = Path.Combine(Path.GetDirectoryName(downloaded), "apply.log");

            string cmd = "@echo off\r\n"
                + "setlocal\r\n"
                + ">> \"" + applyLog + "\" echo [%date% %time%] updater start\r\n"
                + ":wait\r\n"
                + "tasklist /FI \"IMAGENAME eq VanBotDesktop.exe\" /NH | find /I \"VanBotDesktop.exe\" >nul\r\n"
                + "if not errorlevel 1 (\r\n"
                + "  ping -n 2 127.0.0.1 >nul\r\n"
                + "  goto wait\r\n"
                + ")\r\n"
                + ">> \"" + applyLog + "\" echo [%date% %time%] app exited, backup\r\n"
                + "copy /Y \"" + target + "\" \"" + backup + "\" >nul\r\n"
                + "if errorlevel 1 (\r\n"
                + "  ping -n 2 127.0.0.1 >nul\r\n"
                + "  copy /Y \"" + target + "\" \"" + backup + "\" >nul\r\n"
                + ")\r\n"
                + "copy /Y \"" + downloaded + "\" \"" + target + "\" >nul\r\n"
                + "if errorlevel 1 (\r\n"
                + "  >> \"" + applyLog + "\" echo [%date% %time%] replace failed\r\n"
                + "  start \"\" \"" + target + "\"\r\n"
                + "  exit /b 1\r\n"
                + ")\r\n"
                + "> \"" + versionFile + "\" echo " + remoteVersion + "\r\n"
                + ">> \"" + applyLog + "\" echo [%date% %time%] replaced, version=" + remoteVersion + "\r\n"
                + "start \"\" \"" + target + "\"\r\n"
                + "del \"" + downloaded + "\" >nul 2>nul\r\n"
                + "del \"%~f0\" >nul 2>nul\r\n";

            File.WriteAllText(script, cmd, Encoding.Default);
            LaunchDetached(script);
            Program.Log("update: updater script launched");
        }

        // 用 WMI 创建进程，让更新脚本脱离当前进程所在的任务对象；
        // 否则桌面端退出时可能把 updater 一起结束，导致只替换了 exe、没写版本、没重启。
        static void LaunchDetached(string script)
        {
            string command = "cmd.exe /c \"\"" + script + "\"\"";

            try
            {
                using (var mc = new ManagementClass("Win32_Process"))
                {
                    var args = mc.GetMethodParameters("Create");
                    args["CommandLine"] = command;
                    var result = mc.InvokeMethod("Create", args, null);
                    object code = result["ReturnValue"];
                    if (code != null && Convert.ToUInt32(code) == 0)
                    {
                        Program.Log("update: updater detached via wmi");
                        return;
                    }
                    Program.Log("update: wmi create returned " + code);
                }
            }
            catch (Exception e)
            {
                Program.Log("update: wmi detach failed " + e.Message);
            }

            // 兜底：交给 shell 启动；正常用户从桌面打开时也能工作
            var psi = new ProcessStartInfo("cmd.exe", "/c \"" + script + "\"");
            psi.UseShellExecute = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            psi.WorkingDirectory = Path.GetDirectoryName(script);
            Process.Start(psi);
        }
    }
}
