// 远程资源清单：桌面端图片/视频的来源，地址在 Endpoints.cs 里配置
// 留空则不联网，直接使用内置占位图；配置后缓存到框架目录的 data\assets-cache
// 下载到所选框架目录的 data\assets-cache；请求失败时用上一次成功的缓存。
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;

namespace VanBotDesktop
{
    public static class RemoteAssets
    {
        public const string ManifestUrl = Endpoints.ManifestUrl;
        public const string DefaultDesktopUrl = Endpoints.DesktopUrl;

        sealed class AssetItem
        {
            public string Key;
            public string Url;
            public string LocalPath;
            public string FallbackExt;
            public long MaxBytes;
        }

        static readonly object Gate = new object();
        static readonly Dictionary<string, AssetItem> Items = new Dictionary<string, AssetItem>();
        static bool loaded;
        static string homeDir = "";

        public static string LastError { get; private set; }
        public static string ManifestVersion { get; private set; }
        public static string DesktopUrl { get; private set; }
        public static string AgreementVersion { get; private set; }
        public static string AgreementTitle { get; private set; }
        public static string AgreementText { get; private set; }
        public static bool HasAgreement
        {
            get { return !string.IsNullOrEmpty(AgreementText); }
        }

        // 当前选择的框架目录；缓存、协议标记等运行时数据都放在这里。
        public static string HomeDir
        {
            get
            {
                return string.IsNullOrEmpty(homeDir)
                    ? Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app")
                    : homeDir;
            }
        }

        public static void SetHomeDir(string dir)
        {
            var full = string.IsNullOrEmpty(dir) ? "" : Path.GetFullPath(dir);
            if (string.Equals(homeDir, full, StringComparison.OrdinalIgnoreCase)) return;
            homeDir = full;
            loaded = false;
            Items.Clear();
        }

        public static string CacheDir
        {
            get
            {
                return Path.Combine(HomeDir, "data", "assets-cache");
            }
        }

        public static string CacheManifestPath
        {
            get { return Path.Combine(CacheDir, "manifest.json"); }
        }

        public static string ReadyPath
        {
            get { return Path.Combine(CacheDir, "ready.json"); }
        }

        public static void EnsureLoaded()
        {
            if (ManifestUrl.Length == 0)
            {
                // 没配置资源清单：不联网，界面用内置占位图
                loaded = true;
                LastError = "未配置资源清单";
                return;
            }
            lock (Gate)
            {
                if (loaded) return;
                loaded = true;
                try
                {
                    Load();
                }
                catch (Exception e)
                {
                    LastError = e.Message;
                    Program.Log("assets: failed " + e.Message);
                }
            }
        }

        public static string Url(string key)
        {
            AssetItem item;
            if (Items.TryGetValue(key, out item)) return item.Url;
            return null;
        }

        public static string LocalPath(string key)
        {
            AssetItem item;
            if (!Items.TryGetValue(key, out item)) return null;
            if (string.IsNullOrEmpty(item.LocalPath)) return null;
            return File.Exists(item.LocalPath) ? item.LocalPath : null;
        }

        public static bool Has(string key)
        {
            AssetItem item;
            return Items.TryGetValue(key, out item) && !string.IsNullOrEmpty(item.Url);
        }

        public static bool HasOpenScreen
        {
            get { return Has("openscreen"); }
        }

        // 本地缓存优先；没有缓存时直接给远程地址，交给浏览器播放
        public static string OpenScreenSource
        {
            get
            {
                AssetItem item;
                if (!Items.TryGetValue("openscreen", out item)) return null;
                if (!string.IsNullOrEmpty(item.LocalPath) && File.Exists(item.LocalPath))
                    return item.LocalPath;
                return item.Url;
            }
        }

        static void Load()
        {
            if (ManifestUrl.Length == 0) { LastError = "未配置资源清单"; return; }
            Directory.CreateDirectory(CacheDir);
            try { ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; } catch { }

            // 资源只在第一次成功下载后锁定；之后每次只拉清单（用于协议更新），资源直接用本地缓存。
            bool localReady = File.Exists(ReadyPath);
            string text = null;
            string baseUrl = ManifestUrl;
            bool fromCache = false;

            try
            {
                using (var resp = Request(ManifestUrl, 1024 * 1024, 8000, 12000))
                {
                    baseUrl = resp.ResponseUri.AbsoluteUri;
                    text = ReadText(resp);
                }
                File.WriteAllText(CacheManifestPath, text, Encoding.UTF8);
                Program.Log("assets: manifest ok " + text.Length + " bytes");
            }
            catch (Exception e)
            {
                LastError = "资源清单请求失败: " + e.Message;
                Program.Log("assets: manifest failed " + e.Message);
                if (File.Exists(CacheManifestPath))
                {
                    try
                    {
                        text = File.ReadAllText(CacheManifestPath, Encoding.UTF8);
                        fromCache = true;
                        Program.Log("assets: manifest cache used");
                    }
                    catch { }
                }
            }

            if (string.IsNullOrEmpty(text))
            {
                LastError = LastError ?? "资源清单为空";
                return;
            }

            object parsed;
            try
            {
                parsed = MiniJson.Parse(text);
            }
            catch (Exception e)
            {
                LastError = "资源清单 JSON 解析失败: " + e.Message;
                return;
            }

            var root = MiniJson.AsMap(parsed);
            if (root.Count == 0)
            {
                LastError = "资源清单不是有效的 JSON 对象";
                return;
            }

            RegisterAssets(root, baseUrl, localReady);

            foreach (var item in Items.Values)
            {
                if (string.IsNullOrEmpty(item.Url)) continue;
                EnsureFile(item, fromCache, localReady);
            }

            if (CoreReady())
            {
                WriteReady();
                LastError = null;
            }
            else
            {
                TryDelete(ReadyPath);
                if (LastError == null)
                    LastError = "资源缓存不完整，下次启动会重试下载";
            }

            Program.Log("assets: ready version=" + ManifestVersion
                + " localReady=" + localReady
                + " logo=" + (LocalPath("logo") != null)
                + " header=" + (LocalPath("header") != null)
                + " sidebar=" + (LocalPath("sidebar") != null)
                + " openscreen=" + (LocalPath("openscreen") != null)
                + " icon=" + (LocalPath("icon") != null));
        }

