// 新增/编辑账号：先选适配器，再按适配器的 config.schema.json 填参数（和控制台一致）
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text.RegularExpressions;
using System.Windows.Forms;

namespace VanBotDesktop
{
    public class AdapterField
    {
        public string Key = "";
        public string Label = "";
        public string Type = "text";
        public bool Required;
        public bool Advanced;
        public string Group = "default";
        public string Help = "";
        public string Pattern = "";
        public object Default;
        public double? Min;
        public double? Max;
        public List<string> OptionValues = new List<string>();
        public List<string> OptionLabels = new List<string>();

        // type == "action" 时用到：动作由适配器自己在 schema 里声明，桌面端只负责照着跑
        public string ActionCommand = "";
        public string ActionTitle = "";
        public string ActionConfirm = "";
        public string ActionDoneText = "";
        public List<string> ActionArgs = new List<string>();
        public Dictionary<string, string> ActionFill = new Dictionary<string, string>();
    }

    public class AdapterGroup
    {
        public string Key = "default";
        public string Label = "";
    }

    public class AdapterDef
    {
        public string Type = "";
        // schema 顶层的 title：给人看的中文名，缺省时退回目录名
        public string Label = "";
        public List<AdapterGroup> Groups = new List<AdapterGroup>();
        public List<AdapterField> Fields = new List<AdapterField>();
        // 下拉里同时给中文名和目录名：只写目录名的话适配器一多就分不清谁是谁
        public override string ToString()
        {
            if (string.IsNullOrEmpty(Label) || Label == Type) return Type;
            return Label + "（" + Type + "）";
        }
    }

    public static class AdapterCatalog
    {
        public static List<AdapterDef> Load(string frameworkDir)
        {
            var list = new List<AdapterDef>();
            var dir = Path.Combine(frameworkDir, "src", "adapter");
            try
            {
                if (!Directory.Exists(dir)) return list;
                foreach (var d in Directory.GetDirectories(dir))
                {
                    var schema = Path.Combine(d, "config.schema.json");
                    if (!File.Exists(schema)) continue;
                    var def = new AdapterDef();
                    def.Type = Path.GetFileName(d);
                    def.Label = def.Type;
                    try
                    {
                        var root = MiniJson.AsMap(MiniJson.Parse(File.ReadAllText(schema)));
                        def.Label = MiniJson.Str(root, "title", def.Type);
                        foreach (var go in MiniJson.AsList(Get(root, "groups")))
                        {
                            var gm = MiniJson.AsMap(go);
                            var g = new AdapterGroup();
                            g.Key = MiniJson.Str(gm, "key", "default");
                            g.Label = MiniJson.Str(gm, "label", g.Key);
                            def.Groups.Add(g);
                        }
                        foreach (var fo in MiniJson.AsList(Get(root, "fields")))
                        {
                            var fm = MiniJson.AsMap(fo);
                            var f = new AdapterField();
                            f.Key = MiniJson.Str(fm, "key", "");
                            if (f.Key.Length == 0) continue;
                            f.Label = MiniJson.Str(fm, "label", f.Key);
                            f.Type = MiniJson.Str(fm, "type", "text");
                            f.Required = MiniJson.Bool(fm, "required", false);
                            f.Advanced = MiniJson.Bool(fm, "advanced", false);
                            f.Group = MiniJson.Str(fm, "group", "default");
                            f.Help = MiniJson.Str(fm, "help", "");
                            f.Pattern = MiniJson.Str(fm, "pattern", "");
                            if (fm.ContainsKey("default")) f.Default = fm["default"];
                            if (fm.ContainsKey("min") && fm["min"] != null) f.Min = Convert.ToDouble(fm["min"]);
                            if (fm.ContainsKey("max") && fm["max"] != null) f.Max = Convert.ToDouble(fm["max"]);
                            foreach (var oo in MiniJson.AsList(Get(fm, "options")))
                            {
                                if (oo is string) { f.OptionValues.Add((string)oo); f.OptionLabels.Add((string)oo); }
                                else
                                {
                                    var om = MiniJson.AsMap(oo);
                                    var v = MiniJson.Str(om, "value", "");
                                    f.OptionValues.Add(v);
                                    f.OptionLabels.Add(MiniJson.Str(om, "label", v));
                                }
                            }
                            if (fm.ContainsKey("action"))
                            {
                                var am = MiniJson.AsMap(fm["action"]);
                                f.ActionCommand = MiniJson.Str(am, "command", "");
                                f.ActionTitle = MiniJson.Str(am, "title", f.Label);
                                f.ActionConfirm = MiniJson.Str(am, "confirm", "");
                                f.ActionDoneText = MiniJson.Str(am, "doneText", "执行完成。");
                                foreach (var ao in MiniJson.AsList(Get(am, "args")))
                                    if (ao is string) f.ActionArgs.Add((string)ao);
                                if (am.ContainsKey("fill"))
                                {
                                    var fm2 = MiniJson.AsMap(am["fill"]);
                                    foreach (var k in fm2.Keys)
                                    {
                                        var v = fm2[k] as string;
                                        if (v != null) f.ActionFill[k] = v;
                                    }
                                }
                            }
                            def.Fields.Add(f);
                        }
                    }
                    catch { }
                    list.Add(def);
                }
            }
            catch { }
            list.Sort(delegate(AdapterDef a, AdapterDef b) { return string.Compare(a.Type, b.Type, StringComparison.OrdinalIgnoreCase); });
            return list;
        }

