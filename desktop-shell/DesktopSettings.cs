// 桌面端自己的设置，不写进框架目录，也不依赖 exe 旁边的文件。
// 只保存框架目录：HKCU\Software\VanBotDesktop，移动桌面端或单独移动 exe 后都能找到。
// 市场地址不在这里保存，直接读框架目录下的 config.json。
using System;
using System.IO;
using Microsoft.Win32;

namespace VanBotDesktop
{
    public static class DesktopSettings
    {
        const string RegPath = @"Software\VanBotDesktop";
        const string FrameworkValue = "FrameworkHome";          // 绝对路径，优先使用
        const string FrameworkRelativeValue = "FrameworkRelative"; // 相对当前 exe 目录，整个文件夹移动后使用
        const string LegacyPluginValue = "PluginMarket";        // 旧版本遗留，启动时清理
        const string LegacyAdapterValue = "AdapterMarket";

        public const string DefaultPluginApi = Endpoints.PluginApi;
        public const string DefaultAdapterApi = Endpoints.AdapterApi;

        static string Read(string name)
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(RegPath, false))
                {
                    if (key == null) return "";
                    object v = key.GetValue(name, null);
                    return v == null ? "" : Convert.ToString(v).Trim();
                }
            }
            catch { return ""; }
        }

        static bool Write(string name, string value)
        {
            try
            {
                using (var key = Registry.CurrentUser.CreateSubKey(RegPath))
                {
                    if (key == null) return false;
                    key.SetValue(name, value ?? "", RegistryValueKind.String);
                }
                return true;
            }
            catch { return false; }
        }

        static void Delete(string name)
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(RegPath, true))
                {
                    if (key != null) key.DeleteValue(name, false);
                }
            }
            catch { }
        }

        static bool IsFrameworkDir(string path)
        {
            return !string.IsNullOrEmpty(path) &&
                Directory.Exists(path) &&
                File.Exists(Path.Combine(path, "src", "index.js"));
        }

        static string ResolveStoredPath(string appDir, string saved)
        {
            try
            {
                if (string.IsNullOrEmpty(saved)) return "";
                if (Path.IsPathRooted(saved)) return Path.GetFullPath(saved);
                return Path.GetFullPath(Path.Combine(appDir, saved));
            }
            catch { return ""; }
        }

        // 目标在当前 exe 目录里面时返回相对路径，否则返回空。
        static string MakeRelativePath(string appDir, string full)
        {
            try
            {
                var root = Path.GetFullPath(appDir).TrimEnd(Path.DirectorySeparatorChar);
                var target = Path.GetFullPath(full).TrimEnd(Path.DirectorySeparatorChar);
                if (string.Equals(root, target, StringComparison.OrdinalIgnoreCase)) return ".";
                var prefix = root + Path.DirectorySeparatorChar;
                if (target.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                    return target.Substring(prefix.Length);
                return "";
            }
            catch { return ""; }
        }

        static string LegacyFrameworkFile(string appDir)
        {
            return Path.Combine(appDir, "data", "framework-home.txt");
        }

        static void RemoveLegacyFrameworkFile(string appDir)
        {
            try
            {
                var f = LegacyFrameworkFile(appDir);
                if (File.Exists(f)) File.Delete(f);
            }
            catch { }
        }

        // 先相对当前 exe 解析：整个桌面端文件夹移动/复制后，用新位置自带的 app。
        // 相对路径不存在时再用绝对路径：只移动 exe、不移动框架目录时仍能找到原目录。
        // 两者都失效才回退当前 exe 旁边的 app。
        static string FindSavedFramework(string appDir)
        {
            var relative = Read(FrameworkRelativeValue);
            if (relative.Length > 0)
            {
                var full = ResolveStoredPath(appDir, relative);
                if (IsFrameworkDir(full)) return full;
            }

            var saved = Read(FrameworkValue);
            if (saved.Length > 0)
            {
                var full = ResolveStoredPath(appDir, saved);
                if (IsFrameworkDir(full)) return full;
            }

            try
            {
                var legacy = LegacyFrameworkFile(appDir);
                if (File.Exists(legacy))
                {
                    var old = File.ReadAllText(legacy).Trim();
                    var full = ResolveStoredPath(appDir, old);
                    if (IsFrameworkDir(full))
                    {
                        SaveFrameworkHome(appDir, full);
                        return full;
                    }
                }
            }
            catch { }

            return "";
        }

        // 是否能不弹选择框直接启动。
        public static bool HasFrameworkHome(string appDir)
        {
            if (!string.IsNullOrEmpty(FindSavedFramework(appDir))) return true;
            return IsFrameworkDir(Path.GetFullPath(Path.Combine(appDir, "app")));
        }

        public static string LoadFrameworkHome(string appDir)
        {
            var found = FindSavedFramework(appDir);
            if (!string.IsNullOrEmpty(found)) return found;

            var fallback = Path.GetFullPath(Path.Combine(appDir, "app"));
            if (IsFrameworkDir(fallback))
            {
                // 旧的相对路径（例如 exe 放在桌面时选了 desktop\app，存成 VanBot.Core\desktop\app）
                // 在 exe 被移动后必然失效。这里用当前 app 修好，并同时写入绝对路径和相对路径，
                // 之后无论单独移动 exe 还是移动整个文件夹都不会再要求重选。
                var raw = Read(FrameworkValue);
                if (raw.Length == 0 || !Path.IsPathRooted(raw))
                    SaveFrameworkHome(appDir, fallback);
                return fallback;
            }

            return fallback;
        }

        public static bool SaveFrameworkHome(string appDir, string path)
        {
            try
            {
                var full = Path.GetFullPath(path);
                if (!Write(FrameworkValue, full)) return false;

                // 相对路径用于整个桌面端文件夹被移动的情况；不在 exe 目录内就删掉旧值。
                var relative = MakeRelativePath(appDir, full);
                if (relative.Length > 0) Write(FrameworkRelativeValue, relative);
                else Delete(FrameworkRelativeValue);

                RemoveLegacyFrameworkFile(appDir);
                return true;
            }
            catch { return false; }
        }

        // 市场地址只认框架目录下的 config.json，桌面端不保存。
        public static string MarketApi(string homeDir, bool adapter)
        {
            try
            {
                var cfg = MiniJson.AsMap(MiniJson.Parse(File.ReadAllText(Path.Combine(homeDir, "config.json"))));
                var value = MiniJson.Str(cfg, adapter ? "adapterApi" : "pluginApi", "").Trim();
                if (value.Length > 0) return value;
            }
            catch { }

            return adapter ? DefaultAdapterApi : DefaultPluginApi;
        }

        // 旧版本可能写过市场地址和 FrameworkChosen，启动时清掉，注册表只保留框架目录。
        public static void CleanupLegacyMarketSettings()
        {
            Delete(LegacyPluginValue);
            Delete(LegacyAdapterValue);
            Delete("FrameworkChosen");
        }
    }
}
