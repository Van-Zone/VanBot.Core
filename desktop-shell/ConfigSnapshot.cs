// 读框架配置，做成界面能直接用的快照。只读，绝不写框架文件。
using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;

namespace VanBotDesktop
{
    public class BotInfo
    {
        public string Id = "";
        public string Type = "";
        public bool Enabled;
        public string SelfId = ""; // 协议侧自身标识（如 QQ 的 appId）
        public string Aiqq = "";   // 桥里用的数字机器人号
        public Dictionary<string, object> Fields = new Dictionary<string, object>(); // config 里这个账号的原始字段
    }

    public class PluginInfo
    {
        public string Name = "";
        public string Kind = ""; // plugin / legacy / dev / mc / xlz
        public string File = ""; // 插件入口文件（DLL / js / ts），插件设置用
        public bool Enabled;
        // mc DLL 专用：宿主开关 与 DLL 自己的开关 分开记，列表上能区分「宿主没开」和「这个 DLL 没开」
        public bool HostOn = true;
        public bool SelfEnabled = true;
    }

    public class ConfigSnapshot
    {
        public List<BotInfo> Bots = new List<BotInfo>();
        public List<PluginInfo> Plugins = new List<PluginInfo>();
        public int EnabledBots;
        public string NodeVersion = "";

        public static ConfigSnapshot Load(string frameworkDir, string idmapDir)
        {
            var snap = new ConfigSnapshot();
            LoadBots(snap, frameworkDir, idmapDir);
            LoadPlugins(snap, frameworkDir);
            return snap;
        }

        // 桌面端只展示运行中的 selfId，号码按桥接规则生成。
        public static string BuildAiqq(string selfId, string botId, string idmapDir)
        {
            if (string.IsNullOrEmpty(selfId)) return "";
            // 纯数字 selfId 本身就是可用的机器人号，和桥里一样不转换
            if (Regex.IsMatch(selfId, @"^-?\d+$")) return selfId;
            var v = ReadAiqq(idmapDir, botId, selfId);
            return v.Length > 0 ? v : HashToNumber("u:" + selfId);
        }

        // 桥里的数字机器人号：idmap.json 新格式按 AIQQ 分组；旧格式 bots[botId] 仍兼容
        static string ReadAiqq(string idmapDir, string botId, string selfId)
        {
            try
            {
                var idmap = Path.Combine(idmapDir, "idmap.json");
                if (File.Exists(idmap))
                {
                    var root = MiniJson.AsMap(MiniJson.Parse(File.ReadAllText(idmap)));
                    var bots = MiniJson.AsMap(root.ContainsKey("bots") ? root["bots"] : null);

                    // 旧格式：bots[botId] = { aiqq, entries }
                    var oldOne = MiniJson.AsMap(bots.ContainsKey(botId) ? bots[botId] : null);
                    var oldAiqq = MiniJson.Str(oldOne, "aiqq", "");
                    if (oldAiqq.Length > 0) return oldAiqq;

                    // 新格式：bots[AIQQ] = { entries }，优先按 selfId / 哈希号直接命中
                    if (selfId.Length > 0)
                    {
                        if (bots.ContainsKey(selfId)) return selfId;
                        var hash = HashToNumber("u:" + selfId);
                        if (bots.ContainsKey(hash)) return hash;

                        // 非纯数字但授权号与 selfId 哈希不完全相同时，用插件 config.ini 的 AIQQ 兜底
                        var pluginAiqq = ReadPluginAiqq(idmapDir);
                        if (pluginAiqq.Length > 0) return pluginAiqq;
                    }
                }

                // 兼容旧版单账号 state.json
                var f = Path.Combine(idmapDir, "state.json");
                if (File.Exists(f))
                {
                    var m = MiniJson.AsMap(MiniJson.Parse(File.ReadAllText(f)));
                    var v = MiniJson.Str(m, "aiqq", "");
                    if (v.Length > 0) return v;
                }
                // 多个 DLL 时数据在插件子目录
                var sub = idmapDir;
                if (Directory.Exists(sub))
                {
                    foreach (var d in Directory.GetDirectories(sub))
                    {
                        var sf = Path.Combine(d, "state.json");
                        if (!File.Exists(sf)) continue;
                        var m2 = MiniJson.AsMap(MiniJson.Parse(File.ReadAllText(sf)));
                        var v2 = MiniJson.Str(m2, "aiqq", "");
                        if (v2.Length > 0) return v2;
                    }
                }
            }
            catch { }
            return "";
        }

        static string ReadPluginAiqq(string idmapDir)
        {
            try
            {
                var baseDir = Path.Combine(idmapDir, "插件数据");
                if (!Directory.Exists(baseDir)) return "";
                foreach (var dir in Directory.GetDirectories(baseDir))
                {
                    var ini = Path.Combine(dir, "config.ini");
                    if (!File.Exists(ini)) continue;
                    var m = Regex.Match(File.ReadAllText(ini), @"^\s*AIQQ\s*=\s*(\d+)", RegexOptions.Multiline);
                    if (m.Success) return m.Groups[1].Value;
                }
            }
            catch { }
            return "";
        }