        static object Get(Dictionary<string, object> m, string key)
        {
            object v;
            if (m != null && m.TryGetValue(key, out v)) return v;
            return null;
        }
    }

    public class BotDialog : Form
    {
        [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int val, int size);

        public string ResultName = "";
        public string ResultType = "";
        public bool ResultEnabled = true;
        public Dictionary<string, object> ResultFields = new Dictionary<string, object>();

        readonly TextBox nameBox;
        readonly ComboBox typeBox;
        readonly CheckBox chk;
        readonly Label err;
        readonly Panel scroll;
        readonly List<AdapterDef> adapters;
        readonly Dictionary<string, object> current;
        readonly Dictionary<string, Control> controls = new Dictionary<string, Control>();
        readonly Dictionary<string, TextBox> numberBoxes = new Dictionary<string, TextBox>();
        readonly string homeDir;
        bool building;

        public BotDialog(string title, string name, string type, bool enabled, List<AdapterDef> adapters, Dictionary<string, object> fields, string homeDir)
        {
            Text = title;
            BackColor = Ui.Bg;
            ForeColor = Ui.Text;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterParent;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = false;
            ClientSize = new Size(620, 612);
            Font = Ui.Font(9f, FontStyle.Regular);
            this.adapters = adapters;
            current = fields ?? new Dictionary<string, object>();
            this.homeDir = homeDir ?? "";

            // 仿控制台的添加表单：顶部标题 + 两列「标签 / 输入框」行
            var titleLabel = new Label
            {
                Text = title,
                ForeColor = Ui.Text,
                Font = Ui.Font(12f, FontStyle.Bold),
                AutoSize = true,
                Location = new Point(20, 16),
            };

            var lblName = new Label { Text = "botId", ForeColor = Ui.Muted, Font = Ui.Font(9f, FontStyle.Regular), AutoSize = false, Size = new Size(96, 24), TextAlign = ContentAlignment.MiddleLeft, Location = new Point(20, 78) };
            nameBox = new TextBox
            {
                Text = name,
                Location = new Point(120, 74),
                Size = new Size(460, 28),
                BackColor = Ui.Surface,
                ForeColor = Ui.Text,
                BorderStyle = BorderStyle.FixedSingle,
                Font = Ui.Font(9.5f, FontStyle.Regular),
            };

            var lblType = new Label { Text = "适配器类型", ForeColor = Ui.Muted, Font = Ui.Font(9f, FontStyle.Regular), AutoSize = false, Size = new Size(96, 24), TextAlign = ContentAlignment.MiddleLeft, Location = new Point(20, 118) };
            typeBox = new ComboBox
            {
                Location = new Point(120, 114),
                Size = new Size(300, 28),
                // 可输入 + 自动补全：适配器一多靠滚轮找人太费劲，打中文名就能筛到
                DropDownStyle = ComboBoxStyle.DropDown,
                AutoCompleteMode = AutoCompleteMode.SuggestAppend,
                AutoCompleteSource = AutoCompleteSource.ListItems,
                MaxDropDownItems = 12,
                FlatStyle = FlatStyle.Flat,
                BackColor = Ui.Surface,
                ForeColor = Ui.Text,
                Font = Ui.Font(9.5f, FontStyle.Regular),
            };
            foreach (var a in adapters) typeBox.Items.Add(a);
            int idx = 0;
            for (int i = 0; i < adapters.Count; i++) if (adapters[i].Type == type) idx = i;
            if (adapters.Count > 0) typeBox.SelectedIndex = idx;

            chk = new CheckBox
            {
                Text = "启用",
                Checked = enabled,
                ForeColor = Ui.Text,
                AutoSize = true,
                Location = new Point(452, 118),
            };

            // 外层只负责画一圈固定的强调色边框，滚动发生在里面的 scroll 上
            var scrollBorder = new Panel
            {
                Location = new Point(20, 162),
                Size = new Size(580, 374),
                BackColor = Color.FromArgb(Theme.IsDark ? 96 : 150, Ui.Accent),
            };
            scroll = new Panel
            {
                Location = new Point(1, 1),
                Size = new Size(578, 372),
                BackColor = Ui.Surface,
                AutoScroll = true,
                Padding = new Padding(1),
            };
            scrollBorder.Controls.Add(scroll);

            err = new Label
            {
                ForeColor = Ui.Red,
                Font = Ui.Font(8.5f, FontStyle.Regular),
                AutoSize = false,
                Size = new Size(350, 36),
                Location = new Point(20, 550),
                Text = "",
            };

            var ok = new RButton(title == "新增账号" ? "确认添加" : "保存修改") { Size = new Size(96, 34), Location = new Point(504, 550) };
            var cancel = new RButton("取消") { Size = new Size(92, 34), Back = Ui.Surface2, BackHover = Ui.Hover, TextColor = Ui.Text, Location = new Point(402, 550) };
            ok.Click += delegate { Commit(); };
            cancel.Click += delegate { DialogResult = DialogResult.Cancel; Close(); };

            Paint += delegate(object s, PaintEventArgs e)
            {
                using (var p = new Pen(Ui.Border))
                    e.Graphics.DrawLine(p, 18, 62, ClientSize.Width - 18, 62);
            };

            Controls.Add(titleLabel);
            Controls.Add(lblName);
            Controls.Add(nameBox);
            Controls.Add(lblType);
            Controls.Add(typeBox);
            Controls.Add(chk);
            Controls.Add(scrollBorder);
            Controls.Add(err);
            Controls.Add(ok);
            Controls.Add(cancel);
            AcceptButton = null;
            CancelButton = null;
            KeyPreview = true;
            KeyDown += delegate(object s, KeyEventArgs e)
            {
                if (e.KeyCode == Keys.Escape) { DialogResult = DialogResult.Cancel; Close(); }
            };

            typeBox.SelectedIndexChanged += delegate { if (!building) BuildFields(); };
            BuildFields();
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            nameBox.Focus();
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try { int v = Theme.IsDark ? 1 : 0; DwmSetWindowAttribute(Handle, 20, ref v, 4); } catch { }
        }

