// 把 MiniJson 解析出来的对象再写回 JSON（改 config.json 用）
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace VanBotDesktop
{
    public static class JsonWrite
    {
        public static string Serialize(object v)
        {
            var sb = new StringBuilder();
            Write(sb, v, 0);
            sb.Append("\r\n");
            return sb.ToString();
        }

        static void Pad(StringBuilder sb, int n)
        {
            for (int i = 0; i < n; i++) sb.Append("  ");
        }

        static void Write(StringBuilder sb, object v, int ind)
        {
            if (v == null) { sb.Append("null"); return; }
            if (v is string) { Quote(sb, (string)v); return; }
            if (v is bool) { sb.Append(((bool)v) ? "true" : "false"); return; }

            var map = v as Dictionary<string, object>;
            if (map != null)
            {
                if (map.Count == 0) { sb.Append("{}"); return; }
                sb.Append("{\r\n");
                int i = 0;
                foreach (var kv in map)
                {
                    Pad(sb, ind + 1);
                    Quote(sb, kv.Key);
                    sb.Append(": ");
                    Write(sb, kv.Value, ind + 1);
                    if (++i < map.Count) sb.Append(',');
                    sb.Append("\r\n");
                }
                Pad(sb, ind);
                sb.Append('}');
                return;
            }

            var list = v as List<object>;
            if (list != null)
            {
                if (list.Count == 0) { sb.Append("[]"); return; }
                sb.Append("[\r\n");
                for (int k = 0; k < list.Count; k++)
                {
                    Pad(sb, ind + 1);
                    Write(sb, list[k], ind + 1);
                    if (k < list.Count - 1) sb.Append(',');
                    sb.Append("\r\n");
                }
                Pad(sb, ind);
                sb.Append(']');
                return;
            }

            if (v is double)
            {
                double d = (double)v;
                if (d == Math.Floor(d) && Math.Abs(d) < 1e15)
                    sb.Append(((long)d).ToString(CultureInfo.InvariantCulture));
                else
                    sb.Append(d.ToString("R", CultureInfo.InvariantCulture));
                return;
            }

            sb.Append(Convert.ToString(v, CultureInfo.InvariantCulture));
        }

        static void Quote(StringBuilder sb, string s)
        {
            sb.Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
        }
    }
}
