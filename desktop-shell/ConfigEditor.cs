// 改框架的 config.json：机器人、插件的增删改。写前先备份。
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace VanBotDesktop
{
    public class ConfigDoc
    {
        public string Path;
        public Dictionary<string, object> Root;

        public static ConfigDoc Load(string user2Dir)
        {
            var doc = new ConfigDoc();
            doc.Path = System.IO.Path.Combine(user2Dir, "config.json");
            // 发布包/新机器上框架还没跑过时没有 config.json：不能直接抛「未能找到文件」，
            // 先按框架默认值落一份空配置，否则任何「启用插件 / 加机器人」都会保存失败。
            if (!File.Exists(doc.Path))
            {
                doc.Root = DefaultRoot();
                try
                {
                    Directory.CreateDirectory(user2Dir);
                    File.WriteAllText(doc.Path, JsonWrite.Serialize(doc.Root), new UTF8Encoding(false));
                }
                catch { /* 写不了就交给调用方保存时报错，至少这里不崩 */ }
                return doc;
            }
            doc.Root = MiniJson.AsMap(MiniJson.Parse(File.ReadAllText(doc.Path, Encoding.UTF8)));
            return doc;
        }

        // 和 src/index.js 里的默认配置保持一致
        static Dictionary<string, object> DefaultRoot()
        {
            var root = new Dictionary<string, object>();
            root["adapterApi"] = Endpoints.AdapterApi;
            root["pluginApi"] = Endpoints.PluginApi;
            var webui = new Dictionary<string, object>();
            webui["enable"] = true;
            webui["host"] = "127.0.0.1";
            webui["port"] = 8888d;
            root["webui"] = webui;
            root["hotReload"] = true;
            root["bots"] = new List<object>();
            root["plugins"] = new Dictionary<string, object>();
            return root;
        }

        // ── 机器人 ──────────────────────────────────────────
        public List<object> Bots()
        {
            object o;
            if (!Root.TryGetValue("bots", out o) || !(o is List<object>))
            {
                var l = new List<object>();
                Root["bots"] = l;
                return l;
            }
            return (List<object>)o;
        }

        public void AddBot(string id, string type, bool enable, Dictionary<string, object> fields)
        {
            var m = new Dictionary<string, object>();
            m["botId"] = id;
            m["type"] = type;
            m["enable"] = enable;
            ApplyFields(m, fields);
            Bots().Add(m);
        }

        public void UpdateBot(string oldId, string id, string type, bool enable)
        {
            UpdateBot(oldId, id, type, enable, new Dictionary<string, object>());
        }

        public void UpdateBot(string oldId, string id, string type, bool enable, Dictionary<string, object> fields)
        {
            foreach (var item in Bots())
            {
                var m = MiniJson.AsMap(item);
                if (MiniJson.Str(m, "botId", "") == oldId)
                {
                    m["botId"] = id;
                    m["type"] = type;
                    m["enable"] = enable;
                    ApplyFields(m, fields);
                    return;
                }
            }
        }

        // 只覆盖 schema 里提交的字段：清掉同名的旧值，再写新值；其它私有字段保留
        static void ApplyFields(Dictionary<string, object> m, Dictionary<string, object> fields)
        {
            foreach (var kv in fields)
            {
                if (kv.Value == null) m.Remove(kv.Key);
                else m[kv.Key] = kv.Value;
            }
        }

        public void RemoveBot(string id)
        {
            var list = Bots();
            for (int i = list.Count - 1; i >= 0; i--)
            {
                if (MiniJson.Str(MiniJson.AsMap(list[i]), "botId", "") == id) list.RemoveAt(i);
            }
        }

        // ── 插件 ────────────────────────────────────────────
        Dictionary<string, object> Plugins()
        {
            object o;
            if (!Root.TryGetValue("plugins", out o) || !(o is Dictionary<string, object>))
            {
                var d = new Dictionary<string, object>();
                Root["plugins"] = d;
                return d;
            }
            return (Dictionary<string, object>)o;
        }

        public void SetPlugin(string name, bool enable)
        {
            var d = Plugins();
            var m = MiniJson.AsMap(d.ContainsKey(name) ? d[name] : null);
            m["enable"] = enable;
            d[name] = m;
        }

        public void RemovePlugin(string name)
        {
            var d = Plugins();
            if (d.ContainsKey(name)) d.Remove(name);
        }

        // 写回：先备份到 data\backups，再整体序列化
        public string Save()
        {
            var text = JsonWrite.Serialize(Root);
            var dir = System.IO.Path.GetDirectoryName(Path);
            var backupDir = System.IO.Path.Combine(dir, "data", "backups");
            Directory.CreateDirectory(backupDir);
            var backup = System.IO.Path.Combine(
                backupDir,
                System.IO.Path.GetFileName(Path) + ".bak-" + DateTime.Now.ToString("yyyyMMdd-HHmmss"));
            // 原文件不存在（首次生成）时没有可备份的内容
            if (File.Exists(Path)) File.Copy(Path, backup, true);
            File.WriteAllText(Path, text, new UTF8Encoding(false));
            return backup;
        }
    }
}

