using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace VanBotDesktop
{
    // 启动前的开屏动画：与主窗口同尺寸播放 openscreen.mp4，播完/出错后进入主界面
    sealed class SplashForm : Form
    {
        readonly WebBrowser web;
        readonly Timer poll;
        readonly Timer limit;
        readonly Timer navWatch;
        string targetUrl;
        bool navigationStarted;
        bool documentDone;
        bool sawPlayback;
        int playTicks;
        bool finished;

        public SplashForm()
        {
            Text = "VanBot.Core";
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(960, 620);
            BackColor = Color.Black;
            ShowInTaskbar = false;
            TopMost = true;
            KeyPreview = true;

            poll = new Timer { Interval = 300 };
            poll.Tick += delegate
            {
                playTicks++;
                bool playing = false;
                try
                {
                    if (web.Document == null) return;
                    var ended = web.Document.InvokeScript("isEnded");
                    if (ended != null && Convert.ToBoolean(ended))
                    {
                        Program.Log("splash: ended or video error");
                        Finish();
                        return;
                    }
                    var p = web.Document.InvokeScript("isPlaying");
                    playing = p != null && Convert.ToBoolean(p);
                }
                catch { }

                if (playing)
                {
                    sawPlayback = true;
                    return;
                }

                // 3 秒（10 个 tick）还没有任何播放进度，就不要继续黑屏，
                // 直接跳过开屏，进入主界面。
                if (!sawPlayback && playTicks >= 10)
                {
                    Program.Log("splash: video not playing, skip");
                    Finish();
                }
            };
            limit = new Timer { Interval = 9000 };
            limit.Tick += delegate { Finish(); };
            navWatch = new Timer { Interval = 5000 };
            navWatch.Tick += delegate
            {
                if (documentDone) return;
                Program.Log("splash: document timeout, skip");
                Finish();
            };

            web = new WebBrowser
            {
                Dock = DockStyle.Fill,
                ScrollBarsEnabled = false,
                IsWebBrowserContextMenuEnabled = false,
                WebBrowserShortcutsEnabled = false,
                ScriptErrorsSuppressed = true,
                AllowNavigation = true,
                Visible = false,
            };
            Controls.Add(web);
            web.Navigating += delegate(object s, WebBrowserNavigatingEventArgs e)
            {
                string url = e.Url == null ? "(null)" : e.Url.AbsoluteUri;
                Program.Log("splash: navigating " + url);
                if (targetUrl != null && SameUrl(url, targetUrl)) navigationStarted = true;
            };
            web.DocumentCompleted += delegate(object s, WebBrowserDocumentCompletedEventArgs e)
            {
                string url = e.Url == null ? "(null)" : e.Url.AbsoluteUri;
                Program.Log("splash: document completed " + url);
                // 只处理我们主动加载的那一次导航；初始 about:blank 不处理。
                if (!navigationStarted && (targetUrl == null || !SameUrl(url, targetUrl))) return;
                documentDone = true;
                navWatch.Stop();

                // 页面没被 IE 换成错误页时必须还能找到视频节点，否则直接关掉开屏，
                // 不让“已取消网页导航/无法显示此页”这类 IE 错误页露出来。
                bool hasVideo = false;
                try { hasVideo = web.Document != null && web.Document.GetElementById("v") != null; }
                catch { }
                if (!hasVideo)
                {
                    Program.Log("splash: unexpected document, close");
                    Finish();
                    return;
                }

                web.Visible = true;
                try
                {
                    web.Document.InvokeScript("eval", new object[] { "var v=document.getElementById('v');if(v){v.play();}" });
                }
                catch { }
                // 点击开屏直接关掉，不再跳 about:blank，
                // 避免 WebBrowser 取消导航后显示 IE 的“已取消网页导航”错误页。
                try
                {
                    web.Document.Click += delegate { Finish(); };
                }
                catch { }
                playTicks = 0;
                sawPlayback = false;
                poll.Start();
            };

            targetUrl = WriteHtml();
            Program.Log("splash: target " + (targetUrl ?? "(null)"));
            if (string.IsNullOrEmpty(targetUrl)) Program.Log("splash: no target html");

            KeyDown += delegate(object s, KeyEventArgs e) { if (e.KeyCode == Keys.Escape) Finish(); };
        }

        static bool SameUrl(string a, string b)
        {
            if (a == null || b == null) return false;
            try
            {
                return string.Equals(Uri.UnescapeDataString(a), Uri.UnescapeDataString(b),
                    StringComparison.OrdinalIgnoreCase);
            }
            catch
            {
                return string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
            }
        }

        // IE 的 WebBrowser 会把已经 percent-encode 的 UTF-8 再编码一次，
        // 路径里有中文就会变成 %C3%A6...。所以这里只转义空格等 ASCII 字符，
        // 中文保持原文，让 IE 自己按当前代码页处理。
        static string FileUri(string path)
        {
            string p = path.Replace('\\', '/');
            p = p.Replace("%", "%25")
                .Replace(" ", "%20")
                .Replace("#", "%23")
                .Replace("?", "%3F");
            return "file:///" + p;
        }

        string WriteHtml()
        {
            string src = RemoteAssets.OpenScreenSource;
            if (string.IsNullOrEmpty(src))
            {
                Program.Log("splash: no openscreen source");
                return null;
            }
            // 本地缓存转成 file:///；这里保留中文原文，不要先 percent-encode。
            // IE WebBrowser 会把已经编码的 UTF-8 再编码一次，路径里有中文就会
            // 变成 %C3%A6... 打不开，最终黑屏或显示“已取消网页导航”。
            try
            {
                if (!src.StartsWith("http://") && !src.StartsWith("https://") && !src.StartsWith("file://"))
                    src = FileUri(src);
            }
            catch { }

            string htmlSrc = src.Replace("&", "&amp;").Replace("\"", "&quot;");
            string html = "<!doctype html><html><head><meta charset=\"utf-8\">"
                + "<meta http-equiv=\"X-UA-Compatible\" content=\"IE=11\">"
                + "<style>"
                + "html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden}"
                + "#v{position:absolute;left:0;right:0;top:50%;width:100%;height:auto;"
                + "transform:translateY(-50%);-ms-transform:translateY(-50%);background:#000}"
                + "</style></head><body>"
                + "<video id=\"v\" autoplay preload=\"auto\" src=\"" + htmlSrc + "\"></video>"
                + "<script>function isEnded(){var v=document.getElementById('v');"
                + "return !v?false:!!(v.ended||v.error);}"
                + "function isPlaying(){var v=document.getElementById('v');"
                + "return !!v&&!v.error&&!v.ended&&v.currentTime>0.05;}"
                + "</script></body></html>";

            string dir = RemoteAssets.CacheDir;
            try { Directory.CreateDirectory(dir); }
            catch { dir = Path.GetTempPath(); }

            string file = Path.Combine(dir, "openscreen.html");
            try { File.WriteAllText(file, html, Encoding.UTF8); }
            catch
            {
                file = Path.Combine(Path.GetTempPath(), "vanbot-openscreen.html");
                File.WriteAllText(file, html, Encoding.UTF8);
            }
            Program.Log("splash: html file " + file);
            // 同样不要用 new Uri(file).AbsoluteUri：那会把中文转成 %XX，
            // WebBrowser 再编码一次就变成错误路径。直接把原始路径拼成 file:///。
            return FileUri(file);
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            Program.Log("splash: shown " + Left + "," + Top + " " + Width + "x" + Height);
            Activate();
            limit.Start();
            navWatch.Start();

            // 等窗口和 WebBrowser 的句柄都创建好再导航，避免部分机器上
            // 在构造期间导航被 IE 内核取消，直接显示“已取消网页导航”。
            if (finished) return;
            if (string.IsNullOrEmpty(targetUrl))
            {
                Finish();
                return;
            }
            BeginInvoke(new MethodInvoker(delegate
            {
                if (finished) return;
                try
                {
                    // 用 string 重载导航，保持 file:/// 里的中文原文，
                    // 避免 new Uri(...) 先编码、IE 再编码一次。
                    web.Navigate(targetUrl);
                }
                catch
                {
                    Finish();
                }
            }));
        }

        void Finish()
        {
            if (finished) return;
            finished = true;
            poll.Stop();
            limit.Stop();
            navWatch.Stop();
            // 不再调用 web.Stop()：如果此时页面正在导航，Stop 会取消导航，
            // 某些机器上 IE 内核会因此显示“已取消网页导航”错误页。
            Close();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            poll.Stop();
            limit.Stop();
            navWatch.Stop();
            base.OnFormClosing(e);
        }
    }
}
