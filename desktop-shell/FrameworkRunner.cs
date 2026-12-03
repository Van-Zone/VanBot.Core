// 负责启停框架子进程（node src/index.js），把输出逐行抛给界面。
using System;
using System.Diagnostics;
using System.Text;
using System.Threading;

namespace VanBotDesktop
{
    public class FrameworkRunner
    {
        public event Action<string> OutputLine;
        public event Action<int> Exited;

        Process proc;
        public int Pid { get; private set; }
        public DateTime StartedAt { get; private set; }

        public bool Running
        {
            get { return proc != null && !proc.HasExited; }
        }

        string home = "";

        public void Start(string homeDir)
        {
            if (Running) return;
            home = homeDir;

            var bundled = System.IO.Path.Combine(homeDir, "runtime", "node.exe");
            var tsx = System.IO.Path.Combine(homeDir, "node_modules", "tsx", "dist", "cli.mjs");
            var psi = new ProcessStartInfo();
            psi.FileName = System.IO.File.Exists(bundled) ? bundled : "node";
            psi.Arguments = System.IO.File.Exists(tsx)
                ? "\"node_modules/tsx/dist/cli.mjs\" \"src/index.js\""
                : "src/index.js";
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
            proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
            {
                if (e.Data != null) Emit(e.Data);
            };
            proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
            {
                if (e.Data != null) Emit(e.Data);
            };
            proc.Exited += delegate(object s, EventArgs e)
            {
                int code = -1;
                try { code = proc.ExitCode; } catch { }
                Emit("[exit] 框架进程退出，code=" + code);
                var h = Exited;
                if (h != null) h(code);
            };

            proc.Start();
            Pid = proc.Id;
            StartedAt = DateTime.Now;
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();
        }

        void Emit(string line)
        {
            var h = OutputLine;
            if (h != null) h(line);
        }

        // 结束整棵进程树：框架会拉起子进程，单杀父进程会留孤儿
        public void Stop()
        {
            if (proc != null)
            {
                try
                {
                    if (!proc.HasExited)
                    {
                        var psi = new ProcessStartInfo("taskkill", "/PID " + proc.Id + " /T /F");
                        psi.UseShellExecute = false;
                        psi.CreateNoWindow = true;
                        psi.RedirectStandardOutput = true;
                        psi.RedirectStandardError = true;
                        Process.Start(psi).WaitForExit(4000);
                    }
                }
                catch
                {
                    try { proc.Kill(); } catch { }
                }
                try { proc.WaitForExit(4000); } catch { }
                proc = null;
                Pid = 0;
            }
            // 没有自己启动的句柄时（例如界面重启过、框架是遗留进程）也要能把残留进程收掉，
            // 否则删 DLL 插件时文件一直被占用。
            KillStrays();
        }

        void KillStrays()
        {
            if (string.IsNullOrEmpty(home)) return;
            try
            {
                var q = new System.Management.ManagementObjectSearcher(
                    "SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'node.exe'");
                foreach (System.Management.ManagementObject mo in q.Get())
                {
                    var cmd = Convert.ToString(mo["CommandLine"]);
                    if (cmd == null || cmd.IndexOf(home, StringComparison.OrdinalIgnoreCase) < 0) continue;
                    if (cmd.IndexOf("src/index.js", StringComparison.OrdinalIgnoreCase) < 0) continue;
                    try { Process.GetProcessById(Convert.ToInt32(mo["ProcessId"])).Kill(); } catch { }
                }
            }
            catch { }
        }

        public string UptimeText()
        {
            if (!Running) return "-";
            var span = DateTime.Now - StartedAt;
            if (span.TotalHours >= 1)
                return string.Format("{0:00}:{1:00}:{2:00}", (int)span.TotalHours, span.Minutes, span.Seconds);
            return string.Format("{0:00}:{1:00}", span.Minutes, span.Seconds);
        }
    }
}