        AdapterDef CurrentAdapter()
        {
            var hit = typeBox.SelectedItem as AdapterDef;
            if (hit != null) return hit;
            // 下拉改成可输入检索后，手敲的字不一定是列表项；这里按中文名/目录名回找，别让保存直接失败
            var text = (typeBox.Text ?? "").Trim();
            if (text.Length == 0) return null;
            foreach (var a in adapters)
                if (a.ToString() == text || a.Type == text) return a;
            foreach (var a in adapters)
                if (a.ToString().IndexOf(text, StringComparison.OrdinalIgnoreCase) >= 0) return a;
            return null;
        }

        void BuildFields()
        {
            building = true;
            scroll.SuspendLayout();
            scroll.Controls.Clear();
            scroll.AutoScrollPosition = new Point(0, 0);
            controls.Clear();
            numberBoxes.Clear();

            var def = CurrentAdapter();
            if (def == null || def.Fields.Count == 0)
            {
                var empty = new Label { Text = "这个适配器没有额外参数。", ForeColor = Ui.Dim, AutoSize = true, Location = new Point(14, 12) };
                scroll.Controls.Add(empty);
                building = false;
                scroll.ResumeLayout();
                return;
            }

            // 控制台表单的排版：左列标签，右列输入框；按 schema 的 group 分段，
            // 普通字段直接显示，advanced 字段统一收进可展开的「高级选项」。
            int y = 10;
            int labelX = 14;
            int labelW = 108;
            int fieldX = 128;
            int fieldW = Math.Max(200, scroll.ClientSize.Width - fieldX - 26);

            var groupOrder = new List<AdapterGroup>();
            for (int i = 0; i < def.Groups.Count; i++) groupOrder.Add(def.Groups[i]);
            if (groupOrder.Count == 0)
            {
                var g = new AdapterGroup();
                g.Key = "default";
                groupOrder.Add(g);
            }
            // schema 里出现了未在 groups 中声明的 group 时，补到末尾，避免字段丢失。
            foreach (var f in def.Fields)
            {
                bool found = false;
                foreach (var g in groupOrder) if (g.Key == f.Group) { found = true; break; }
                if (!found)
                {
                    var g = new AdapterGroup();
                    g.Key = f.Group;
                    g.Label = f.Group;
                    groupOrder.Add(g);
                }
            }

            foreach (var g in groupOrder)
            {
                var plain = new List<AdapterField>();
                foreach (var f in def.Fields)
                    if (!f.Advanced && f.Group == g.Key) plain.Add(f);
                if (plain.Count == 0) continue;

                if (g.Label.Length > 0)
                {
                    var head = new Label
                    {
                        Text = g.Label,
                        ForeColor = Ui.Muted,
                        Font = Ui.Font(8.5f, FontStyle.Bold),
                        AutoSize = false,
                        Size = new Size(labelW + fieldW, 22),
                        TextAlign = ContentAlignment.MiddleLeft,
                        Location = new Point(labelX, y),
                    };
                    scroll.Controls.Add(head);
                    y += 24;
                }
                foreach (var f in plain) y = BuildFieldRow(scroll, f, y, labelX, labelW, fieldX, fieldW);
            }

            var advFields = new List<AdapterField>();
            foreach (var f in def.Fields) if (f.Advanced) advFields.Add(f);
            if (advFields.Count > 0)
            {
                // 高级字段直接排在后面，不再做「折叠面板 + 绝对定位」那一套：
                // 折叠面板在不同 DPI/字体缩放下位置算不准，会在标题和字段之间留一大块空白。
                y += 6;
                var advHeader = new Label
                {
                    Text = "高级选项",
                    ForeColor = Ui.Muted,
                    Font = Ui.Font(9f, FontStyle.Bold),
                    AutoSize = false,
                    Size = new Size(labelW + fieldW, 22),
                    TextAlign = ContentAlignment.MiddleLeft,
                    Location = new Point(labelX, y),
                };
                scroll.Controls.Add(advHeader);
                y += 24;
                foreach (var f in advFields) y = BuildFieldRow(scroll, f, y, labelX, labelW, fieldX, fieldW);
                y += 4;
            }

            building = false;
            scroll.ResumeLayout();
            scroll.AutoScrollPosition = new Point(0, 0);
        }