        // 与框架生成数字编号的规则保持一致：FNV-1a 64 → 取低 52 位
        static string HashToNumber(string text)
        {
            ulong h = 0xcbf29ce484222325UL;
            ulong prime = 0x100000001b3UL;
            foreach (char c in text)
            {
                h = unchecked(h ^ (ulong)c);
                h = unchecked(h * prime);
            }
            ulong n = h & 0xfffffffffffffUL;
            if (n < 100000000UL) n += 100000000UL;
            return n.ToString();
        }

        static string SelfIdOf(Dictionary<string, object> m, string type, string botId)
        {
            string v = MiniJson.Str(m, "selfId", "");
            if (v.Length > 0) return v;
            if (type == "qq") return MiniJson.Str(m, "appId", "");
            if (type == "sandbox" || type == "onebot11" || type == "milky" || type == "satori") return botId;
            v = MiniJson.Str(m, "qq", "");
            if (v.Length > 0) return v;
            return "";
        }

        // 适配器运行后会把自己的账号标识落地，这里补读一次：data/<type>/<botId>.json 或最新日志
        static string LookupSelfId(string frameworkDir, string type, string botId, Dictionary<string, object> cfg)
        {
            string[] keys = new string[] { "selfId", "selfUid", "self_id", "selfMid", "mid", "uid" };
            try
            {
                var f = Path.Combine(frameworkDir, "data", type, botId + ".json");
                if (File.Exists(f))
                {
                    var m = MiniJson.AsMap(MiniJson.Parse(File.ReadAllText(f)));
                    foreach (string k in keys)
                    {
                        var v = MiniJson.Str(m, k, "");
                        if (v.Length > 0) return v;
                    }
                }
            }
            catch { }


            // 适配器启动日志里会打印 self=... / mid=...
            try
            {
                var dir = Path.GetFullPath(Path.Combine(frameworkDir, "data", "logs"));
                if (Directory.Exists(dir))
                {
                    var files = Directory.GetFiles(dir, "desktop-*.log");
                    Array.Sort(files);
                    if (files.Length > 0)
                    {
                        var lines = new List<string>();
                        using (var fs = new FileStream(files[files.Length - 1], FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                        using (var sr = new StreamReader(fs))
                        {
                            string ln;
                            while ((ln = sr.ReadLine()) != null) lines.Add(ln);
                        }
                        for (int i = lines.Count - 1; i >= 0 && i >= lines.Count - 400; i--)
                        {
                            string ln = lines[i];
                            // 适配器日志里的标签可能是类型名，也可能是 botId。
                            if (ln.IndexOf("[" + type + "]") < 0 && ln.IndexOf("[" + botId + "]") < 0) continue;
                            var mm = Regex.Match(ln, "\\bself=([^\\s，,）)]+)");
                            if (!mm.Success) mm = Regex.Match(ln, "\\bselfId\\s*[=:：]\\s*([^\\s，,）)]+)");
                            if (!mm.Success) mm = Regex.Match(ln, "\\bmid=(\\d+)");
                            if (!mm.Success) mm = Regex.Match(ln, "\\buid\\s*[=:：]\\s*([^\\s，,）)]+)");
                            if (!mm.Success) mm = Regex.Match(ln, "\\buin\\s*[=:：]\\s*([^\\s，,）)]+)");
                            if (mm.Success && mm.Groups[1].Value.Length > 0 && mm.Groups[1].Value != "未知")
                                return mm.Groups[1].Value;
                        }
                    }
                }
            }
            catch { }
            return "";
        }

        static void LoadBots(ConfigSnapshot snap, string frameworkDir, string idmapDir)
        {
            var configPath = Path.Combine(frameworkDir, "config.json");
            try
            {
                if (!File.Exists(configPath)) return;
                var root = MiniJson.AsMap(MiniJson.Parse(File.ReadAllText(configPath)));
                object botsObj;
                if (!root.TryGetValue("bots", out botsObj)) return;
                foreach (var item in MiniJson.AsList(botsObj))
                {
                    var m = MiniJson.AsMap(item);
                    var b = new BotInfo();
                    b.Id = MiniJson.Str(m, "botId", "");
                    b.Type = MiniJson.Str(m, "type", "");
                    b.Enabled = MiniJson.Bool(m, "enable", true);
                    if (b.Id.Length == 0) continue;
                    b.Fields = m;
                    b.SelfId = SelfIdOf(m, b.Type, b.Id);
                    if (b.SelfId.Length == 0) b.SelfId = LookupSelfId(frameworkDir, b.Type, b.Id, m);
                    // 没有 selfId 就不编造转换号，避免出现「没登录却有号码」的假数据
                    if (b.SelfId.Length > 0)
                    {
                        b.Aiqq = BuildAiqq(b.SelfId, b.Id, idmapDir);
                    }
                    snap.Bots.Add(b);
                    if (b.Enabled) snap.EnabledBots++;
                }
            }
            catch { /* 配置坏了不炸界面 */ }
        }

        static void LoadPlugins(ConfigSnapshot snap, string frameworkDir)
        {
            var pluginDir = Path.Combine(frameworkDir, "plugin", "ts");
            var enabled = new Dictionary<string, bool>();
            try
            {
                var root = MiniJson.AsMap(MiniJson.Parse(File.ReadAllText(Path.Combine(frameworkDir, "config.json"))));
                object pluginsObj;
                if (root.TryGetValue("plugins", out pluginsObj))
                {
                    foreach (var kv in MiniJson.AsMap(pluginsObj))
                        enabled[kv.Key] = MiniJson.Bool(MiniJson.AsMap(kv.Value), "enable", false);
                }
            }
            catch { }

            try
            {
                if (Directory.Exists(pluginDir))
                {
                    foreach (var f in Directory.GetFiles(pluginDir))
                    {
                        var ext = Path.GetExtension(f).ToLowerInvariant();
                        if (ext != ".js" && ext != ".mjs" && ext != ".ts") continue;
                        var name = Path.GetFileNameWithoutExtension(f);
                        snap.Plugins.Add(new PluginInfo { Name = name, Kind = "plugin", File = f, Enabled = enabled.ContainsKey(name) && enabled[name] });
                    }
                }
            }
            catch { }


            // plugin\ 根目录下直接放的 .js/.ts（旧格式：老版本框架把插件丢在 plugin 根下）。
            // 框架本身也做兼容加载，桌面端必须跟着列出来，否则「插件在跑、列表里没有」。
            try
            {
                var legacyRoot = Path.Combine(frameworkDir, "plugin");
                if (Directory.Exists(legacyRoot))
                {
                    foreach (var f in Directory.GetFiles(legacyRoot))
                    {
                        var ext = Path.GetExtension(f).ToLowerInvariant();
                        // 与框架的加载规则一致：只认 .js / .ts
                        if (ext != ".js" && ext != ".ts") continue;
                        var name = Path.GetFileNameWithoutExtension(f);
                        // 下划线开头是禁用的草稿文件，框架不加载，这里也不列
                        if (name.StartsWith("_", StringComparison.Ordinal)) continue;
                        var exists = false;
                        foreach (var p in snap.Plugins)
                        {
                            if (string.Equals(p.Name, name, StringComparison.OrdinalIgnoreCase))
                            {
                                exists = true;
                                break;
                            }
                        }
                        if (exists) continue;
                        snap.Plugins.Add(new PluginInfo
                        {
                            Name = name,
                            Kind = "legacy",
                            File = f,
                            Enabled = enabled.ContainsKey(name) && enabled[name],
                        });
                    }
                }
            }
            catch { }


            // plugin\dev 下的自写插件（每个插件一个文件夹，入口 index.ts / index.js）
            try
            {
                var devDir = Path.Combine(frameworkDir, "plugin", "dev");
                if (Directory.Exists(devDir))
                {
                    foreach (var dir in Directory.GetDirectories(devDir))
                    {
                        var name = Path.GetFileName(dir);
                        var entry = Path.Combine(dir, "index.ts");
                        if (!File.Exists(entry)) entry = Path.Combine(dir, "index.js");
                        if (!File.Exists(entry)) continue;
                        // 同名时用户开发区优先：把已有市场行改成 dev，避免列表出现两行
                        var exists = false;
                        foreach (var p in snap.Plugins)
                        {
                            if (string.Equals(p.Name, name, StringComparison.OrdinalIgnoreCase))
                            {
                                p.Kind = "dev";
                                p.File = entry;
                                exists = true;
                                break;
                            }
                        }
                        if (!exists)
                        {
                            snap.Plugins.Add(new PluginInfo
                            {
                                Name = name,
                                Kind = "dev",
                                File = entry,
                                Enabled = enabled.ContainsKey(name) && enabled[name],
                            });
                        }
                    }
                }
            }
            catch { }



            // plugin\txt 下的手机框架词库 .txt（txt_host 统一挂载，每个词库在 config.plugins 里各有开关）
            try
            {
                var txtDir = Path.Combine(frameworkDir, "plugin", "txt");
                var hostOnTxt = enabled.ContainsKey("txt_host") && enabled["txt_host"];
                if (Directory.Exists(txtDir))
                {
                    foreach (var f in Directory.GetFiles(txtDir, "*.txt"))
                    {
                        var name = Path.GetFileNameWithoutExtension(f);
                        var selfOn = !enabled.ContainsKey(name) || enabled[name];
                        snap.Plugins.Add(new PluginInfo
                        {
                            Name = name,
                            Kind = "txt",
                            File = f,
                            Enabled = hostOnTxt && selfOn,
                            HostOn = hostOnTxt,
                            SelfEnabled = selfOn,
                        });
                    }
                }
            }
            catch { }

            snap.Plugins.Sort(delegate(PluginInfo a, PluginInfo b) { return string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase); });
        }
    }
}