        static void RegisterAssets(Dictionary<string, object> root, string baseUrl, bool localReady)
        {
            Items.Clear();
            ManifestVersion = MiniJson.Str(root, "version", "");
            ParseAgreement(root);
            var assets = root.ContainsKey("assets") ? MiniJson.AsMap(root["assets"]) : root;

            string desktopRaw = Pick(assets, root, "desktopUrl");
            if (string.IsNullOrEmpty(desktopRaw)) desktopRaw = Pick(assets, root, "desktop");
            if (string.IsNullOrEmpty(desktopRaw)) desktopRaw = Pick(assets, root, "updateUrl");
            DesktopUrl = Resolve(baseUrl, desktopRaw);
            if (string.IsNullOrEmpty(DesktopUrl)) DesktopUrl = DefaultDesktopUrl;

            Add("logo", Pick(assets, root, "logo"), ".png", 20L * 1024 * 1024, baseUrl);
            Add("header", Pick(assets, root, "header"), ".png", 20L * 1024 * 1024, baseUrl);
            Add("sidebar", Pick(assets, root, "sidebar"), ".png", 20L * 1024 * 1024, baseUrl);
            Add("openscreen", Pick(assets, root, "openscreen"), ".mp4", 200L * 1024 * 1024, baseUrl);
            Add("icon", Pick(assets, root, "icon"), ".ico", 5L * 1024 * 1024, baseUrl);

            foreach (var item in Items.Values)
            {
                if (localReady)
                {
                    string cached = FindCached(item.Key);
                    if (!string.IsNullOrEmpty(cached)) item.LocalPath = cached;
                }
                if (string.IsNullOrEmpty(item.LocalPath))
                    item.LocalPath = Path.Combine(CacheDir, item.Key + ExtFor(item.Url, item.FallbackExt));
            }
        }

        static bool CoreReady()
        {
            return LocalPath("logo") != null
                && LocalPath("header") != null
                && LocalPath("sidebar") != null
                && LocalPath("openscreen") != null;
        }

        static string FindCached(string key)
        {
            string[] exts = { ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".ico", ".mp4" };
            for (int i = 0; i < exts.Length; i++)
            {
                string f = Path.Combine(CacheDir, key + exts[i]);
                if (File.Exists(f)) return f;
            }
            return null;
        }

        static void WriteReady()
        {
            try
            {
                if (File.Exists(ReadyPath)) return;
                string json = "{\r\n  \"readyAt\": \"" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "\"\r\n}\r\n";
                File.WriteAllText(ReadyPath, json, Encoding.UTF8);
                Program.Log("assets: local cache locked");
            }
            catch { }
        }

        static void TryDelete(string path)
        {
            try { if (File.Exists(path)) File.Delete(path); } catch { }
        }

        static void ParseAgreement(Dictionary<string, object> root)
        {
            AgreementVersion = MiniJson.Str(root, "agreementVersion", "");
            AgreementTitle = MiniJson.Str(root, "agreementTitle", "");
            AgreementText = MiniJson.Str(root, "agreementText", null);

            object raw;
            if (root.TryGetValue("agreement", out raw) && raw != null)
            {
                if (raw is string)
                {
                    AgreementText = (string)raw;
                    if (string.IsNullOrEmpty(AgreementVersion))
                        AgreementVersion = MiniJson.Str(root, "version", "");
                }
                else
                {
                    var m = MiniJson.AsMap(raw);
                    string text = MiniJson.Str(m, "text", null);
                    if (string.IsNullOrEmpty(text)) text = MiniJson.Str(m, "content", null);
                    if (!string.IsNullOrEmpty(text)) AgreementText = text;

                    string ver = MiniJson.Str(m, "version", "");
                    if (!string.IsNullOrEmpty(ver)) AgreementVersion = ver;

                    string title = MiniJson.Str(m, "title", "");
                    if (!string.IsNullOrEmpty(title)) AgreementTitle = title;
                }
            }

            if (string.IsNullOrEmpty(AgreementVersion))
                AgreementVersion = ManifestVersion;
            if (string.IsNullOrEmpty(AgreementTitle))
                AgreementTitle = "VanBot.Core 用户协议";

            if (HasAgreement)
                Program.Log("assets: agreement loaded version=" + AgreementVersion + " chars=" + AgreementText.Length);
        }