        /// <summary>
        /// 执行适配器声明的动作：跑 van <command> <args...>，把结果按 fill 映射回表单字段。
        /// 桌面端不认识任何具体适配器，配置项全部由适配器自带的清单决定。
        /// </summary>
        void RunAdapterAction(AdapterField f)
        {
            if (homeDir.Length == 0 || !Directory.Exists(homeDir))
            {
                err.ForeColor = Ui.Red;
                err.Text = "找不到框架目录，无法执行：" + f.Label;
                return;
            }
            var ask = MessageBox.Show(this,
                f.ActionConfirm.Length > 0 ? f.ActionConfirm : ("要执行「" + f.Label + "」吗？"),
                f.ActionTitle.Length > 0 ? f.ActionTitle : f.Label,
                MessageBoxButtons.OKCancel, MessageBoxIcon.Warning);
            if (ask != DialogResult.OK) return;

            var botId = nameBox.Text.Trim();
            var args = new List<string>();
            args.Add(f.ActionCommand);
            foreach (var a in f.ActionArgs) args.Add(a.Replace("${botId}", botId));

            using (var runner = new ActionRunnerForm(homeDir,
                f.ActionTitle.Length > 0 ? f.ActionTitle : f.Label,
                f.Help, args.ToArray()))
            {
                runner.ShowDialog(this);
                var ok = MiniJson.Bool(runner.Result, "ok", false);
                if (ok)
                {
                    foreach (var kv in f.ActionFill)
                    {
                        Control c;
                        if (!controls.TryGetValue(kv.Value, out c) || !(c is TextBox)) continue;
                        var text = MiniJson.Str(runner.Result, kv.Key, "");
                        if (text.Length == 0) continue;
                        var box = (TextBox)c;
                        // 密钥这类机密字段直接覆盖；其它字段留空才填
                        if (kv.Value == "key" || box.Text.Trim().Length == 0) box.Text = text;
                    }
                    err.ForeColor = Ui.Green;
                    err.Text = f.ActionDoneText;
                }
                else if (runner.ResultError.Length > 0)
                {
                    err.ForeColor = Ui.Red;
                    err.Text = "执行失败：" + runner.ResultError;
                }
            }
        }

