using System;
using System.Drawing;
using System.IO;

namespace VanBotDesktop
{
    public static class Theme
    {
        public enum Mode { Dark, Light }

        public static Mode Current = Mode.Dark;
        public static Color Bg, Rail, Surface, Surface2, Border, Text, Muted, Dim, Accent, Green, Amber, Red, Teal, Hover;

        static Theme()
        {
            Apply(Mode.Light);
        }

        public static string FilePath
        {
            get
            {
                return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app", "data", ".ui");
            }
        }

        public static string LegacyFilePath
        {
            get
            {
                return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".ui");
            }
        }

        static void MigrateLegacy()
        {
            try
            {
                if (File.Exists(FilePath) || !File.Exists(LegacyFilePath)) return;
                var dir = Path.GetDirectoryName(FilePath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                try
                {
                    File.Move(LegacyFilePath, FilePath);
                }
                catch
                {
                    File.Copy(LegacyFilePath, FilePath, true);
                    File.Delete(LegacyFilePath);
                }
            }
            catch { }
        }

        public static void LoadFromDisk()
        {
            try
            {
                Apply(Mode.Light);
                MigrateLegacy();
                if (File.Exists(FilePath) && File.ReadAllText(FilePath).Trim() == "dark")
                    Apply(Mode.Dark);
            }
            catch { }
        }

        public static void SaveToDisk()
        {
            try
            {
                var dir = Path.GetDirectoryName(FilePath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                File.WriteAllText(FilePath, IsDark ? "dark" : "light");
            }
            catch { }
        }

        public static bool IsDark
        {
            get { return Current == Mode.Dark; }
        }

        public static void Apply(Mode mode)
        {
            Current = mode;
            if (mode == Mode.Dark)
            {
                Bg = Color.FromArgb(11, 13, 16);
                Rail = Color.FromArgb(14, 17, 20);
                Surface = Color.FromArgb(20, 23, 28);
                Surface2 = Color.FromArgb(34, 39, 47);
                Border = Color.FromArgb(58, 65, 78);
                Text = Color.FromArgb(242, 245, 249);
                Muted = Color.FromArgb(198, 206, 216);
                Dim = Color.FromArgb(166, 176, 190);
                Accent = Color.FromArgb(76, 141, 255);
                Green = Color.FromArgb(52, 211, 153);
                Amber = Color.FromArgb(251, 191, 36);
                Red = Color.FromArgb(248, 113, 113);
                Teal = Color.FromArgb(45, 212, 191);
                // 悬停底色：必须跟主题一起变，写死深色在白天主题下会变成一块黑
                Hover = Color.FromArgb(38, 43, 51);
            }
            else
            {
                Bg = Color.FromArgb(244, 246, 250);
                Rail = Color.FromArgb(255, 255, 255);
                Surface = Color.FromArgb(255, 255, 255);
                Surface2 = Color.FromArgb(233, 238, 245);
                Border = Color.FromArgb(196, 204, 214);
                Text = Color.FromArgb(20, 24, 30);
                Muted = Color.FromArgb(70, 80, 92);
                Dim = Color.FromArgb(104, 114, 126);
                Accent = Color.FromArgb(46, 96, 240);
                Green = Color.FromArgb(12, 130, 86);
                Amber = Color.FromArgb(146, 96, 0);
                Red = Color.FromArgb(194, 48, 48);
                Teal = Color.FromArgb(14, 150, 140);
                Hover = Color.FromArgb(222, 228, 237);
            }
        }
    }
}



