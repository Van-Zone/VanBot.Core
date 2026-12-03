// 社区市场：插件与适配器共用一套列表、搜索、安装与协议查看逻辑。
// 插件写入 plugin\ts；适配器写入 src\adapter。桌面端不依赖 WebUI 运行。
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace VanBotDesktop
{
    public class MarketForm : Form
    {
        class Item
        {
            public string Name = "";
            public string Version = "";
            public string Author = "";
            public string Description = "";
            public string License = "";
            public string Homepage = "";
            public List<string> Tags = new List<string>();
            public List<string> Files = new List<string>();
            public List<string> Dependencies = new List<string>();
        }

        class Downloaded
        {
            public string Rel = "";
            public string Text = "";
        }

        readonly bool adapterMode;
        readonly string appDir;
        readonly string homeDir;
        readonly string targetRoot;
        readonly string marketTitle;
        readonly string targetLabel;
        readonly DataGridView grid;
        readonly Label sourceLabel;
        readonly Label statusLabel;
        readonly TextBox searchBox;
        readonly Panel searchPanel;
        readonly RButton refreshButton;
        readonly RButton agreementButton;
        readonly List<Item> allItems = new List<Item>();
        const string PlaceholderText = "搜索名称 / 作者 / 说明";
        bool busy;

        public MarketForm(string appDir, string homeDir, bool adapterMode)
        {
            this.appDir = appDir;
            this.homeDir = homeDir;
            this.adapterMode = adapterMode;
            if (adapterMode)
            {
                marketTitle = "适配器市场";
                targetRoot = Path.Combine(homeDir, "src", "adapter");
                targetLabel = "src\\adapter";
            }
            else
            {
                marketTitle = "插件市场";
                targetRoot = Path.Combine(homeDir, "plugin", "ts");
                targetLabel = "plugin\\ts";
            }

            Text = marketTitle;
            Size = new Size(900, 590);
            MinimumSize = new Size(720, 480);
            StartPosition = FormStartPosition.CenterParent;
            BackColor = Ui.Bg;
            ForeColor = Ui.Text;
            Font = Ui.Font(9f, FontStyle.Regular);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = false;

            var header = new Panel { Dock = DockStyle.Top, Height = 98, BackColor = Ui.Bg };
            var title = new Label
            {
                Text = marketTitle,
                AutoSize = true,
                Font = Ui.Font(13f, FontStyle.Bold),
                ForeColor = Ui.Text,
                Location = new Point(16, 10),
            };
            sourceLabel = new Label
            {
                Text = "社区源读取中…",
                AutoSize = true,
                Font = Ui.Font(8.5f, FontStyle.Regular),
                ForeColor = Ui.Muted,
                Location = new Point(17, 35),
            };
            refreshButton = new RButton("刷新")
            {
                Size = new Size(78, 30),
                Top = 12,
                Left = 0,
                Anchor = AnchorStyles.Top | AnchorStyles.Right,
                Back = Ui.Surface2,
                BackHover = Ui.Accent,
                TextColor = Ui.Text,
            };
            refreshButton.MouseUp += delegate(object s, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left) RefreshMarket();
            };
            agreementButton = new RButton("查看协议")
            {
                Size = new Size(96, 30),
                Top = 12,
                Left = 0,
                Anchor = AnchorStyles.Top | AnchorStyles.Right,
                Back = Ui.Surface2,
                BackHover = Ui.Accent,
                TextColor = Ui.Text,
            };
            agreementButton.MouseUp += delegate(object s, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left) ShowAgreement();
            };
            header.Controls.Add(title);
            header.Controls.Add(sourceLabel);
            header.Controls.Add(refreshButton);
            header.Controls.Add(agreementButton);

            searchPanel = new Panel { BackColor = Ui.Surface2, Height = 30, Left = 16, Top = 60 };
            searchBox = new TextBox
            {
                BorderStyle = BorderStyle.None,
                BackColor = Ui.Surface2,
                ForeColor = Ui.Dim,
                Font = Ui.Font(8.5f, FontStyle.Regular),
                Text = PlaceholderText,
                Dock = DockStyle.Fill,
            };
            searchPanel.Padding = new Padding(9, 6, 9, 4);
            searchPanel.Controls.Add(searchBox);
            searchBox.GotFocus += delegate
            {
                if (searchBox.Text == PlaceholderText)
                {
                    searchBox.Text = "";
                    searchBox.ForeColor = Ui.Text;
                }
            };
            searchBox.LostFocus += delegate
            {
                if (searchBox.Text.Trim().Length == 0)
                {
                    searchBox.Text = PlaceholderText;
                    searchBox.ForeColor = Ui.Dim;
                }
            };
            searchBox.TextChanged += delegate
            {
                if (!busy) ApplyFilter();
            };
            header.Controls.Add(searchPanel);

            header.Resize += delegate
            {
                int w = Math.Max(320, header.ClientSize.Width - 32);
                searchPanel.Width = w;
                refreshButton.Left = Math.Max(0, header.ClientSize.Width - refreshButton.Width - 16);
                agreementButton.Left = Math.Max(0, refreshButton.Left - agreementButton.Width - 8);
            };

            grid = new DataGridView
            {
                Dock = DockStyle.Fill,
                BackgroundColor = Ui.Bg,
                BorderStyle = BorderStyle.None,
                AllowUserToAddRows = false,
                AllowUserToDeleteRows = false,
                AllowUserToResizeRows = false,
                ReadOnly = true,
                RowHeadersVisible = false,
                MultiSelect = false,
                SelectionMode = DataGridViewSelectionMode.FullRowSelect,
                AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.None,
                ColumnHeadersHeight = 34,
                ColumnHeadersHeightSizeMode = DataGridViewColumnHeadersHeightSizeMode.DisableResizing,
                GridColor = Ui.Border,
                CellBorderStyle = DataGridViewCellBorderStyle.SingleHorizontal,
                ColumnHeadersBorderStyle = DataGridViewHeaderBorderStyle.Single,
                EnableHeadersVisualStyles = false,
                RowTemplate = new DataGridViewRow { Height = 38 },
                DefaultCellStyle = new DataGridViewCellStyle
                {
                    BackColor = Ui.Bg,
                    ForeColor = Ui.Text,
                    SelectionBackColor = Ui.Surface2,
                    SelectionForeColor = Ui.Text,
                    Font = Ui.Font(8.5f, FontStyle.Regular),
                    Padding = new Padding(4, 0, 4, 0),
                    WrapMode = DataGridViewTriState.False,
                },
                ColumnHeadersDefaultCellStyle = new DataGridViewCellStyle
                {
                    BackColor = Ui.Rail,
                    ForeColor = Ui.Muted,
                    SelectionBackColor = Ui.Rail,
                    SelectionForeColor = Ui.Muted,
                    Font = Ui.Font(8.5f, FontStyle.Regular),
                    Alignment = DataGridViewContentAlignment.MiddleLeft,
                    Padding = new Padding(4, 0, 4, 0),
                },
            };
            grid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "名称", Width = 140, SortMode = DataGridViewColumnSortMode.NotSortable });
            grid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "版本", Width = 66, SortMode = DataGridViewColumnSortMode.NotSortable });
            grid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "作者", Width = 96, SortMode = DataGridViewColumnSortMode.NotSortable });
            grid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "说明", AutoSizeMode = DataGridViewAutoSizeColumnMode.Fill, MinimumWidth = 230, SortMode = DataGridViewColumnSortMode.NotSortable });
            grid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "状态", Width = 68, SortMode = DataGridViewColumnSortMode.NotSortable });
            var actionCol = new DataGridViewButtonColumn
            {
                HeaderText = "操作",
                Width = 82,
                FlatStyle = FlatStyle.Flat,
                SortMode = DataGridViewColumnSortMode.NotSortable,
            };
            actionCol.DefaultCellStyle.BackColor = Color.FromArgb(235, 242, 255);
            actionCol.DefaultCellStyle.ForeColor = Ui.Accent;
            actionCol.DefaultCellStyle.SelectionBackColor = Ui.Accent;
            actionCol.DefaultCellStyle.SelectionForeColor = Color.White;
            actionCol.DefaultCellStyle.Alignment = DataGridViewContentAlignment.MiddleCenter;
            actionCol.DefaultCellStyle.Font = Ui.Font(8.5f, FontStyle.Bold);
            grid.Columns.Add(actionCol);
            grid.CellMouseDown += delegate(object s, DataGridViewCellMouseEventArgs e)
            {
                if (busy || e.RowIndex < 0 || e.ColumnIndex != actionCol.Index || e.Button != MouseButtons.Left) return;
                var it = grid.Rows[e.RowIndex].Tag as Item;
                if (it != null) Install(it);
            };
            grid.CellDoubleClick += delegate(object s, DataGridViewCellEventArgs e)
            {
                if (e.RowIndex < 0) return;
                var it = grid.Rows[e.RowIndex].Tag as Item;
                if (it != null) ShowDetail(it);
            };

            statusLabel = new Label
            {
                Dock = DockStyle.Bottom,
                Height = 34,
                Text = "正在准备…",
                ForeColor = Ui.Muted,
                Font = Ui.Font(8.5f, FontStyle.Regular),
                TextAlign = ContentAlignment.MiddleLeft,
                Padding = new Padding(16, 0, 16, 0),
            };

            Controls.Add(grid);
            Controls.Add(statusLabel);
            Controls.Add(header);
            Shown += delegate { RefreshMarket(); };
        }

        string MarketApi()
        {
            // 只读框架目录 config.json 的 pluginApi / adapterApi，不再读写桌面端注册表。
            return DesktopSettings.MarketApi(homeDir, adapterMode);
        }

        static string BaseOf(string api)
        {
            var s = (api ?? "").Trim().TrimEnd('/');
            if (s.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
                return s.Substring(0, s.Length - 5).TrimEnd('/');
            return s;
        }

        static void DownloadString(string url, out string text)
        {
            try { ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; } catch { }
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.Timeout = 12000;
            req.ReadWriteTimeout = 12000;
            req.UserAgent = "VanBotDesktop-Market";
            using (var resp = req.GetResponse())
            using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
            {
                text = sr.ReadToEnd();
            }
        }

        static bool IsSafeName(string name)
        {
            if (string.IsNullOrEmpty(name) || name.Length > 64 || name.Contains("..")) return false;
            return Regex.IsMatch(name, "^[A-Za-z0-9][A-Za-z0-9._-]*$");
        }

        static string SafeJoin(string root, string rel)
        {
            if (string.IsNullOrEmpty(rel)) return null;
            var normalized = rel.Replace('\\', '/');
            if (normalized.StartsWith("/") || Regex.IsMatch(normalized, "^[A-Za-z]:")) return null;
            var full = Path.GetFullPath(Path.Combine(root, normalized));
            var rootFull = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            if (!full.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase)) return null;
            return full;
        }

        bool IsInstalled(string name)
        {
            if (adapterMode)
            {
                var dir = Path.Combine(targetRoot, name);
                return Directory.Exists(dir) &&
                    (File.Exists(Path.Combine(dir, "client.ts")) || File.Exists(Path.Combine(dir, "client.js")));
            }
            return File.Exists(Path.Combine(targetRoot, name + ".ts")) ||
                File.Exists(Path.Combine(targetRoot, name + ".js"));
        }

        void RefreshMarket()
        {
            if (busy) return;
            busy = true;
            refreshButton.Enabled = false;
            searchBox.Enabled = false;
            statusLabel.Text = "正在读取社区源…";
            var api = MarketApi();
            if (api.Length == 0)
            {
                busy = false;
                refreshButton.Enabled = true;
                searchBox.Enabled = true;
                sourceLabel.Text = "社区源: 未配置（config.json 的 adapterApi / pluginApi 留空即关闭市场）";
                statusLabel.Text = "未配置社区源";
                return;
            }
            sourceLabel.Text = "社区源: " + api;
            ThreadPool.QueueUserWorkItem(delegate
            {
                List<Item> list = null;
                Exception error = null;
                try
                {
                    string json;
                    DownloadString(api, out json);
                    var root = MiniJson.Parse(json);
                    var rows = MiniJson.AsList(root);
                    if (rows.Count == 0)
                    {
                        var map = MiniJson.AsMap(root);
                        var key = adapterMode ? "adapters" : "plugins";
                        if (map.ContainsKey(key)) rows = MiniJson.AsList(map[key]);
                        else if (map.ContainsKey("plugins")) rows = MiniJson.AsList(map["plugins"]);
                    }
                    list = new List<Item>();
                    foreach (var row in rows)
                    {
                        var m = MiniJson.AsMap(row);
                        var it = new Item
                        {
                            Name = MiniJson.Str(m, "name", ""),
                            Version = MiniJson.Str(m, "version", ""),
                            Author = MiniJson.Str(m, "author", ""),
                            Description = MiniJson.Str(m, "description", ""),
                            License = MiniJson.Str(m, "license", ""),
                            Homepage = MiniJson.Str(m, "homepage", ""),
                        };
                        foreach (var f in MiniJson.AsList(m.ContainsKey("files") ? m["files"] : null))
                            if (f != null) it.Files.Add(Convert.ToString(f));
                        foreach (var d in MiniJson.AsList(m.ContainsKey("dependencies") ? m["dependencies"] : null))
                            if (d != null) it.Dependencies.Add(Convert.ToString(d));
                        foreach (var t in MiniJson.AsList(m.ContainsKey("tags") ? m["tags"] : null))
                            if (t != null) it.Tags.Add(Convert.ToString(t));
                        if (IsSafeName(it.Name)) list.Add(it);
                    }
                }
                catch (Exception e) { error = e; }

                if (IsDisposed) return;
                try
                {
                    BeginInvoke((MethodInvoker)delegate
                    {
                        if (IsDisposed) return;
                        busy = false;
                        refreshButton.Enabled = true;
                        searchBox.Enabled = true;
                        if (error != null)
                        {
                            statusLabel.Text = "社区源不可达: " + error.Message;
                            return;
                        }
                        Populate(list ?? new List<Item>());
                    });
                }
                catch { }
            });
        }

        void Populate(List<Item> list)
        {
            allItems.Clear();
            allItems.AddRange(list);
            ApplyFilter();
        }

        string SearchText()
        {
            var t = searchBox.Text.Trim();
            if (t == PlaceholderText || t.Length == 0) return "";
            return t;
        }

        void ApplyFilter()
        {
            string q = SearchText();
            grid.Rows.Clear();
            int installed = 0;
            int shown = 0;
            foreach (var it in allItems)
            {
                bool have = IsInstalled(it.Name);
                if (have) installed++;
                if (q.Length > 0)
                {
                    string hay = (it.Name + " " + it.Author + " " + it.Description + " " +
                        string.Join(" ", it.Tags.ToArray()) + " " + it.License).ToLowerInvariant();
                    if (!hay.Contains(q.ToLowerInvariant())) continue;
                }
                int idx = grid.Rows.Add(
                    it.Name,
                    it.Version,
                    it.Author,
                    it.Description,
                    have ? "已安装" : "未安装",
                    have ? "更新" : "安装");
                grid.Rows[idx].Tag = it;
                shown++;
            }
            var text = "共 " + allItems.Count + " 个" + (q.Length > 0 ? "，筛选 " + shown + " 个" : "") +
                "，已安装 " + installed + " 个；双击查看详情，点「安装 / 更新」写入 " + targetLabel;
            statusLabel.Text = text;
        }

        void ShowDetail(Item it)
        {
            var sb = new StringBuilder();
            sb.AppendLine((adapterMode ? "适配器：" : "插件：") + it.Name);
            sb.AppendLine("版本：" + it.Version);
            sb.AppendLine("作者：" + it.Author);
            sb.AppendLine("说明：" + it.Description);
            sb.AppendLine("协议：" + (string.IsNullOrEmpty(it.License) ? "未声明" : it.License));
            if (it.Tags.Count > 0) sb.AppendLine("标签：" + string.Join(" / ", it.Tags.ToArray()));
            if (it.Dependencies.Count > 0) sb.AppendLine("依赖：" + string.Join(", ", it.Dependencies.ToArray()));
            if (it.Files.Count > 0) sb.AppendLine("文件：" + string.Join(", ", it.Files.ToArray()));
            if (!string.IsNullOrEmpty(it.Homepage)) sb.AppendLine("主页：" + it.Homepage);
            MessageBox.Show(this, sb.ToString(), "详情", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        static string LicenseUrl(string id)
        {
            var s = (id ?? "").ToUpperInvariant();
            if (s.Contains("AGPL")) return "https://www.gnu.org/licenses/agpl-3.0.html";
            if (s.Contains("LGPL")) return "https://www.gnu.org/licenses/lgpl-3.0.html";
            if (s.Contains("GPL")) return "https://www.gnu.org/licenses/gpl-3.0.html";
            if (s.Contains("APACHE")) return "https://www.apache.org/licenses/LICENSE-2.0";
            if (s.Contains("MIT")) return "https://opensource.org/license/mit";
            if (s.Contains("BSD")) return "https://opensource.org/licenses/BSD-3-Clause";
            return "";
        }

        static void AppendCommonTerms(StringBuilder sb)
        {
            sb.AppendLine("第三方代码使用提示：");
            sb.AppendLine("1. 本市场只提供社区索引与下载入口，不托管第三方代码，也不对其内容作担保。");
            sb.AppendLine("2. 插件 / 适配器以本机权限运行，安装前请确认作者、来源和协议可信。");
            sb.AppendLine("3. 作者声明的协议以项目主页或仓库为准；本窗口展示的是协议摘要，不是法律意见。");
            sb.AppendLine("4. 安装、更新或启用第三方代码造成的账号、数据或设备风险，由使用者自行承担。");
            sb.AppendLine("5. 如不同意以上条款，请不要安装或启用对应插件 / 适配器。");
            sb.AppendLine("6. 自定义市场地址由配置者负责；请只填写可信的索引地址。");
        }

        public static string GeneralAgreement()
        {
            var sb = new StringBuilder();
            sb.AppendLine("社区市场用户协议");
            sb.AppendLine();
            sb.AppendLine("本协议适用于插件市场与适配器市场。");
            sb.AppendLine();
            AppendCommonTerms(sb);
            return sb.ToString();
        }

        string BuildAgreement(Item it)
        {
            if (it == null) return GeneralAgreement();
            var sb = new StringBuilder();
            sb.AppendLine((adapterMode ? "适配器：" : "插件：") + it.Name);
            sb.AppendLine("版本：" + it.Version);
            sb.AppendLine("作者：" + it.Author);
            sb.AppendLine("声明协议：" + (string.IsNullOrEmpty(it.License) ? "未声明" : it.License));
            if (!string.IsNullOrEmpty(it.Homepage)) sb.AppendLine("项目主页：" + it.Homepage);
            var licenseUrl = LicenseUrl(it.License);
            if (licenseUrl.Length > 0) sb.AppendLine("协议原文：" + licenseUrl);
            sb.AppendLine();
            AppendCommonTerms(sb);
            return sb.ToString();
        }

        void ShowAgreement()
        {
            Item selected = null;
            if (grid.SelectedRows.Count > 0)
                selected = grid.SelectedRows[0].Tag as Item;
            using (var f = new LicenseForm(marketTitle + " · 查看协议", BuildAgreement(selected)))
            {
                f.ShowDialog(this);
            }
        }

        void Install(Item it)
        {
            if (busy) return;
            var note = "将从社区源下载 " + it.Name + " 到 " + targetLabel + "。\n\n第三方代码会以本机权限运行，请确认来源可信。";
            if (it.Dependencies.Count > 0)
                note += "\n\n声明依赖：" + string.Join(", ", it.Dependencies.ToArray()) +
                    "\n桌面端不会自动安装 npm 依赖；若启动时报缺依赖，需要手动补装。";
            if (MessageBox.Show(this, note, "安装" + (adapterMode ? "适配器" : "插件"), MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes)
                return;

            busy = true;
            refreshButton.Enabled = false;
            searchBox.Enabled = false;
            statusLabel.Text = "正在下载 " + it.Name + "…";
            var api = MarketApi();
            var baseUrl = BaseOf(api);
            ThreadPool.QueueUserWorkItem(delegate
            {
                Exception error = null;
                try
                {
                    if (adapterMode) InstallAdapter(it, baseUrl);
                    else InstallPlugin(it, baseUrl);
                }
                catch (Exception e) { error = e; }

                if (IsDisposed) return;
                try
                {
                    BeginInvoke((MethodInvoker)delegate
                    {
                        if (IsDisposed) return;
                        busy = false;
                        refreshButton.Enabled = true;
                        searchBox.Enabled = true;
                        if (error != null)
                        {
                            statusLabel.Text = "安装失败: " + error.Message;
                            MessageBox.Show(this, "安装失败：" + error.Message, marketTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
                            return;
                        }
                        statusLabel.Text = "已安装 " + it.Name + "；框架在跑的话会自动热加载，否则启动后生效";
                        RefreshMarket();
                    });
                }
                catch { }
            });
        }

        List<Downloaded> DownloadAll(Item it, string baseUrl)
        {
            if (it.Files.Count == 0) throw new Exception("清单没有 files，无法安装");
            var downloaded = new List<Downloaded>();
            foreach (var rel in it.Files)
            {
                var destCheck = SafeJoin(targetRoot, adapterMode ? Path.Combine(it.Name, rel) : rel);
                if (destCheck == null) throw new Exception("文件路径非法: " + rel);
                var parts = rel.Replace('\\', '/').Split('/');
                var enc = new StringBuilder();
                for (int i = 0; i < parts.Length; i++)
                {
                    if (i > 0) enc.Append('/');
                    enc.Append(Uri.EscapeDataString(parts[i]));
                }
                var url = baseUrl + "/" + Uri.EscapeDataString(it.Name) + "/" + enc;
                string text;
                DownloadString(url, out text);
                if (text.TrimStart().StartsWith("<!DOCTYPE", StringComparison.OrdinalIgnoreCase) &&
                    !rel.EndsWith(".html", StringComparison.OrdinalIgnoreCase))
                    throw new Exception("下载 " + rel + " 返回了 HTML 页面");
                downloaded.Add(new Downloaded { Rel = rel, Text = text });
            }
            return downloaded;
        }

        void InstallPlugin(Item it, string baseUrl)
        {
            var downloaded = DownloadAll(it, baseUrl);
            Directory.CreateDirectory(targetRoot);
            var stamp = DateTime.Now.ToString("yyyyMMddHHmmss");
            var main = Path.Combine(targetRoot, it.Name + ".ts");
            if (File.Exists(main))
                File.Copy(main, main + ".bak-" + stamp, true);
            foreach (var f in downloaded)
            {
                var dest = SafeJoin(targetRoot, f.Rel);
                if (dest == null) throw new Exception("文件路径非法: " + f.Rel);
                var dir = Path.GetDirectoryName(dest);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                File.WriteAllText(dest, f.Text, new UTF8Encoding(false));
            }
        }

        void InstallAdapter(Item it, string baseUrl)
        {
            var downloaded = DownloadAll(it, baseUrl);
            Directory.CreateDirectory(targetRoot);
            var stamp = DateTime.Now.ToString("yyyyMMddHHmmss");
            var dest = SafeJoin(targetRoot, it.Name);
            var staging = SafeJoin(targetRoot, it.Name + ".update-" + stamp);
            if (dest == null || staging == null) throw new Exception("安装路径非法");
            if (Directory.Exists(staging)) Directory.Delete(staging, true);
            try
            {
                Directory.CreateDirectory(staging);
                foreach (var f in downloaded)
                {
                    var target = SafeJoin(staging, f.Rel);
                    if (target == null) throw new Exception("文件路径非法: " + f.Rel);
                    var dir = Path.GetDirectoryName(target);
                    if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                    File.WriteAllText(target, f.Text, new UTF8Encoding(false));
                }
                if (Directory.Exists(dest))
                {
                    var backup = SafeJoin(targetRoot, it.Name + ".bak-" + stamp);
                    if (backup == null) throw new Exception("备份路径非法");
                    Directory.Move(dest, backup);
                    try
                    {
                        Directory.Move(staging, dest);
                    }
                    catch
                    {
                        if (!Directory.Exists(dest) && Directory.Exists(backup)) Directory.Move(backup, dest);
                        throw;
                    }
                    try { Directory.Delete(backup, true); } catch { }
                }
                else
                {
                    Directory.Move(staging, dest);
                }
            }
            catch
            {
                try { if (Directory.Exists(staging)) Directory.Delete(staging, true); } catch { }
                throw;
            }
        }
    }
}