        int BuildFieldRow(Control parent, AdapterField f, int y, int labelX, int labelW, int fieldX, int fieldW)
        {
            // 动作字段：一整行按钮（适配器声明要做什么，桌面端只负责跑）
            if (f.Type == "action")
            {
                int w = Math.Min(fieldW, 240);
                var btn = new RButton(f.Label.Length > 0 ? f.Label : "执行")
                {
                    Size = new Size(w, 34),
                    Location = new Point(fieldX, y),
                };
                var spec = f;
                btn.Click += delegate { RunAdapterAction(spec); };
                parent.Controls.Add(btn);
                if (f.Help.Length > 0)
                {
                    var tipFont = Ui.Font(8f, FontStyle.Regular);
                    int hh = HelpHeight(f.Help, fieldW, tipFont);
                    var tip = new Label
                    {
                        Text = f.Help,
                        ForeColor = Ui.Dim,
                        Font = tipFont,
                        AutoSize = false,
                        Size = new Size(fieldW, hh),
                        Location = new Point(fieldX, y + 38),
                    };
                    parent.Controls.Add(tip);
                    return y + 38 + hh + 6;
                }
                return y + 40;
            }

            string caption = f.Label + (f.Required ? " *" : "");
            var lab = new Label
            {
                Text = caption,
                ForeColor = f.Required ? Ui.Text : Ui.Muted,
                Font = Ui.Font(8.75f, FontStyle.Regular),
                AutoSize = false,
                Size = new Size(labelW, 26),
                TextAlign = ContentAlignment.MiddleLeft,
                Location = new Point(labelX, y + 1),
            };
            parent.Controls.Add(lab);

            if (f.Type == "boolean")
            {
                var box = new CheckBox
                {
                    Checked = MiniJson.Bool(current, f.Key, f.Default is bool ? (bool)f.Default : false),
                    ForeColor = Ui.Text,
                    AutoSize = true,
                    Location = new Point(fieldX, y + 6),
                };
                box.Text = "";
                parent.Controls.Add(box);
                controls[f.Key] = box;
                y += 38;
            }
            else if (f.Type == "select")
            {
                var cb = new ComboBox
                {
                    Location = new Point(fieldX, y),
                    Size = new Size(fieldW, 28),
                    DropDownStyle = ComboBoxStyle.DropDownList,
                    FlatStyle = FlatStyle.Flat,
                    BackColor = Ui.Surface,
                    ForeColor = Ui.Text,
                    Font = Ui.Font(9f, FontStyle.Regular),
                };
                for (int i = 0; i < f.OptionValues.Count; i++)
                    cb.Items.Add(new OptionItem(f.OptionValues[i], f.OptionLabels[i]));
                string cur = MiniJson.Str(current, f.Key, f.Default != null ? Convert.ToString(f.Default) : "");
                int sel = 0;
                for (int i = 0; i < f.OptionValues.Count; i++) if (f.OptionValues[i] == cur) sel = i;
                if (cb.Items.Count > 0) cb.SelectedIndex = sel;
                parent.Controls.Add(cb);
                controls[f.Key] = cb;
                y += 38;
            }
            else
            {
                var tb = new TextBox
                {
                    Location = new Point(fieldX, y),
                    Size = new Size(fieldW, 28),
                    BackColor = Ui.Surface,
                    ForeColor = Ui.Text,
                    BorderStyle = BorderStyle.FixedSingle,
                    Font = Ui.Font(9f, FontStyle.Regular),
                    Text = ValueText(f),
                };
                if (f.Type == "number") numberBoxes[f.Key] = tb;
                parent.Controls.Add(tb);
                controls[f.Key] = tb;
                y += 38;
            }

            if (f.Help.Length > 0)
            {
                var hpFont = Ui.Font(7.75f, FontStyle.Regular);
                int hh = HelpHeight(f.Help, fieldW, hpFont);
                var hp = new Label
                {
                    Text = f.Help,
                    ForeColor = Ui.Dim,
                    Font = hpFont,
                    AutoSize = false,
                    Size = new Size(fieldW, hh),
                    Location = new Point(fieldX, y - 2),
                };
                parent.Controls.Add(hp);
                y += hh + 2;
            }
            y += 5;
            return y;
        }