        static void Add(string key, string raw, string fallbackExt, long maxBytes, string baseUrl)
        {
            if (string.IsNullOrEmpty(raw)) return;
            string url = Resolve(baseUrl, raw);
            if (string.IsNullOrEmpty(url)) return;

            var item = new AssetItem
            {
                Key = key,
                Url = url,
                FallbackExt = fallbackExt,
                MaxBytes = maxBytes,
            };
            Items[key] = item;
        }

        static string Pick(Dictionary<string, object> assets, Dictionary<string, object> root, string key)
        {
            string v = MiniJson.Str(assets, key, null);
            if (!string.IsNullOrEmpty(v)) return v;
            return MiniJson.Str(root, key, null);
        }

        static string Resolve(string baseUrl, string raw)
        {
            try
            {
                var uri = new Uri(raw, UriKind.RelativeOrAbsolute);
                if (uri.IsAbsoluteUri)
                {
                    if (uri.Scheme != "http" && uri.Scheme != "https") return null;
                    return uri.AbsoluteUri;
                }
                return new Uri(new Uri(baseUrl), uri).AbsoluteUri;
            }
            catch
            {
                return null;
            }
        }

        static string ExtFor(string url, string fallback)
        {
            try
            {
                string path = new Uri(url).AbsolutePath;
                string ext = Path.GetExtension(path).ToLowerInvariant();
                if (ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".webp"
                    || ext == ".gif" || ext == ".bmp" || ext == ".ico" || ext == ".mp4")
                    return ext;
            }
            catch { }
            return fallback;
        }

        static void EnsureFile(AssetItem item, bool fromCache, bool localReady)
        {
            if (string.IsNullOrEmpty(item.LocalPath))
                item.LocalPath = Path.Combine(CacheDir, item.Key + ExtFor(item.Url, item.FallbackExt));

            // 已经完成首次下载：资源只用本地缓存，不再因为清单版本变化而重下
            if (localReady && File.Exists(item.LocalPath)) return;

            string meta = item.LocalPath + ".src";
            bool cached = File.Exists(item.LocalPath);
            bool fresh = false;
            try
            {
                fresh = cached && File.Exists(meta)
                    && File.ReadAllText(meta, Encoding.UTF8) == item.Url + "\n" + ManifestVersion;
            }
            catch { }

            if (fresh) return;

            // 清单本身就是缓存时，不再为了刷新而立刻重下；有文件就用
            if (fromCache && cached) return;

            try
            {
                Download(item.Url, item.LocalPath, item.MaxBytes);
                File.WriteAllText(meta, item.Url + "\n" + ManifestVersion, Encoding.UTF8);
                Program.Log("assets: downloaded " + item.Key + " -> " + Path.GetFileName(item.LocalPath));
            }
            catch (Exception e)
            {
                if (cached)
                {
                    Program.Log("assets: download failed, cache kept " + item.Key + " " + e.Message);
                }
                else
                {
                    Program.Log("assets: download failed " + item.Key + " " + e.Message);
                    LastError = "资源下载失败(" + item.Key + "): " + e.Message;
                }
            }
        }

        static void Download(string url, string dest, long maxBytes)
        {
            string part = dest + ".part";
            try
            {
                using (var resp = Request(url, maxBytes, 10000, 30000))
                using (var input = resp.GetResponseStream())
                using (var output = new FileStream(part, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    byte[] buf = new byte[81920];
                    long total = 0;
                    while (true)
                    {
                        int n = input.Read(buf, 0, buf.Length);
                        if (n <= 0) break;
                        total += n;
                        if (total > maxBytes) throw new IOException("文件超过大小限制");
                        output.Write(buf, 0, n);
                    }
                    if (total <= 0) throw new IOException("文件为空");
                }
                if (File.Exists(dest)) File.Delete(dest);
                File.Move(part, dest);
            }
            catch
            {
                try { if (File.Exists(part)) File.Delete(part); } catch { }
                throw;
            }
        }

        static HttpWebResponse Request(string url, long maxBytes, int timeoutMs, int readTimeoutMs)
        {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "GET";
            req.UserAgent = "VanBotDesktop/1.0";
            req.Timeout = timeoutMs;
            req.ReadWriteTimeout = readTimeoutMs;
            req.AllowAutoRedirect = true;
            var resp = (HttpWebResponse)req.GetResponse();
            long len = resp.ContentLength;
            if (len > maxBytes)
            {
                resp.Close();
                throw new IOException("文件超过大小限制");
            }
            return resp;
        }

        static string ReadText(HttpWebResponse resp)
        {
            using (var stream = resp.GetResponseStream())
            using (var reader = new StreamReader(stream, Encoding.UTF8))
            {
                return reader.ReadToEnd();
            }
        }
    }
}