        /// <summary>帮助文字实际占几行就留几行高，避免长句压到下一个字段上</summary>
        int HelpHeight(string text, int width, Font font)
        {
            if (string.IsNullOrEmpty(text)) return 0;
            var sz = TextRenderer.MeasureText(text, font, new Size(width, 0),
                TextFormatFlags.WordBreak | TextFormatFlags.NoPadding | TextFormatFlags.TextBoxControl);
            return Math.Max(16, sz.Height);
        }

        string ValueText(AdapterField f)
        {
            object v;
            if (current.TryGetValue(f.Key, out v) && v != null)
            {
                if (v is bool) return ((bool)v) ? "true" : "false";
                if (v is double)
                {
                    double d = (double)v;
                    if (d == Math.Floor(d)) return ((long)d).ToString();
                    return d.ToString();
                }
                return Convert.ToString(v);
            }
            if (f.Default != null)
            {
                if (f.Default is bool) return ((bool)f.Default) ? "true" : "false";
                if (f.Default is double) return Convert.ToString(f.Default);
                return Convert.ToString(f.Default);
            }
            return f.Type == "list" ? "" : "";
        }

        void Commit()
        {
            err.Text = "";
            var n = nameBox.Text.Trim();
            if (n.Length == 0) { err.Text = "账号名称不能为空"; return; }
            var def = CurrentAdapter();
            if (def == null) { err.Text = "请选择适配器"; return; }

            var fields = new Dictionary<string, object>();
            foreach (var f in def.Fields)
            {
                Control c;
                if (!controls.TryGetValue(f.Key, out c)) continue;
                object val = null;
                if (c is CheckBox) val = ((CheckBox)c).Checked;
                else if (c is ComboBox)
                {
                    var oi = ((ComboBox)c).SelectedItem as OptionItem;
                    val = oi != null ? oi.Value : null;
                }
                else
                {
                    string txt = c.Text.Trim();
                    if (f.Type == "list")
                    {
                        val = txt.Length == 0 ? "" : txt;
                    }
                    else if (f.Type == "number")
                    {
                        if (txt.Length == 0) val = null;
                        else
                        {
                            double d;
                            if (!double.TryParse(txt, out d)) { err.Text = f.Label + " 要填数字"; return; }
                            if (f.Min.HasValue && d < f.Min.Value) { err.Text = f.Label + " 不能小于 " + f.Min.Value; return; }
                            if (f.Max.HasValue && d > f.Max.Value) { err.Text = f.Label + " 不能大于 " + f.Max.Value; return; }
                            val = d;
                        }
                    }
                    else val = txt.Length == 0 ? null : txt;
                }

                if (f.Required)
                {
                    bool empty = val == null || (val is string && ((string)val).Length == 0);
                    if (empty) { err.Text = "请填写 " + f.Label; return; }
                    if (val is string && f.Pattern.Length > 0)
                    {
                        try
                        {
                            if (!Regex.IsMatch((string)val, f.Pattern)) { err.Text = f.Label + " 格式不对"; return; }
                        }
                        catch { }
                    }
                }
                fields[f.Key] = val;
            }

            ResultName = n;
            ResultType = def.Type;
            ResultEnabled = chk.Checked;
            ResultFields = fields;
            DialogResult = DialogResult.OK;
            Close();
        }

        class OptionItem
        {
            public string Value;
            public string Label;
            public OptionItem(string v, string l) { Value = v; Label = l; }
            public override string ToString() { return Label; }
        }
    }
}
