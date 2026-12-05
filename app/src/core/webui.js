// WebUI 控制台（零依赖，内置 http + SSE 实时推送 + 单页前端）
// 功能：系统概览、实时消息日志、运行日志、机器人管理（表单化配置）、
//       适配器市场、插件管理、统计图表。移动端底部标签栏适配。
import http from "http";
import net from "node:net";
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync, renameSync, cpSync, appendFileSync, statSync } from "fs";
import { resolve, join, dirname } from "path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { execSync, spawn } from "child_process";
import { globalBus } from "./eventBus.js";
import { buildDesktopStatus } from "./desktopStatus.js";
import { APP_ROOT, DEV_DIR, PLUGIN_DIR } from "./paths.js";
import { get_bot } from "./botRegistry.js";
import { isSafeName, safeJoin, filterSafeDependencies } from "./pathSafety.js";
import { sha256Hex } from "./integrity.js";
import { scanPluginSource } from "./securityScan.js";
import { isLoopbackAddress, isLoopbackHost, loadPasswordRecord, parseCookie, savePasswordRecord, validatePassword, verifyPassword, } from "./webuiAuth.js";
import { describeAi, generateDevPlugin, normalizeAiPatch, probeAi } from "./aiDev.js";
import { DEV_ENTRY_JS, DEV_ENTRY_TS, DEV_MAX_FILES, DEV_MAX_FILE_BYTES, devFilePath, devPluginDir, isSafeDevFilePath, isSafeDevPluginName, listDevPlugins, readDevPlugin, readDevPluginFile, removeDevPlugin, removeDevPluginFile, writeDevPluginFile, } from "./devPlugins.js";
// ─── 认证 ──────────────────────────────────────────────────────────
// 两种模式：
// 1. 密码模式（默认）：首次访问引导设置密码（scrypt 哈希存盘），登录后签发
//    HttpOnly 会话 Cookie，后续请求不再传输密码。
// 2. 静态令牌（config.webui.token）：可选，供脚本/自动化免登录调用。
const SESSION_COOKIE = "van_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LOGIN_FAILURES = 5;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
// 静态令牌校验：Authorization: Bearer / X-Van-Token / ?token=
function tokenMatches(req, urlObj, token) {
    let provided = "";
    const header = req.headers["x-van-token"];
    if (typeof header === "string")
        provided = header;
    if (!provided) {
        const auth = req.headers.authorization;
        if (typeof auth === "string" && auth.startsWith("Bearer "))
            provided = auth.slice(7);
    }
    if (!provided)
        provided = urlObj.searchParams.get("token") ?? "";
    if (!provided || provided.length !== token.length)
        return false;
    try {
        return timingSafeEqual(Buffer.from(provided), Buffer.from(token));
    }
    catch {
        return false;
    }
}
// ─── 消息环形缓冲区 ───────────────────────────────────────────────
const MAX_MESSAGES = 500;
const messageLog = [];
// 桌面壳日志桥：把 WebUI 实时消息（收发）追加到本地 JSONL，桌面端只读此文件，
// 不需要登录 WebUI，也不会把会话密码/令牌暴露给壳。
const DESKTOP_EVENT_FILE = join(APP_ROOT, "data", "logs", "webui-events.jsonl");

/**
 * 跑适配器自带脚本（config.schema.json 里 type:"action" 声明的那些按钮）。
 * 框架只负责按声明调用 `van exec <脚本> …`，不知道脚本里是微信还是别的什么。
 * 返回 { code, stdout, stderr, result }，result 是脚本最后打印的 __RESULT__ {json}。
 */
function runAdapterScript(args, timeoutMs = 600000) {
    return new Promise((resolveP) => {
        const nodeExe = existsSync(join(APP_ROOT, "runtime", "node.exe"))
            ? join(APP_ROOT, "runtime", "node.exe")
            : "node";
        const tsx = join(APP_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
        const van = join(APP_ROOT, "bin", "van.mjs");
        const argv = existsSync(tsx) ? [tsx, van, "exec", ...args] : [van, "exec", ...args];
        let child;
        try {
            child = spawn(nodeExe, argv, { cwd: APP_ROOT, windowsHide: true });
        }
        catch (e) {
            resolveP({ code: -1, stdout: "", stderr: String(e?.message ?? e), result: null });
            return;
        }
        let out = "", err = "";
        // 脚本的 stdout/stderr 也接进运行日志：按钮执行的进度、二维码都能在「日志」页看到
        let outBuf = "", errBuf = "";
        const flushLines = (buf, level) => {
            const lines = buf.split(/\r?\n/);
            const rest = lines.pop() || "";
            for (const line of lines)
                pushLog(level, line);
            return rest;
        };
        child.stdout.on("data", (d) => {
            const chunk = d.toString("utf8");
            out += chunk;
            if (out.length > 400000)
                out = out.slice(-300000);
            outBuf = flushLines(outBuf + chunk, "info");
        });
        child.stderr.on("data", (d) => {
            const chunk = d.toString("utf8");
            err += chunk;
            if (err.length > 100000)
                err = err.slice(-80000);
            errBuf = flushLines(errBuf + chunk, "warn");
        });
        const timer = setTimeout(() => { try { child.kill(); } catch { /* 已退出 */ } }, timeoutMs);
        child.on("error", (e) => {
            clearTimeout(timer);
            resolveP({ code: -1, stdout: out, stderr: err + "\n" + String(e?.message ?? e), result: null });
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            if (outBuf)
                pushLog("info", outBuf);
            if (errBuf)
                pushLog("warn", errBuf);
            let result = null;
            const m = out.match(/^__RESULT__\s*(\{[\s\S]*\})\s*$/m);
            if (m) {
                try {
                    result = JSON.parse(m[1]);
                }
                catch { /* 解析失败就当没结果 */ }
            }
            resolveP({ code, stdout: out, stderr: err, result });
        });
    });
}
function writeDesktopEvent(entry) {
    try {
        mkdirSync(dirname(DESKTOP_EVENT_FILE), { recursive: true });
        try {
            if (statSync(DESKTOP_EVENT_FILE).size > 12 * 1024 * 1024)
                writeFileSync(DESKTOP_EVENT_FILE, "");
        }
        catch { /* 文件尚不存在 */ }
        appendFileSync(DESKTOP_EVENT_FILE, JSON.stringify({ type: "message", data: entry }) + "\n", "utf8");
    }
    catch { /* 桌面日志桥失败不影响 WebUI */ }
}
let msgSeq = 0;
// 展示用：把消息段转成一行摘要。标签统一用段类型名（英文），
// 方便和代码/JSON 对照；完整内容看「点击查看详情」。
function eventToText(event) {
    const parts = [];
    for (const seg of event.message ?? []) {
        if (seg.type === "text")
            parts.push(seg.data.text ?? "");
        else if (seg.type === "image")
            parts.push("[image]");
        else if (seg.type === "voice" || seg.type === "audio" || seg.type === "record")
            parts.push("[voice]");
        else if (seg.type === "video")
            parts.push("[video]");
        else if (seg.type === "file")
            parts.push(`[file:${seg.data.name ?? ""}]`);
        else if (seg.type === "emoji" || seg.type === "face")
            parts.push(`[face:${seg.data.id ?? seg.data.text ?? ""}]`);
        else if (seg.type === "at")
            parts.push(`@${seg.data.qq ?? seg.data.name ?? ""}`);
        else if (seg.type === "reply")
            parts.push("[reply]");
        else if (seg.type === "forward" || seg.type === "node")
            parts.push("[forward]");
        else if (seg.type === "button")
            parts.push(`[button:${seg.data.text ?? seg.data.label ?? ""}]`);
        else
            parts.push(`[${seg.type}]`);
    }
    const text = parts.join("");
    if (text)
        return text;
    // 无消息段的事件（按钮交互 / 各类通知）：给出可读摘要，避免统一显示成“(空)”
    const raw = (event.raw ?? {});
    if (event.postType === "notice") {
        const nt = String(raw.notice_type ?? "notice");
        const st = raw.sub_type ? String(raw.sub_type) : "";
        const button = String(raw.resolved?.button_data ?? raw.resolved?.data ?? "");
        const label = nt === "interaction"
            ? `[interaction${st ? `/${st}` : ""}]`
            : `[notice/${nt}${st ? `/${st}` : ""}]`;
        return button ? `${label} ${button}` : `${label}`;
    }
    return "(空)";
}
// 详情用元数据：控制单条体积，避免 500 条历史把内存吃穿。
// 超限时保留长度和前缀，前端标明“已截断”，不伪装成完整 JSON。
const META_LIMIT = 4000;
function clipMeta(value, limit = META_LIMIT) {
    if (value === null || value === undefined)
        return undefined;
    try {
        const json = JSON.stringify(value);
        if (json.length <= limit)
            return value;
        return { __truncated: true, chars: json.length, preview: json.slice(0, limit) };
    }
    catch {
        return undefined;
    }
}
// 消息段专用裁剪：保留「段数组 + 每段 type」的结构，只把超长的字符串字段
// （如 QQ 图片的 base64://）替换成可读的截断标记。
// 这样前端永远能按 type 渲染成 chip；整段 clip 会把数组变成对象，导致 chip 消失。
const SEG_FIELD_LIMIT = 400;
function clipSegments(value) {
    if (!Array.isArray(value))
        return [];
    return value.slice(0, 40).map((seg) => {
        if (!seg || typeof seg !== "object")
            return seg;
        const src = seg;
        const data = {};
        if (src.data && typeof src.data === "object") {
            for (const [k, v] of Object.entries(src.data)) {
                if (typeof v === "string" && v.length > SEG_FIELD_LIMIT) {
                    data[k] = { __truncated: true, chars: v.length, preview: v.slice(0, 160) };
                }
                else {
                    data[k] = v;
                }
            }
        }
        const segOut = { type: src.type ?? "text", data };
        if (Array.isArray(src.capabilities) && src.capabilities.length)
            segOut.capabilities = src.capabilities;
        return segOut;
    });
}
globalBus.on("*", (eventName, event) => {
    if (!event || typeof event !== "object")
        return;
    const isOut = eventName === "message_sent";
    const type = isOut ? "message_sent" : (event.postType ?? eventName);
    if (type === "meta_event" && event.raw?.meta_event_type === "heartbeat")
        return;
    const entry = {
        id: ++msgSeq,
        time: event.time ?? Math.floor(Date.now() / 1000),
        botId: event.botId ?? "",
        type,
        direction: isOut ? "out" : "in",
        userId: String(event.userId ?? ""),
        groupId: event.groupId ? String(event.groupId) : undefined,
        nickname: event.raw?.sender?.nickname ?? event.raw?.nickname ?? undefined,
        content: eventToText(event),
        rawType: event.raw?.message_type ?? undefined,
        scene: event.raw?.scene ? String(event.raw.scene) : undefined,
        segments: clipSegments(event.message ?? []),
        raw: clipMeta(event.raw ?? {}, META_LIMIT),
    };
    messageLog.push(entry);
    if (messageLog.length > MAX_MESSAGES)
        messageLog.shift();
    broadcast({ type: "message", data: entry });
    writeDesktopEvent(entry);
});
// ─── 运行日志捕获 ─────────────────────────────────────────────────
const MAX_LOGS = 1000;
const runLog = [];
let logSeq = 0;
const sseClients = new Set();
// 统一入口：控制台输出和适配器脚本（按钮）输出都汇到同一份运行日志，前端「日志」页实时可见
function pushLog(level, text) {
    const line = String(text ?? "");
    if (!line)
        return;
    const entry = { id: ++logSeq, time: new Date().toLocaleTimeString(), level, text: line };
    runLog.push(entry);
    if (runLog.length > MAX_LOGS)
        runLog.shift();
    broadcast({ type: "log", data: entry });
}
function captureLog(level, original) {
    return (...args) => {
        original(...args);
        const text = args.map(a => {
            if (typeof a === "string")
                return a;
            try {
                return JSON.stringify(a);
            }
            catch {
                return String(a);
            }
        }).join(" ");
        pushLog(level, text);
    };
}
const origLog = console.log.bind(console);
const origWarn = console.warn.bind(console);
const origError = console.error.bind(console);
console.log = captureLog("info", origLog);
console.warn = captureLog("warn", origWarn);
console.error = captureLog("error", origError);
// ─── SSE 广播 ─────────────────────────────────────────────────────
function broadcast(msg) {
    const payload = `data: ${JSON.stringify(msg)}\n\n`;
    for (const res of sseClients) {
        try {
            res.write(payload);
        }
        catch {
            sseClients.delete(res);
        }
    }
}
// ─── 统计（按小时聚合收发） ────────────────────────────────────────
const hourlyStats = new Map();
function hourKey(ts) {
    const d = new Date(ts * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:00`;
}
globalBus.on("*", (_eventName, event) => {
    if (!event || typeof event !== "object")
        return;
    const isOut = _eventName === "message_sent";
    if (isOut || _eventName === "group_message" || _eventName === "private_message") {
        const key = hourKey(event.time ?? Math.floor(Date.now() / 1000));
        const cur = hourlyStats.get(key) ?? { received: 0, sent: 0 };
        if (isOut)
            cur.sent++;
        else
            cur.received++;
        hourlyStats.set(key, cur);
    }
});
// ─── 社区源代理 ────────────────────────────────────────────────────
function getConfigPath() { return join(APP_ROOT, "config.json"); }
function readConfig() {
    try {
        return JSON.parse(readFileSync(getConfigPath(), "utf-8"));
    }
    catch {
        return {};
    }
}
function adapterApiBase() {
    const cfg = readConfig();
    return String(cfg.adapterApi ?? "").trim().replace(/\/$/, "");
}
function pluginApiBase() {
    const cfg = readConfig();
    return String(cfg.pluginApi ?? "").trim().replace(/\/$/, "");
}
// 内核与 addon 共用 src/ 布局：开发态是 TS 源码，发布包是同一布局的编译产物，
// 适配器统一装在 src/adapter（addon 内部以 ../src/adapter/base.js 引用内核）
function adapterDirPath() {
    return join(APP_ROOT, "src", "adapter");
}
async function fetchJson(url) {
    if (!url)
        throw new Error("未配置市场源地址");
    const res = await fetch(url, { headers: { "User-Agent": "VanBot.Core-WebUI" }, signal: AbortSignal.timeout(15000) });
    if (!res.ok)
        throw new Error(`HTTP ${res.status}`);
    return res.json();
}
function installedAdapterTypes() {
    const dir = adapterDirPath();
    if (!existsSync(dir))
        return [];
    return readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() &&
        (existsSync(join(dir, d.name, "client.ts")) || existsSync(join(dir, d.name, "client.js"))))
        .map((d) => d.name);
}
// 适配器配置清单：只读 src/adapter/<type>/config.schema.json，绝不加载适配器模块
// （加载会执行适配器代码，第三方适配器缺依赖时还会直接抛错）
function adapterConfigSchema(type) {
    if (!type || !isSafeName(type))
        return null;
    const file = join(adapterDirPath(), type, "config.schema.json");
    if (!existsSync(file))
        return null;
    try {
        const parsed = JSON.parse(readFileSync(file, "utf-8"));
        if (!parsed || !Array.isArray(parsed.fields))
            return null;
        return parsed;
    }
    catch (e) {
        console.error(`[webui] 配置清单解析失败 ${file}: ${e.message}`);
        return null;
    }
}
// 服务端二次校验：前端表单会校验，但手改「高级(JSON)」或直接调接口也绕不过这里
function validateBotCfg(cfg) {
    const schema = adapterConfigSchema(String(cfg?.type ?? ""));
    if (!schema)
        return [];
    const errors = [];
    for (const f of schema.fields) {
        const v = cfg[f.key];
        const label = f.label || f.key;
        if (f.required && (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length))) {
            errors.push(`${label} 必填`);
            continue;
        }
        if (v === undefined || v === null || v === "")
            continue;
        // config.json 里的 ${ENV} 占位符在运行时会展开，编辑时不能按字面量做格式校验
        if (typeof v === "string" && v.includes("${"))
            continue;
        if (f.type === "list" && !Array.isArray(v)) {
            errors.push(`${label} 必须是数组`);
            continue;
        }
        if (f.type === "number") {
            const n = Number(v);
            if (!Number.isFinite(n)) {
                errors.push(`${label} 必须是数字`);
                continue;
            }
            if (typeof f.min === "number" && n < f.min)
                errors.push(`${label} 不能小于 ${f.min}`);
            if (typeof f.max === "number" && n > f.max)
                errors.push(`${label} 不能大于 ${f.max}`);
        }
        if (f.pattern && typeof v === "string" && f.pattern.length <= 200 && v.length <= 10000) {
            try {
                if (!new RegExp(f.pattern).test(v))
                    errors.push(`${label} 格式不符（应匹配 ${f.pattern}）`);
            }
            catch {
                /* 清单里的正则有误，忽略，别卡住添加流程 */
            }
        }
        if (f.type === "select" && Array.isArray(f.options)) {
            const allowed = f.options.map((o) => (typeof o === "string" ? o : o.value));
            if (allowed.length && !allowed.includes(v))
                errors.push(`${label} 只能是 ${allowed.join(" / ")}`);
        }
    }
    return errors;
}
function installedPlugins() {
    const dir = PLUGIN_DIR;
    if (!existsSync(dir))
        return [];
    return readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile() && /\.(ts|js)$/.test(d.name))
        .map((d) => d.name.replace(/\.(ts|js)$/, ""));
}
// ─── 开发页（在网页里写插件） ──────────────────────────────────────
// 这是整个 WebUI 唯一「能把代码落到本机执行」的写接口（插件即代码）。
// 三道硬闸，缺一条都不能上：
// 1) 只接受回环地址（webui.host 配成 0.0.0.0 时外部也写不进来）；
// 2) 插件名必须过 isSafeName（顺带挡住路径穿越）；
// 3) 落盘前必须过语法校验 + definePlugin 契约校验。
const DEV_CODE_LIMIT = 200 * 1024;
const DEV_HISTORY_KEEP = 5;
function devHistoryRoot() {
    return join(APP_ROOT, "data", "dev", "history");
}
// 内置模板：都必须是能直接跑通的真实代码
// 开发区插件在 plugin/dev/<名字>/index.ts，相对内核 app/src 深三层，所以内核引用是 ../../../src/core/...
const DEV_IMPORT = `import { definePlugin } from "../../../src/core/pluginContext.js"`;
const DEV_READ_TEXT = `      const text = (event.message ?? [])
        .filter((s) => s.type === "text")
        .map((s) => String(s.data?.text ?? ""))
        .join("")`;
export const DEV_TEMPLATES = [
    {
        id: "hello",
        name: "最小骨架（ping → pong）",
        description: "收到 ping 回一句 pong，用来确认代码能加载、能收发",
        code: `${DEV_IMPORT}

export default definePlugin(
  {
    name: "my_plugin",
    version: "1.0.0",
    description: "收到 ping 回 pong",
  },
  (ctx) => ({
    onEvent: async (event) => {
${DEV_READ_TEXT}
      if (text.trim() !== "ping") return
      await ctx.reply(event, "pong")
    },
  }),
)
`,
    },
    {
        id: "keyword",
        name: "关键词自动回复（带冷却，防刷屏）",
        description: "精确/前缀匹配 + 同会话冷却 + 同用户去重，避免群里刷屏",
        code: `import { definePlugin } from "../../../src/core/pluginContext.js"

// 关键词表：命中规则是「整句相同」或「以该词开头」，不要改成 includes
const RULES: { match: string; reply: string }[] = [
  { match: "你好", reply: "你好呀！有什么可以帮你？" },
  { match: "帮助", reply: "试试发「你好」" },
  { match: "菜单", reply: "目前只有：你好 / 帮助 / 菜单" },
]

// 群聊里最关键的三条，缺一条都会刷屏：
// 1) 用精确或前缀匹配，不要 includes（一句话里带个「你好」就回，等于跟每个人对喊）
// 2) 同会话冷却：ctx.throttle 是内核提供的限流器，插件停用/热重载时自动清空
// 3) 同一用户冷却：防止单人连发三次触发三次回复
const SESSION_COOLDOWN_MS = 3000
const USER_COOLDOWN_MS = 10_000

export default definePlugin(
  {
    name: "my_plugin",
    version: "1.0.0",
    description: "关键词自动回复",
    requiresCapabilities: ["text"],
  },
  (ctx) => ({
    onEvent: async (event) => {
${DEV_READ_TEXT}
      if (!text) return
      // 忽略机器人自己发的消息，否则「回复里带关键词」会自己触发自己
      if (event.userId && event.selfId && event.userId === event.selfId) return
      const trimmed = text.trim()
      const session = event.groupId ?? event.userId ?? "unknown"
      for (const rule of RULES) {
        if (!(trimmed === rule.match || trimmed.startsWith(rule.match))) continue
        if (!ctx.throttle("session:" + session, SESSION_COOLDOWN_MS)) return
        if (!ctx.throttle("user:" + session + ":" + (event.userId ?? "unknown"), USER_COOLDOWN_MS)) return
        await ctx.reply(event, rule.reply)
        return
      }
    },
  }),
)
`,
    },
    {
        id: "split",
        name: "多文件示例：index.ts",
        description: "把关键词表拆到 rules.ts 的入口文件（配合下一个模板）",
        code: `import { definePlugin } from "../../../src/core/pluginContext.js"
import { RULES } from "./rules.js"

const SESSION_COOLDOWN_MS = 3000

export default definePlugin(
  {
    name: "my_plugin",
    version: "1.0.0",
    description: "多文件插件示例",
    requiresCapabilities: ["text"],
  },
  (ctx) => ({
    onEvent: async (event) => {
${DEV_READ_TEXT}
      if (!text) return
      const session = event.groupId ?? event.userId ?? "unknown"
      for (const rule of RULES) {
        if (text.trim() !== rule.match) continue
        if (!ctx.throttle("session:" + session, SESSION_COOLDOWN_MS)) return
        await ctx.reply(event, rule.reply)
        return
      }
    },
  }),
)
`,
    },
    {
        id: "split-rules",
        name: "多文件示例：rules.ts",
        description: "入口文件 import 的配套文件，单独保存为 rules.ts",
        code: `// 拆出来的关键词表：这个文件改了也会重新打包并热加载
export const RULES: { match: string; reply: string }[] = [
  { match: "你好", reply: "你好呀！有什么可以帮你？" },
  { match: "菜单", reply: "目前只有：你好 / 菜单" },
]
`,
    },
    {
        id: "timer",
        name: "定时任务",
        description: "用 ctx.setInterval 定时执行；插件卸载时定时器会被内核自动清理",
        code: `${DEV_IMPORT}

export default definePlugin(
  {
    name: "my_plugin",
    version: "1.0.0",
    description: "每 60 秒执行一次定时任务",
  },
  (ctx) => ({
    onEnable: () => {
      // 内核追踪的定时器：插件禁用/热重载时自动清除，不会泄漏
      ctx.setInterval(() => {
        console.log("[my_plugin] 定时任务运行中", new Date().toLocaleTimeString("zh-CN"))
        // 想主动发消息时，用 ctx.api 或保存 bot 引用后调用 bot.sendMsg
      }, 60_000)
    },
  }),
)
`,
    },
    {
        id: "api",
        name: "调用受控 API",
        description: "声明并调用内核代理 API（bot.list / plugin.list 等），未声明会被拒绝",
        code: `import { definePlugin } from "../../../src/core/pluginContext.js"

export default definePlugin(
  {
    name: "my_plugin",
    version: "1.0.0",
    description: "查询机器人列表并回显",
    requiresCapabilities: ["text"],
    apis: ["bot.list"],
  },
  (ctx) => ({
    onEvent: async (event) => {
${DEV_READ_TEXT}
      if (text.trim() !== "机器人") return
      try {
        const bots = ctx.api?.listBots?.() ?? []
        await ctx.reply(
          event,
          bots.length ? "当前机器人：" + bots.map((b) => b.botId).join("、") : "还没有机器人",
        )
      } catch (err) {
        await ctx.reply(event, "调用 API 失败：" + (err as Error).message)
      }
    },
  }),
)
`,
    },
];
// 语法校验：走包内 esbuild（tsx 的依赖），毫秒级出结果，比 tsc 快一个数量级
let devEsbuild = null;
export async function devSyntaxCheck(code) {
    try {
        devEsbuild ??= await import("esbuild");
    }
    catch {
        // 包内没有 esbuild 时降级：只做契约检查，不阻断保存
        return { ok: true, skipped: true, errors: [] };
    }
    try {
        await devEsbuild.transform(code, { loader: "ts", format: "esm", target: "es2022" });
        return { ok: true, errors: [] };
    }
    catch (e) {
        const list = Array.isArray(e?.errors) ? e.errors : [];
        return {
            ok: false,
            errors: list.length
                ? list.map((x) => ({
                    line: Number(x?.location?.line ?? 0),
                    column: Number(x?.location?.column ?? 0),
                    text: String(x?.text ?? ""),
                }))
                : [{ line: 0, column: 0, text: String(e?.message ?? e) }],
        };
    }
}
// ESM 契约：开发区按 ESM 加载（.mjs bundle），CommonJS 那套变量不存在。
// 不提前拦，用户会看到「语法没问题」但保存时炸 __dirname is not defined in ES module scope。
function stripCommentsAndStrings(code) {
    return code
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ")
        .replace(/`[^`]*`/g, '""')
        .replace(/"[^"\n]*"/g, '""')
        .replace(/'[^'\n]*'/g, "''");
}
export function devEsmIssue(code) {
    const bare = stripCommentsAndStrings(code);
    const cjs = /\b__dirname\b|\b__filename\b/.exec(bare);
    if (cjs) {
        return `用了 ${cjs[0]}：开发区按 ESM 加载，这个变量不存在；要定位插件自己的目录请用 new URL("./", import.meta.url)`;
    }
    if (/\bmodule\.exports\b|\bexports\.\w+\s*=/.test(bare)) {
        return "用了 module.exports / exports：入口请用 export default definePlugin(...)，其它文件用 export const";
    }
    if (/\brequire\s*\(/.test(bare)) {
        return "用了 require(...)：ESM 里请改成 import（读 json/文本用 fs/promises + new URL，别用 require）";
    }
    return null;
}
// 契约校验：贴进来的代码必须真的能被 pluginManager 接受，
// 否则「保存成功」但插件静默不加载，用户会以为功能坏了
export function devContractIssue(code) {
    if (!/export\s+default\s+definePlugin\s*\(/.test(code)) {
        return "缺少 `export default definePlugin(...)`：插件入口必须是 definePlugin 的返回值，否则不会被加载";
    }
    // 深度写错（../../../src 以外的路径）在 plugin/dev/ 下会解析到不存在的目录，运行时才炸，
    // 所以这里必须精确匹配，不能只看「有没有 core/pluginContext.js」
    if (!/from\s+["']\.\.\/\.\.\/\.\.\/src\/core\/pluginContext\.js["']/.test(code)) {
        return '内核引用不对：请写成 `import { definePlugin } from "../../../src/core/pluginContext.js"`（开发区在 plugin/dev/，不能改）';
    }
    return null;
}
// 备份整个插件目录（多文件一起存）：保留最近 N 版，方便贴错代码后整体回滚
function devBackupDir(name, dir) {
    if (!existsSync(dir))
        return null;
    const dest = join(devHistoryRoot(), name);
    try {
        mkdirSync(dest, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        cpSync(dir, join(dest, stamp), {
            recursive: true,
            filter: (src) => !src.endsWith("index.bundle.mjs") && !src.includes(".tmp-"),
        });
        const versions = readdirSync(dest, { withFileTypes: true })
            .filter((d) => d.isDirectory())
            .map((d) => d.name)
            .sort();
        for (const v of versions.slice(0, Math.max(0, versions.length - DEV_HISTORY_KEEP))) {
            try {
                rmSync(join(dest, v), { recursive: true, force: true });
            }
            catch {
                // 旧版本清理失败不影响保存
            }
        }
        return null;
    }
    catch (e) {
        return `旧版本备份失败（不影响保存）：${String(e?.message ?? e)}`;
    }
}
// 端口占用预检：沙盒适配器的 connect() 在 listen 失败时会挂住（它只 console.error，
// 不 reject），直接调 enableBot 会让这个接口一直不返回。先探测再启动，才能给出准确提示。
// 用「连接探测」而不是「试绑」：Windows 的 SO_REUSEADDR 允许重复绑定同一端口，
// 试绑会误报「空闲」，而沙盒自己 listen 时仍然是 EADDRINUSE。
function devPortProbe(host, port) {
    return new Promise((resolve) => {
        const sock = net.connect({ port, host });
        let settled = false;
        const done = (inUse) => {
            if (settled)
                return;
            settled = true;
            sock.destroy();
            resolve(inUse);
        };
        sock.once("connect", () => done(true));
        sock.once("error", () => done(false));
        sock.setTimeout(1200, () => done(false));
    });
}
async function devPortInUse(port) {
    // 沙盒绑的是 "::"，所以 IPv4 与 IPv6 回环都要探
    const [v4, v6] = await Promise.all([devPortProbe("127.0.0.1", port), devPortProbe("::1", port)]);
    return v4 || v6;
}
// 给启动动作兜一个超时：适配器 connect() 挂住时，接口不能跟着一起挂
function devWithTimeout(p, ms, msg) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(msg)), ms);
        p.then((v) => {
            clearTimeout(timer);
            resolve(v);
        }, (e) => {
            clearTimeout(timer);
            reject(e);
        });
    });
}
// 沙盒适配器状态：开发页的「沙盒测试」按钮靠这个决定走哪条路
function devSandboxStatus(bots) {
    const cfg = readConfig();
    const botCfgList = Array.isArray(cfg.bots) ? cfg.bots : [];
    const item = botCfgList.find((b) => b?.type === "sandbox");
    const dir = join(adapterDirPath(), "sandbox");
    const installed = ["client.ts", "client.js"].some((f) => existsSync(join(dir, f)));
    const port = Number(item?.port ?? 8800);
    const live = bots.find((b) => (item ? b.botId === item.botId : b.type === "sandbox"));
    return {
        installed,
        configured: !!item,
        enabled: item ? item.enable !== false : false,
        running: !!live?.connected,
        port,
        url: `http://127.0.0.1:${port}/`,
        botId: String(item?.botId ?? "sandbox"),
    };
}
// 清单里的文件列表：老格式是字符串数组，新格式允许 { path, sha256 }，两种都认
function marketFiles(target) {
    const files = Array.isArray(target?.files) ? target.files : [];
    return files
        .map((f) => (typeof f === "string" ? f : f && typeof f.path === "string" ? f.path : ""))
        .filter(Boolean);
}
// 单个文件的期望哈希：fileHashes 映射优先，其次 files[].sha256。清单没给就返回空串
function marketHash(target, rel) {
    const map = target?.fileHashes;
    if (map && typeof map === "object" && typeof map[rel] === "string")
        return map[rel];
    const files = Array.isArray(target?.files) ? target.files : [];
    const hit = files.find((f) => f && typeof f === "object" && f.path === rel);
    return hit && typeof hit.sha256 === "string" ? hit.sha256 : "";
}
// 依赖统一入口：--ignore-scripts 是关键，远端清单能指定包名，装上就执行 install 脚本等于给了执行权
function installMarketDeps(deps) {
    execSync(`npm install ${deps.join(" ")} --no-audit --no-fund --ignore-scripts --no-package-lock`, {
        cwd: APP_ROOT,
        stdio: "pipe",
        timeout: 180000,
    });
}
async function installAdapter(name, confirm, update = false) {
    if (!isSafeName(name))
        return { ok: false, message: "非法适配器名称" };
    if (!adapterApiBase())
        return { ok: false, message: "未配置市场源，请先在设置里填写适配器清单地址" };
    const list = await fetchJson(adapterApiBase());
    const adapters = Array.isArray(list) ? list : (list.adapters ?? []);
    const target = adapters.find((a) => a.name === name);
    if (!target)
        return { ok: false, message: `社区源中未找到适配器 ${name}` };
    const dest = safeJoin(adapterDirPath(), name);
    if (!dest)
        return { ok: false, message: "非法安装路径" };
    const installed = existsSync(dest);
    if (installed && !update)
        return { ok: false, message: `适配器 ${name} 已安装，请使用更新` };
    if (!installed && update)
        return { ok: false, message: `适配器 ${name} 未安装，无法更新` };
    const files = marketFiles(target);
    if (files.length === 0)
        return { ok: false, message: "清单缺少 files" };
    const base = adapterApiBase().replace(/\.json$/i, "");
    // 先全部下载到内存，避免写一半坏文件
    const downloaded = [];
    for (const item of files) {
        const relPath = typeof item === "string" ? item : "";
        const targetPath = safeJoin(dest, relPath);
        if (!targetPath) {
            return { ok: false, message: `拒绝非法文件路径: ${String(relPath).slice(0, 120)}` };
        }
        try {
            const res = await fetch(`${base}/${name}/${relPath.split("/").map(encodeURIComponent).join("/")}`, {
                headers: { "User-Agent": "VanBot.Core-WebUI" }, signal: AbortSignal.timeout(30000),
            });
            if (!res.ok)
                return { ok: false, message: `下载 ${relPath} 失败: HTTP ${res.status}` };
            const text = await res.text();
            if (text.trimStart().startsWith("<!DOCTYPE") && !/\.html?$/i.test(relPath)) {
                return { ok: false, message: `下载 ${relPath} 失败: 返回了 HTML` };
            }
            // 清单给了哈希就必须对上：这是市场包唯一的完整性凭据
            const want = marketHash(target, relPath);
            if (want && sha256Hex(text) !== want.toLowerCase()) {
                return { ok: false, message: `校验失败: ${relPath} 与清单 sha256 不一致（可能被改动或清单过期），已中止安装` };
            }
            downloaded.push({ path: relPath, text });
        }
        catch (e) {
            return { ok: false, message: `下载 ${relPath} 失败: ${e.message}` };
        }
    }
    // 对入口 client.ts / client.js 做静态扫描，高风险需显式确认
    const entry = downloaded.find((f) => f.path === "client.ts" || f.path === "client.js") ?? downloaded[0];
    const report = scanPluginSource(entry?.text ?? "");
    if (report.risk !== "低" && !confirm) {
        return { ok: false, needConfirm: true, report, code: 428, message: `适配器风险等级：${report.risk}，需要确认后${update ? "更新" : "安装"}` };
    }
    // 依赖先装：装不上就别动文件，避免"文件已更新、模块缺失"的半成品状态
    let deps = filterSafeDependencies(target.dependencies);
    if (!deps.length) {
        const pkg = downloaded.find((f) => f.path === "package.json");
        if (pkg) {
            try {
                deps = filterSafeDependencies(Object.keys(JSON.parse(pkg.text).dependencies || {}));
            }
            catch { /* 清单里的 package.json 坏了就按无依赖处理 */ }
        }
    }
    if (deps.length) {
        try {
            installMarketDeps(deps);
        }
        catch (e) {
            const raw = String(e.stderr ?? e.message ?? "")
                .replace(/\u001b\[[0-9;]*m/g, "")
                .split("\n")
                .filter((line) => line.trim())
                .slice(-3)
                .join(" ");
            return {
                ok: false,
                code: 500,
                message: `适配器 ${name} 依赖安装失败（${deps.join(", ")}）：${raw.slice(0, 200)}｜文件未写入，可重试或手动执行 npm install ${deps.join(" ")}`,
            };
        }
    }
    // 写入临时目录，再原子替换（更新失败时保留旧版本）
    const parent = adapterDirPath();
    const staging = safeJoin(parent, `${name}.update-${Date.now()}`);
    if (!staging)
        return { ok: false, message: "无法创建更新目录" };
    try {
        mkdirSync(staging, { recursive: true });
        for (const f of downloaded) {
            const targetPath = safeJoin(staging, f.path);
            if (!targetPath)
                continue;
            mkdirSync(dirname(targetPath), { recursive: true });
            writeFileSync(targetPath, f.text, "utf8");
        }
        if (installed) {
            const backup = safeJoin(parent, `${name}.bak-${Date.now()}`);
            if (!backup)
                throw new Error("无法创建备份目录");
            renameSync(dest, backup);
            try {
                renameSync(staging, dest);
            }
            catch (e) {
                renameSync(backup, dest);
                throw e;
            }
            rmSync(backup, { recursive: true, force: true });
        }
        else {
            renameSync(staging, dest);
        }
    }
    catch (e) {
        rmSync(staging, { recursive: true, force: true });
        return { ok: false, code: 500, message: `写入适配器失败: ${e.message}` };
    }

    return { ok: true, message: `适配器 ${name} ${update ? "更新" : "安装"}成功（${downloaded.length}/${files.length} 文件，风险：${report.risk}）｜重启框架后生效`, report };
}
async function installPlugin(name, confirm, update = false) {
    if (!isSafeName(name))
        return { ok: false, message: "非法插件名称" };
    if (!pluginApiBase())
        return { ok: false, message: "未配置市场源，请先在设置里填写插件清单地址" };
    const list = await fetchJson(pluginApiBase());
    const plugins = Array.isArray(list) ? list : (list.plugins ?? []);
    const target = plugins.find((p) => p.name === name);
    if (!target)
        return { ok: false, message: `社区源中未找到插件 ${name}` };
    const dest = PLUGIN_DIR;
    const targetPath = safeJoin(dest, `${name}.ts`);
    if (!targetPath)
        return { ok: false, message: "非法安装路径" };
    const installed = existsSync(targetPath);
    if (installed && !update)
        return { ok: false, message: `插件 ${name} 已安装，请使用更新` };
    if (!installed && update)
        return { ok: false, message: `插件 ${name} 未安装，无法更新` };
    const files = marketFiles(target);
    if (files.length === 0)
        return { ok: false, message: "清单缺少 files" };
    const mainRel = files.find((f) => f === `${name}.ts`)
        ?? files.find((f) => f.endsWith(".ts"))
        ?? files[0];
    const base = pluginApiBase().replace(/\.json$/i, "");
    // 下载全部插件文件到内存，先扫描主文件再写盘
    const downloaded = [];
    for (const item of files) {
        const rel = typeof item === "string" ? item : "";
        if (!safeJoin(dest, rel)) {
            return { ok: false, message: `插件文件路径非法: ${String(rel).slice(0, 120)}` };
        }
        try {
            const res = await fetch(`${base}/${name}/${rel.split("/").map(encodeURIComponent).join("/")}`, {
                headers: { "User-Agent": "VanBot.Core-WebUI" }, signal: AbortSignal.timeout(30000),
            });
            if (!res.ok)
                return { ok: false, message: `下载 ${rel} 失败: HTTP ${res.status}` };
            const text = await res.text();
            if (text.trimStart().startsWith("<!DOCTYPE") && !/\.html?$/i.test(rel)) {
                return { ok: false, message: `下载 ${rel} 失败: 返回了 HTML` };
            }
            const want = marketHash(target, rel);
            if (want && sha256Hex(text) !== want.toLowerCase()) {
                return { ok: false, message: `校验失败: ${rel} 与清单 sha256 不一致（可能被改动或清单过期），已中止安装` };
            }
            downloaded.push({ path: rel, text });
        }
        catch (e) {
            return { ok: false, message: `下载 ${rel} 失败: ${e.message}` };
        }
    }
    const main = downloaded.find((f) => f.path === mainRel) ?? downloaded[0];
    // 始终对实际写入的源码做本地扫描
    const report = scanPluginSource(main.text);
    if (report.risk !== "低" && !confirm) {
        return { ok: false, needConfirm: true, report, code: 428, message: `插件风险等级：${report.risk}，需要确认后${update ? "更新" : "安装"}` };
    }
    // 依赖先装，装不上就不写文件
    const deps = filterSafeDependencies(target.dependencies);
    if (deps.length) {
        try {
            installMarketDeps(deps);
        }
        catch (e) {
            const raw = String(e.stderr ?? e.message ?? "")
                .replace(/\u001b\[[0-9;]*m/g, "")
                .split("\n")
                .filter((line) => line.trim())
                .slice(-3)
                .join(" ");
            return {
                ok: false,
                code: 500,
                message: `插件 ${name} 依赖安装失败（${deps.join(", ")}）：${raw.slice(0, 200)}｜文件未写入，可重试或手动执行 npm install ${deps.join(" ")}`,
            };
        }
    }
    mkdirSync(dest, { recursive: true });
    const tmpPath = safeJoin(dest, `.${name}.ts.tmp-${Date.now()}`);
    if (!tmpPath)
        return { ok: false, message: "非法临时路径" };
    writeFileSync(tmpPath, main.text, "utf8");
    if (existsSync(targetPath)) {
        const backup = safeJoin(dest, `.${name}.ts.bak-${Date.now()}`);
        if (!backup)
            return { ok: false, message: "无法创建插件备份" };
        renameSync(targetPath, backup);
        try {
            renameSync(tmpPath, targetPath);
        }
        catch (e) {
            renameSync(backup, targetPath);
            throw e;
        }
        rmSync(backup, { force: true });
    }
    else {
        renameSync(tmpPath, targetPath);
    }
    for (const file of downloaded) {
        if (file === main)
            continue;
        const p = safeJoin(dest, file.path);
        if (!p)
            continue;
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, file.text, "utf8");
    }

    return { ok: true, message: `插件 ${name} ${update ? "更新" : "安装"}成功（风险：${report.risk}）`, report };
}
// ─── 前端页面 ───────────────────────────────────────────────────────
// 主页面放在独立文件 core/webui/index.html，与后端路由代码分离（改前端不用碰 TS）。
// 路径按本模块位置解析，不依赖进程工作目录（van run 用 tsx 跑 src/index.ts）。
const WEBUI_HTML_DIR = fileURLToPath(new URL("./webui/", import.meta.url));
const PAGE = readFileSync(join(WEBUI_HTML_DIR, "index.html"), "utf8");
// ─── 首次初始化 / 登录页 ───────────────────────────────────────────
const AUTH_CSS = `
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f1115;color:#e6e6e6;font:14px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
.card{width:380px;max-width:calc(100vw - 32px);background:#171a21;border:1px solid #262b36;border-radius:14px;padding:26px 24px;box-shadow:0 18px 48px rgba(0,0,0,.45)}
h1{margin:0 0 4px;font-size:20px}
p.sub{margin:0 0 18px;color:#8b93a7;font-size:13px}
label{display:block;margin:14px 0 6px;font-size:13px;color:#aab2c5}
input{width:100%;padding:10px 12px;border-radius:8px;border:1px solid #2c3340;background:#0f1218;color:#e6e6e6;outline:none}
input:focus{border-color:#4c8dff}
button{width:100%;margin-top:18px;padding:11px;border:0;border-radius:8px;background:#3b82f6;color:#fff;font-size:14px;cursor:pointer}
button:disabled{opacity:.6;cursor:default}
.err{min-height:20px;margin-top:12px;color:#ff6b6b;font-size:13px}
.tip{margin-top:14px;color:#6f7787;font-size:12px}
`;
function authPage(mode) {
    const setup = mode === "setup";
    const title = setup ? "初始化 VanBot.Core 控制台" : "登录 VanBot.Core 控制台";
    const sub = setup ? "首次使用，请设置一个访问密码（至少 8 位）" : "请输入访问密码";
    const button = setup ? "设置密码并进入" : "登录";
    const endpoint = setup ? "/api/setup" : "/api/login";
    const autocomplete = setup ? "new-password" : "current-password";
    const confirmField = setup
        ? '<label for="pw2">确认密码</label><input id="pw2" type="password" autocomplete="new-password" maxlength="256" required>'
        : "";
    const confirmCheck = setup
        ? 'const pw2=document.getElementById("pw2").value;if(pw!==pw2){err.textContent="两次输入的密码不一致";return}'
        : "";
    const tip = setup
        ? "密码以 scrypt 哈希保存在 data/.webui-credential.json，不会明文落盘；忘记后可删除该文件并重启重新设置。"
        : "连续 5 次输错将锁定 5 分钟。";
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${title}</title>
<style>${AUTH_CSS}</style>
</head>
<body>
<form class="card" id="form">
  <h1>${title}</h1>
  <p class="sub">${sub}</p>
  <label for="pw">访问密码</label>
  <input id="pw" type="password" autocomplete="${autocomplete}" minlength="${setup ? 8 : 1}" maxlength="256" required autofocus>
  ${confirmField}
  <button type="submit" id="submit">${button}</button>
  <div class="err" id="err"></div>
  <div class="tip">${tip}</div>
</form>
<script>
const form=document.getElementById("form");const err=document.getElementById("err");const btn=document.getElementById("submit");
form.addEventListener("submit",async(e)=>{
  e.preventDefault();err.textContent="";
  const pw=document.getElementById("pw").value;
  if(pw.length<1){err.textContent="请输入密码";return}
  ${setup ? 'if(pw.length<8){err.textContent="密码至少 8 位";return}' : ""}
  ${confirmCheck}
  btn.disabled=true;
  try{
    const res=await fetch("${endpoint}",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:pw})});
    const data=await res.json().catch(()=>({}));
    if(res.ok){location.href="/";return}
    err.textContent=data.error||("HTTP "+res.status);
  }catch(ex){err.textContent="请求失败："+ex.message}
  finally{btn.disabled=false}
});
</script>
</body>
</html>`;
}
const UNAUTHORIZED_PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><meta name="referrer" content="no-referrer"><title>需要访问令牌</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f1115;color:#e6e6e6;font:14px/1.7 system-ui,-apple-system,"Segoe UI",sans-serif}.box{max-width:520px;padding:32px;border:1px solid #262b36;border-radius:14px;background:#171a21}h1{margin:0 0 10px;font-size:20px}p{margin:8px 0;color:#aab2c5}code{background:#0f1218;padding:2px 6px;border-radius:5px;color:#8ab4ff}</style>
</head>
<body><div class="box"><h1>需要访问令牌</h1><p>当前 WebUI 运行在静态令牌模式。</p><p>请使用启动日志中带 <code>?token=</code> 的完整地址打开控制台。</p></div></body>
</html>`;
// ─── HTTP 服务 ─────────────────────────────────────────────────────
export function startWebUI(bridge, cfg, deps = {}) {
    const host = cfg.host ?? "127.0.0.1";
    const port = cfg.port ?? 8080;
    // 开发区根目录：开发页唯一写入位置
    const devRoot = () => resolve(deps.devDir ?? DEV_DIR);
    // AI 生成同一时间只允许一个：上游通常按并发限流，串起来也能避免用户连点爆 token
    let aiBusy = false;
    const logoPath = join(APP_ROOT, "src", "assets", "logo.png");
    const credentialFile = cfg.credentialFile ?? join(APP_ROOT, "data", ".webui-credential.json");
    // 静态令牌模式（仅 config.webui.token）
    const rawToken = (cfg.token ?? "").trim();
    // 环境变量未解析时保留的是 "${VAR}" 字面量，绝不能当成有效令牌
    const configuredToken = rawToken.includes("${") ? "" : rawToken;
    if (rawToken && !configuredToken) {
        console.warn("[WebUI] config.webui.token 的环境变量未解析，已忽略该令牌（请检查环境变量是否设置）");
    }
    else if (configuredToken && configuredToken.length < 16) {
        console.warn("[WebUI] config.webui.token 较短，建议使用至少 16 位的随机字符串");
    }
    const staticToken = configuredToken;
    let credential = staticToken ? null : loadPasswordRecord(credentialFile);
    // 登录会话（内存）：重启后失效，需要重新输入密码
    const sessions = new Map();
    const loginFailures = new Map();
    const pruneSessions = () => {
        const now = Date.now();
        for (const [sid, expires] of sessions) {
            if (expires <= now)
                sessions.delete(sid);
        }
    };
    const isAuthed = (req, urlObj) => {
        if (staticToken)
            return tokenMatches(req, urlObj, staticToken);
        const sid = parseCookie(req.headers.cookie, SESSION_COOKIE);
        if (!sid)
            return false;
        pruneSessions();
        return (sessions.get(sid) ?? 0) > Date.now();
    };
    const createSession = (req, res) => {
        pruneSessions();
        const sid = randomBytes(32).toString("hex");
        sessions.set(sid, Date.now() + SESSION_TTL_MS);
        // 会话数量上限，防止长期运行无限增长
        if (sessions.size > 100) {
            const oldest = sessions.keys().next().value;
            if (oldest)
                sessions.delete(oldest);
        }
        // 反向代理终止 TLS 时补上 Secure，避免 Cookie 在明文链路上发送
        const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
        res.setHeader("Set-Cookie", `${SESSION_COOKIE}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`);
    };
    const destroySession = (req, res) => {
        const sid = parseCookie(req.headers.cookie, SESSION_COOKIE);
        if (sid)
            sessions.delete(sid);
        res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    };
    const loginLimited = (ip) => {
        const rec = loginFailures.get(ip);
        return !!rec && rec.resetAt > Date.now() && rec.count >= MAX_LOGIN_FAILURES;
    };
    const recordLoginFailure = (ip) => {
        const now = Date.now();
        const rec = loginFailures.get(ip);
        if (!rec || rec.resetAt <= now) {
            loginFailures.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
        }
        else {
            rec.count++;
        }
    };
    const server = http.createServer(async (req, res) => {
        const urlObj = new URL(req.url ?? "/", `http://${req.headers.host ?? host}`);
        const url = urlObj.pathname;
        const send = (code, body, type = "application/json") => {
            res.writeHead(code, {
                "Content-Type": type + "; charset=utf-8",
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "X-Frame-Options": "DENY",
                "Referrer-Policy": "no-referrer",
                "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
            });
            res.end(body);
        };
        const redirect = (location) => {
            res.writeHead(302, {
                Location: location,
                "Cache-Control": "no-store",
                "X-Frame-Options": "DENY",
                "Referrer-Policy": "no-referrer",
            });
            res.end();
        };
        const readBody = () => new Promise((resolveBody, reject) => {
            let data = "";
            let size = 0;
            req.on("data", (c) => {
                size += c.length;
                // 限制请求体大小，避免单请求耗尽内存
                if (size > 1024 * 1024) {
                    reject(new Error("请求体过大"));
                    req.destroy();
                    return;
                }
                data += c;
            });
            req.on("end", () => resolveBody(data));
            req.on("error", reject);
        });
        const ip = req.socket.remoteAddress ?? "unknown";
        try {
            // 认证端点自身不做登录校验，其余 /api/* 一律要求已登录
            const isAuthEndpoint = url === "/api/setup" || url === "/api/login" || url === "/api/logout";
            if (url.startsWith("/api/") && !isAuthEndpoint && !isAuthed(req, urlObj)) {
                send(401, JSON.stringify({ error: "Unauthorized：请先登录" }));
                return;
            }
            // 首页：未初始化 → /setup；未登录 → /login；已登录 → 控制台
            if (req.method === "GET" && url === "/") {
                if (!isAuthed(req, urlObj)) {
                    if (staticToken) {
                        send(401, UNAUTHORIZED_PAGE, "text/html");
                        return;
                    }
                    redirect(credential ? "/login" : "/setup");
                    return;
                }
                send(200, PAGE, "text/html");
                return;
            }
            // 首次初始化页：仅本机可访问，防止绑 0.0.0.0 时被局域网抢先设置密码
            if (req.method === "GET" && url === "/setup") {
                if (staticToken) {
                    redirect("/");
                    return;
                }
                if (credential) {
                    redirect("/login");
                    return;
                }
                if (!isLoopbackAddress(req.socket.remoteAddress) || !isLoopbackHost(req.headers.host)) {
                    send(403, "首次初始化仅允许在服务器本机通过 127.0.0.1 / localhost 访问。", "text/plain; charset=utf-8");
                    return;
                }
                send(200, authPage("setup"), "text/html");
                return;
            }
            // 登录页
            if (req.method === "GET" && url === "/login") {
                if (staticToken) {
                    redirect("/");
                    return;
                }
                if (!credential) {
                    redirect("/setup");
                    return;
                }
                if (isAuthed(req, urlObj)) {
                    redirect("/");
                    return;
                }
                send(200, authPage("login"), "text/html");
                return;
            }
            // 首次设置密码
            if (req.method === "POST" && url === "/api/setup") {
                if (staticToken) {
                    send(409, JSON.stringify({ error: "当前为静态令牌模式，无需设置密码" }));
                    return;
                }
                if (credential) {
                    send(409, JSON.stringify({ error: "已完成初始化，请直接登录" }));
                    return;
                }
                if (!isLoopbackAddress(req.socket.remoteAddress) || !isLoopbackHost(req.headers.host)) {
                    send(403, JSON.stringify({ error: "首次初始化仅允许在本机通过 127.0.0.1 / localhost 访问" }));
                    return;
                }
                let body;
                try {
                    body = JSON.parse(await readBody());
                }
                catch {
                    send(400, JSON.stringify({ error: "请求体不是合法 JSON" }));
                    return;
                }
                const invalid = validatePassword(body?.password);
                if (invalid) {
                    send(400, JSON.stringify({ error: invalid }));
                    return;
                }
                try {
                    savePasswordRecord(credentialFile, body.password);
                }
                catch (e) {
                    send(500, JSON.stringify({ error: `凭据写入失败: ${e.message}` }));
                    return;
                }
                credential = loadPasswordRecord(credentialFile);
                if (!credential) {
                    send(500, JSON.stringify({ error: "凭据写入后校验失败，请检查 data 目录权限" }));
                    return;
                }
                createSession(req, res);
                origLog("[WebUI] 访问密码已设置");
                send(200, JSON.stringify({ ok: true }));
                return;
            }
            // 登录
            if (req.method === "POST" && url === "/api/login") {
                if (staticToken) {
                    send(409, JSON.stringify({ error: "当前为静态令牌模式，无需登录" }));
                    return;
                }
                if (!credential) {
                    send(409, JSON.stringify({ error: "尚未初始化，请先设置密码" }));
                    return;
                }
                if (loginLimited(ip)) {
                    send(429, JSON.stringify({ error: "尝试次数过多，请 5 分钟后再试" }));
                    return;
                }
                let body;
                try {
                    body = JSON.parse(await readBody());
                }
                catch {
                    send(400, JSON.stringify({ error: "请求体不是合法 JSON" }));
                    return;
                }
                if (typeof body?.password !== "string" || !verifyPassword(body.password, credential)) {
                    recordLoginFailure(ip);
                    send(401, JSON.stringify({ error: "密码错误" }));
                    return;
                }
                loginFailures.delete(ip);
                createSession(req, res);
                send(200, JSON.stringify({ ok: true }));
                return;
            }
            // 退出登录
            if (req.method === "POST" && url === "/api/logout") {
                destroySession(req, res);
                send(200, JSON.stringify({ ok: true }));
                return;
            }
            if (req.method === "GET" && url === "/logo") {
                if (existsSync(logoPath)) {
                    res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "max-age=86400" });
                    res.end(readFileSync(logoPath));
                }
                else {
                    res.writeHead(404);
                    res.end();
                }
                return;
            }
            // 状态快照（/api/status 与 SSE 共用）
            // 除机器人/插件外，附带事件总线异常观测和需要用户处理的运行时提示，
            // 让"某个插件一直抛错"或"热重载次数用尽需重启"在控制台就能看到。
            const statusPayload = () => buildDesktopStatus(bridge);
            // SSE 实时流
            if (req.method === "GET" && url === "/api/stream") {
                res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "Connection": "keep-alive" });
                res.write(`data: ${JSON.stringify({ type: "message_history", data: messageLog })}\n\n`);
                res.write(`data: ${JSON.stringify({ type: "log_history", data: runLog })}\n\n`);
                sseClients.add(res);
                req.on("close", () => sseClients.delete(res));
                // 定时推送状态
                const statusTimer = setInterval(async () => {
                    try {
                        const data = await statusPayload();
                        res.write(`data: ${JSON.stringify({ type: "status", data })}\n\n`);
                    }
                    catch { /* ignore */ }
                }, 5000);
                req.on("close", () => clearInterval(statusTimer));
                return;
            }
            if (req.method === "GET" && url === "/api/status") {
                send(200, JSON.stringify(await statusPayload()));
                return;
            }
            if (req.method === "GET" && url === "/api/config/sources") {
                const cfg = readConfig();
                send(200, JSON.stringify({ adapterApi: cfg.adapterApi ?? "", pluginApi: cfg.pluginApi ?? "" }));
                return;
            }
            if (req.method === "POST" && url === "/api/config/sources") {
                const { adapterApi, pluginApi } = JSON.parse(await readBody());
                const cfg = readConfig();
                if (typeof adapterApi === "string")
                    cfg.adapterApi = adapterApi || undefined;
                if (typeof pluginApi === "string")
                    cfg.pluginApi = pluginApi || undefined;
                writeFileSync(getConfigPath(), JSON.stringify(cfg, null, 2), "utf-8");
                send(200, JSON.stringify({ ok: true }));
                return;
            }
            if (req.method === "GET" && url === "/api/adapter-types") {
                send(200, JSON.stringify({ types: installedAdapterTypes() }));
                return;
            }
            if (req.method === "GET" && url === "/api/installed-plugins") {
                send(200, JSON.stringify({ plugins: installedPlugins() }));
                return;
            }
            if (req.method === "GET" && url === "/api/registry/adapters") {
                try {
                    const list = await fetchJson(adapterApiBase());
                    send(200, JSON.stringify(list));
                }
                catch (e) {
                    send(502, JSON.stringify({ error: String(e) }));
                }
                return;
            }
            if (req.method === "GET" && url === "/api/registry/plugins") {
                try {
                    const list = await fetchJson(pluginApiBase());
                    send(200, JSON.stringify(list));
                }
                catch (e) {
                    send(502, JSON.stringify({ error: String(e) }));
                }
                return;
            }
            // 适配器自带配置清单（src/adapter/<type>/config.schema.json）
            // 纯数据、不执行适配器代码；没有清单时返回 fallback，前端沿用旧的内置表单
            if (req.method === "GET" && url.startsWith("/api/adapter-schema")) {
                const type = (urlObj.searchParams.get("type") || "").trim();
                const schema = adapterConfigSchema(type);
                send(200, JSON.stringify(schema ? { ...schema, fallback: false } : { fallback: true }));
                return;
            }
            if (req.method === "GET" && url === "/api/stats/hourly") {
                const stats = Array.from(hourlyStats.entries()).map(([hour, v]) => ({ hour, ...v })).sort((a, b) => a.hour.localeCompare(b.hour));
                send(200, JSON.stringify({ stats }));
                return;
            }
            if (req.method === "GET" && url.startsWith("/api/bot/config")) {
                const botId = (urlObj.searchParams.get("botId") || "").trim();
                if (!botId) {
                    send(400, JSON.stringify({ error: "缺少 botId" }));
                    return;
                }
                try {
                    const cfg = await bridge.getBotConfig(botId);
                    if (!cfg) {
                        send(404, JSON.stringify({ error: "机器人未找到" }));
                        return;
                    }
                    send(200, JSON.stringify({ ok: true, cfg }));
                }
                catch (e) {
                    send(400, JSON.stringify({ error: String(e?.message ?? e) }));
                }
                return;
            }
            if (req.method === "POST" && url === "/api/bot/enable") {
                const { botId, enable } = JSON.parse(await readBody());
                if (typeof botId !== "string") {
                    send(400, JSON.stringify({ error: "缺少 botId" }));
                    return;
                }
                if (enable)
                    await bridge.enableBot(botId);
                else
                    await bridge.disableBot(botId);
                send(200, JSON.stringify({ ok: true }));
                return;
            }
            if (req.method === "POST" && url === "/api/bot/add") {
                const { cfg: botCfg } = JSON.parse(await readBody());
                if (!botCfg || typeof botCfg.botId !== "string" || typeof botCfg.type !== "string") {
                    send(400, JSON.stringify({ error: "配置必须包含 botId 和 type" }));
                    return;
                }
                const problems = validateBotCfg(botCfg);
                if (problems.length) {
                    send(400, JSON.stringify({ error: "配置校验失败：" + problems.join("；") }));
                    return;
                }
                await bridge.addBot(botCfg);
                send(200, JSON.stringify({ ok: true }));
                return;
            }
            if (req.method === "POST" && url === "/api/bot/update") {
                const { botId, cfg: botCfg } = JSON.parse(await readBody());
                if (typeof botId !== "string" || !botCfg || typeof botCfg.type !== "string") {
                    send(400, JSON.stringify({ error: "更新必须包含 botId 和 type" }));
                    return;
                }
                const problems = validateBotCfg(botCfg);
                if (problems.length) {
                    send(400, JSON.stringify({ error: "配置校验失败：" + problems.join("；") }));
                    return;
                }
                try {
                    await bridge.updateBot(botId, botCfg);
                    send(200, JSON.stringify({ ok: true }));
                }
                catch (e) {
                    send(400, JSON.stringify({ error: String(e?.message ?? e) }));
                }
                return;
            }
            if (req.method === "POST" && url === "/api/bot/remove") {
                const { botId } = JSON.parse(await readBody());
                if (typeof botId !== "string") {
                    send(400, JSON.stringify({ error: "缺少 botId" }));
                    return;
                }
                await bridge.removeBot(botId);
                send(200, JSON.stringify({ ok: true }));
                return;
            }
            if (req.method === "POST" && url === "/api/bot/send") {
                const { botId, targetType, targetId, message } = JSON.parse(await readBody());
                const bot = get_bot(botId);
                if (!bot) {
                    send(404, JSON.stringify({ error: "机器人未找到" }));
                    return;
                }
                try {
                    const target = targetType === "group" ? { groupId: targetId } : { userId: targetId };
                    await bot.sendMsg(target, String(message));
                    send(200, JSON.stringify({ ok: true }));
                    return;
                }
                catch (e) {
                    send(500, JSON.stringify({ error: String(e?.message ?? e) }));
                    return;
                }
            }
            // ── 适配器动作（config.schema.json 里 type:"action" 的按钮）──
            // 通用实现：按 schema 声明调 `van exec <脚本> <参数…>`，框架不认识具体适配器
            if (req.method === "POST" && url === "/api/adapter/action") {
                let body = {};
                try {
                    body = JSON.parse((await readBody()) || "{}");
                }
                catch {
                    send(400, JSON.stringify({ ok: false, error: "请求体不是合法 JSON" }));
                    return;
                }
                const type = String(body.type || "").trim();
                const fieldKey = String(body.field || "").trim();
                const botId = String(body.botId || "").trim();
                const schema = type ? adapterConfigSchema(type) : null;
                const field = schema && Array.isArray(schema.fields)
                    ? schema.fields.find((f) => f && f.key === fieldKey)
                    : null;
                if (!field || field.type !== "action") {
                    send(400, JSON.stringify({ ok: false, error: "该字段不是可选动作" }));
                    return;
                }
                const action = field.action || {};
                const command = String(action.command || "exec");
                if (command !== "exec") {
                    send(400, JSON.stringify({ ok: false, error: "只支持 exec 类型动作" }));
                    return;
                }
                const args = Array.isArray(action.args)
                    ? action.args.map((a) => String(a).replace(/\$\{botId\}/g, botId))
                    : [];
                const script = (args[0] || "").replace(/\\/g, "/");
                if (!script.startsWith("src/adapter/" + type + "/")) {
                    send(400, JSON.stringify({ ok: false, error: "脚本不在该适配器目录下：" + script }));
                    return;
                }
                const timeoutMs = Number(action.timeoutSec) > 0 ? Number(action.timeoutSec) * 1000 : 600000;
                try {
                    const run = await runAdapterScript(args, timeoutMs);
                    const res = run.result || {};
                    const tail = (run.stderr || "").trim();
                    send(200, JSON.stringify({
                        ok: !!res.ok,
                        result: res,
                        fill: action.fill || {},
                        doneText: action.doneText || "",
                        error: res.error || tail.slice(-400) || "",
                        log: (run.stdout || "").slice(-8000) + (tail ? "\n" + tail.slice(-4000) : ""),
                    }));
                }
                catch (e) {
                    send(500, JSON.stringify({ ok: false, error: String(e?.message ?? e) }));
                }
                return;
            }
            if (req.method === "POST" && url === "/api/plugin/enable") {
                const { name, enable } = JSON.parse(await readBody());
                if (typeof name !== "string") {
                    send(400, JSON.stringify({ error: "缺少 name" }));
                    return;
                }
                if (enable)
                    await bridge.enablePlugin(name);
                else
                    await bridge.disablePlugin(name);
                send(200, JSON.stringify({ ok: true }));
                return;
            }
            if (req.method === "POST" && url === "/api/plugin/remove") {
                // 删源码等于删本机文件，和开发接口一样只允许回环来源
                if (!isLoopbackAddress(req.socket.remoteAddress)) {
                    send(403, JSON.stringify({ error: "删除插件仅允许本机操作（当前来源不是回环地址）" }));
                    return;
                }
                const { name } = JSON.parse(await readBody());
                if (typeof name !== "string" || !name.trim()) {
                    send(400, JSON.stringify({ error: "缺少 name" }));
                    return;
                }
                if (!deps.removePlugin) {
                    send(501, JSON.stringify({ error: "当前版本不支持在控制台删除插件" }));
                    return;
                }
                try {
                    const result = await deps.removePlugin(name.trim());
                    send(200, JSON.stringify({ ok: true, ...result }));
                    return;
                }
                catch (e) {
                    send(500, JSON.stringify({ ok: false, error: String(e?.message ?? e) }));
                    return;
                }
            }
            if (req.method === "POST" && url === "/api/adapter/install") {
                const { name, confirm, update } = JSON.parse(await readBody());
                if (typeof name !== "string") {
                    send(400, JSON.stringify({ error: "缺少 name" }));
                    return;
                }
                const result = await installAdapter(name, confirm === true, update === true);
                send(result.code ?? (result.ok ? 200 : 500), JSON.stringify(result));
                return;
            }
            if (req.method === "POST" && url === "/api/plugin/install") {
                const { name, confirm, update } = JSON.parse(await readBody());
                if (typeof name !== "string") {
                    send(400, JSON.stringify({ error: "缺少 name" }));
                    return;
                }
                const result = await installPlugin(name, confirm === true, update === true);
                // 装完立刻让运行中的框架重载：ts 插件不用等文件监听的去抖，也不用重启
                if (result.ok) {
                    const pm = deps.pluginManager?.();
                    if (pm) {
                        try {
                            await pm.reloadPlugin(name);
                            result.message += "｜已在运行中的框架里热加载";
                        }
                        catch (e) {
                            result.message += `｜热加载失败：${String(e?.message ?? e)}（重启框架后生效）`;
                        }
                    }
                }
                send(result.code ?? (result.ok ? 200 : 500), JSON.stringify(result));
                return;
            }
            // ─── 开发页（仅本机） ───
            // 写代码等于给本机执行权限，所以这一组接口的来源校验优先于密码：
            // 即使密码泄露、即使 webui.host 配成 0.0.0.0，非本机的请求一律 403。
            if (url.startsWith("/api/dev/")) {
                if (!isLoopbackAddress(req.socket.remoteAddress)) {
                    send(403, JSON.stringify({ error: "开发接口仅允许本机访问（当前来源不是回环地址）" }));
                    return;
                }
                const pm = deps.pluginManager?.();
                if (req.method === "GET" && url === "/api/dev/plugins") {
                    // 只列 plugin/dev/ 里「我自己写的」插件，市场装的在「已安装插件」那边
                    let list = pm ? pm.getDevStatus() : [];
                    if (!pm) {
                        const infos = await listDevPlugins(devRoot());
                        list = infos.map((x) => ({ name: x.name, loaded: false, enabled: false, error: null, files: x.files.length }));
                    }
                    send(200, JSON.stringify({ plugins: list, restartRequired: pm?.restartRequired ?? false, devDir: devRoot() }));
                    return;
                }
                if (req.method === "GET" && url === "/api/dev/templates") {
                    send(200, JSON.stringify({ templates: DEV_TEMPLATES }));
                    return;
                }
                if (req.method === "GET" && url === "/api/dev/ai") {
                    // 只回状态，不回 Key；页面靠 presets 告诉用户 baseUrl/model 该填什么
                    send(200, JSON.stringify(describeAi(deps.aiConfig?.())));
                    return;
                }
                if (req.method === "POST" && url === "/api/dev/ai/config") {
                    // 控制台改 AI 配置：写回 config.json 的 ai 段，Key 只在服务端流转
                    if (!deps.saveAiConfig) {
                        send(501, JSON.stringify({ ok: false, error: "当前版本不支持在控制台改 AI 配置" }));
                        return;
                    }
                    let body = null;
                    try {
                        body = JSON.parse(await readBody());
                    }
                    catch {
                        send(400, JSON.stringify({ ok: false, error: "提交内容不是合法 JSON" }));
                        return;
                    }
                    const norm = normalizeAiPatch(body);
                    if (!norm.ok) {
                        send(400, JSON.stringify({ ok: false, error: norm.error }));
                        return;
                    }
                    try {
                        await deps.saveAiConfig(norm.patch);
                        send(200, JSON.stringify({ ok: true, saved: Object.keys(norm.patch), status: describeAi(deps.aiConfig?.()) }));
                    }
                    catch (e) {
                        send(500, JSON.stringify({ ok: false, error: `保存失败：${String(e?.message ?? e)}` }));
                    }
                    return;
                }
                if (req.method === "POST" && url === "/api/dev/ai/test") {
                    // 测试连接：一条极短请求，只验证 baseUrl / model / Key
                    if (aiBusy) {
                        send(429, JSON.stringify({ ok: false, error: "上一次请求还没结束，稍等下再测" }));
                        return;
                    }
                    aiBusy = true;
                    try {
                        const probe = deps.aiProbe ?? ((c) => probeAi(c));
                        const r = await probe(deps.aiConfig?.());
                        send(200, JSON.stringify(r));
                    }
                    catch (e) {
                        send(500, JSON.stringify({ ok: false, message: `测试失败：${String(e?.message ?? e)}`, latencyMs: 0 }));
                    }
                    finally {
                        aiBusy = false;
                    }
                    return;
                }
                if (req.method === "POST" && url === "/api/dev/ai/generate") {
                    if (aiBusy) {
                        send(429, JSON.stringify({ ok: false, error: "上一次生成还没结束，等它返回再点" }));
                        return;
                    }
                    const body = JSON.parse(await readBody());
                    const name = typeof body.name === "string" ? body.name.trim() : "";
                    const instruction = typeof body.instruction === "string" ? body.instruction : "";
                    if (!isSafeDevPluginName(name)) {
                        send(400, JSON.stringify({ ok: false, error: "先填插件名（字母/数字/下划线，如 my_plugin）" }));
                        return;
                    }
                    // 已有文件交给模型参考：只读入口，避免把整个目录塞进提示词
                    let existing;
                    const info = await readDevPlugin(devRoot(), name);
                    if (info) {
                        const entryCode = (await readDevPluginFile(devRoot(), name, info.entry)) ?? "";
                        existing = [{ path: info.entry, code: entryCode.slice(0, DEV_MAX_FILE_BYTES) }];
                    }
                    aiBusy = true;
                    try {
                        const r = await generateDevPlugin({ cfg: deps.aiConfig?.(), instruction, name, existing });
                        send(r.ok ? 200 : 400, JSON.stringify(r));
                    }
                    catch (e) {
                        send(500, JSON.stringify({ ok: false, attempts: 0, errors: [], error: `生成失败：${String(e?.message ?? e)}` }));
                    }
                    finally {
                        aiBusy = false;
                    }
                    return;
                }
                if (req.method === "GET" && url === "/api/dev/plugin") {
                    const name = urlObj.searchParams.get("name") ?? "";
                    if (!isSafeDevPluginName(name)) {
                        send(400, JSON.stringify({ error: "插件名非法" }));
                        return;
                    }
                    const info = await readDevPlugin(devRoot(), name);
                    if (!info) {
                        send(404, JSON.stringify({ error: "插件目录不存在" }));
                        return;
                    }
                    const code = (await readDevPluginFile(devRoot(), name, info.entry)) ?? "";
                    send(200, JSON.stringify({ name, entry: info.entry, files: info.files, code, size: code.length }));
                    return;
                }
                if (req.method === "GET" && url === "/api/dev/file") {
                    const name = urlObj.searchParams.get("name") ?? "";
                    const path = urlObj.searchParams.get("path") ?? "";
                    if (!isSafeDevPluginName(name) || !isSafeDevFilePath(path)) {
                        send(400, JSON.stringify({ error: "插件名或文件名非法" }));
                        return;
                    }
                    const code = await readDevPluginFile(devRoot(), name, path);
                    if (code === null) {
                        send(404, JSON.stringify({ error: "文件不存在" }));
                        return;
                    }
                    send(200, JSON.stringify({ name, path, code, size: code.length }));
                    return;
                }
                if (req.method === "GET" && url === "/api/dev/sandbox") {
                    send(200, JSON.stringify(devSandboxStatus(bridge.listBots())));
                    return;
                }
                if (req.method === "POST" && url === "/api/dev/sandbox/start") {
                    // 沙盒未配置就按默认 8800 建一个；已配置只是停用的话直接启用
                    const cfgNow = readConfig();
                    const existing = (Array.isArray(cfgNow.bots) ? cfgNow.bots : []).find((b) => b?.type === "sandbox");
                    const port = Number(existing?.port ?? 8800);
                    const now = devSandboxStatus(bridge.listBots());
                    const inUse = await devPortInUse(port);
                    if (!now.running && inUse) {
                        send(500, JSON.stringify({
                            error: `端口 ${port} 已被其他程序占用。关掉占用它的程序，或到「机器人」页把沙盒端口改成 8801 再点一次。`,
                            port,
                            running: false,
                        }));
                        return;
                    }
                    try {
                        if (existing) {
                            await devWithTimeout(bridge.enableBot(String(existing.botId)), 15000, "启动超时（15 秒）：适配器没有在预期时间内就绪，请查看运行日志");
                        }
                        else {
                            await devWithTimeout(bridge.addBot({ botId: "sandbox", type: "sandbox", port: 8800, enable: true }), 15000, "启动超时（15 秒）：适配器没有在预期时间内就绪，请查看运行日志");
                        }
                    }
                    catch (e) {
                        send(500, JSON.stringify({ error: `沙盒启动失败：${String(e?.message ?? e)}` }));
                        return;
                    }
                    send(200, JSON.stringify(devSandboxStatus(bridge.listBots())));
                    return;
                }
                if (req.method === "POST" && url === "/api/dev/plugin/check") {
                    const body = JSON.parse(await readBody());
                    const code = typeof body.code === "string" ? body.code : "";
                    const rel = (typeof body.path === "string" && body.path.trim()) || DEV_ENTRY_TS;
                    if (code.length > DEV_CODE_LIMIT) {
                        send(413, JSON.stringify({ ok: false, error: `代码超过 ${DEV_CODE_LIMIT / 1024} KB 上限` }));
                        return;
                    }
                    // 只有入口文件需要 definePlugin 契约；子文件只管语法
                    const isEntry = rel === DEV_ENTRY_TS || rel === DEV_ENTRY_JS;
                    if (isEntry) {
                        const contract = devContractIssue(code);
                        if (contract) {
                            send(200, JSON.stringify({ ok: false, contract }));
                            return;
                        }
                    }
                    const esm = devEsmIssue(code);
                    if (esm) {
                        // 打包时已注入 __dirname/require 兜底，这里只提示，不强拦手写代码
                        send(200, JSON.stringify({ ok: true, errors: [], skipped: false, warning: esm }));
                        return;
                    }
                    const isCode = /\.(ts|js|mjs|cjs)$/.test(rel);
                    const syn = isCode ? await devSyntaxCheck(code) : { ok: true, errors: [], skipped: false };
                    send(200, JSON.stringify({ ok: syn.ok, errors: syn.errors, skipped: syn.skipped === true }));
                    return;
                }
                if (req.method === "POST" && url === "/api/dev/plugin/save") {
                    const body = JSON.parse(await readBody());
                    const name = typeof body.name === "string" ? body.name.trim() : "";
                    const rel = (typeof body.path === "string" && body.path.trim()) || DEV_ENTRY_TS;
                    const code = typeof body.code === "string" ? body.code : "";
                    const enableAfter = body.enable !== false;
                    if (!isSafeDevPluginName(name)) {
                        send(400, JSON.stringify({ ok: false, error: "插件名只能用字母/数字/下划线/点/短横线，且必须以字母或数字开头" }));
                        return;
                    }
                    if (!isSafeDevFilePath(rel)) {
                        send(400, JSON.stringify({ ok: false, error: "文件名非法：只允许 .ts/.js/.mjs/.cjs/.json/.md/.txt，且不能含 .." }));
                        return;
                    }
                    // 市场里已有同名插件时直接拒绝：两边同名会互相顶掉，排查起来极费劲
                    if (installedPlugins().includes(name)) {
                        send(409, JSON.stringify({
                            ok: false,
                            error: `plugin/ts/ 里已有同名插件「${name}」，开发区的插件请换个名字（或先卸载市场版本）`,
                        }));
                        return;
                    }
                    const dir = devPluginDir(devRoot(), name);
                    if (!dir) {
                        send(400, JSON.stringify({ ok: false, error: "插件名非法" }));
                        return;
                    }
                    // 新插件没有目录时必须先写入口，避免出现「有子文件没入口」的半成品
                    if (!existsSync(dir) && rel !== DEV_ENTRY_TS) {
                        send(400, JSON.stringify({ ok: false, error: "新插件请先保存入口 index.ts，再添加其它文件" }));
                        return;
                    }
                    if (!code.trim()) {
                        send(400, JSON.stringify({ ok: false, error: "代码为空" }));
                        return;
                    }
                    if (code.length > DEV_MAX_FILE_BYTES) {
                        send(413, JSON.stringify({ ok: false, error: `单个文件超过 ${DEV_MAX_FILE_BYTES / 1024} KB 上限` }));
                        return;
                    }
                    const isEntry = rel === DEV_ENTRY_TS || rel === DEV_ENTRY_JS;
                    if (isEntry) {
                        const contract = devContractIssue(code);
                        if (contract) {
                            send(400, JSON.stringify({ ok: false, error: contract }));
                            return;
                        }
                    }
                    const esm = devEsmIssue(code);
                    const warnings = [];
                    if (esm) {
                        warnings.push(`CommonJS 写法：${esm}（打包已自动兜底，能跑，但建议照上面改成 ESM）`);
                    }
                    const isCode = /\.(ts|js|mjs|cjs)$/.test(rel);
                    const syn = isCode ? await devSyntaxCheck(code) : { ok: true, errors: [], skipped: false };
                    if (!syn.ok) {
                        const first = syn.errors[0];
                        send(400, JSON.stringify({
                            ok: false,
                            error: `语法错误${first?.line ? `（第 ${first.line} 行）` : ""}：${first?.text ?? "无法解析"}`,
                            errors: syn.errors,
                        }));
                        return;
                    }
                    if (syn.skipped)
                        warnings.push("包内未找到 esbuild，已跳过语法校验");
                    if (syn.skipped)
                        warnings.push("包内未找到 esbuild，已跳过语法校验");
                    if (isCode) {
                        const risk = scanPluginSource(code);
                        if (risk.risk !== "低") {
                            warnings.push(`静态扫描：风险等级「${risk.risk}」` + (risk.findings.length ? `，命中 ${risk.findings.length} 条规则` : ""));
                        }
                    }
                    const before = await readDevPlugin(devRoot(), name);
                    if (before && !before.files.some((f) => f.path === rel) && before.files.length >= DEV_MAX_FILES) {
                        send(400, JSON.stringify({ ok: false, error: `单个插件最多 ${DEV_MAX_FILES} 个文件` }));
                        return;
                    }
                    const backupWarn = devBackupDir(name, dir);
                    if (backupWarn)
                        warnings.push(backupWarn);
                    // 先写临时文件再改名：避免加载器/打包器读到写了一半的源码
                    const full = devFilePath(devRoot(), name, rel);
                    if (!full) {
                        send(400, JSON.stringify({ ok: false, error: "文件名非法" }));
                        return;
                    }
                    try {
                        mkdirSync(dirname(full), { recursive: true });
                        const tmp = full + ".tmp";
                        writeFileSync(tmp, code, "utf-8");
                        renameSync(tmp, full);
                    }
                    catch (e) {
                        send(500, JSON.stringify({ ok: false, error: `写入失败：${String(e?.message ?? e)}` }));
                        return;
                    }
                    // 立即重载（不等文件监听的去抖）；开发区插件会先重新打包再加载
                    if (pm) {
                        try {
                            await pm.reloadPlugin(name);
                        }
                        catch {
                            // reloadPlugin 内部已记录失败原因
                        }
                    }
                    let enableError = null;
                    let status = pm?.getDevStatus().find((x) => x.name === name) ?? null;
                    if (enableAfter && pm && status?.loaded) {
                        try {
                            await bridge.enablePlugin(name);
                        }
                        catch (e) {
                            enableError = String(e?.message ?? e);
                        }
                        status = pm.getDevStatus().find((x) => x.name === name) ?? null;
                    }
                    const after = await readDevPlugin(devRoot(), name);
                    const loaded = !!status?.loaded;
                    const error = status?.error ?? null;
                    const okNow = loaded && !error;
                    send(okNow ? 200 : 400, JSON.stringify({
                        ok: okNow,
                        loaded,
                        enabled: !!status?.enabled,
                        error,
                        enableError,
                        name,
                        path: rel,
                        files: after?.files ?? [],
                        warnings,
                        message: okNow
                            ? `已保存 ${rel} 并热加载${status?.enabled ? "，插件已启用" : "（未启用）"}`
                            : `已写入 plugin/dev/${name}/${rel}；${error ?? "未知原因"}`,
                        written: true,
                    }));
                    return;
                }
                if (req.method === "POST" && url === "/api/dev/plugin/file/new") {
                    const body = JSON.parse(await readBody());
                    const name = typeof body.name === "string" ? body.name.trim() : "";
                    const rel = typeof body.path === "string" ? body.path.trim() : "";
                    if (!isSafeDevPluginName(name) || !isSafeDevFilePath(rel)) {
                        send(400, JSON.stringify({ ok: false, error: "插件名或文件名非法" }));
                        return;
                    }
                    if (rel === DEV_ENTRY_TS || rel === DEV_ENTRY_JS) {
                        send(400, JSON.stringify({ ok: false, error: "入口文件不能重复创建" }));
                        return;
                    }
                    const info = await readDevPlugin(devRoot(), name);
                    if (!info) {
                        send(404, JSON.stringify({ ok: false, error: "插件目录不存在，请先保存入口 index.ts" }));
                        return;
                    }
                    if (info.files.some((f) => f.path === rel)) {
                        send(409, JSON.stringify({ ok: false, error: `${rel} 已存在` }));
                        return;
                    }
                    if (info.files.length >= DEV_MAX_FILES) {
                        send(400, JSON.stringify({ ok: false, error: `单个插件最多 ${DEV_MAX_FILES} 个文件` }));
                        return;
                    }
                    const stub = rel.endsWith(".json")
                        ? "{\n}\n"
                        : rel.endsWith(".md")
                            ? `# ${rel}\n`
                            : "// 新文件\n";
                    const ok = await writeDevPluginFile(devRoot(), name, rel, stub);
                    if (!ok) {
                        send(400, JSON.stringify({ ok: false, error: "创建失败：文件名非法" }));
                        return;
                    }
                    const after = await readDevPlugin(devRoot(), name);
                    send(200, JSON.stringify({ ok: true, path: rel, files: after?.files ?? [] }));
                    return;
                }
                if (req.method === "POST" && url === "/api/dev/plugin/file/delete") {
                    const body = JSON.parse(await readBody());
                    const name = typeof body.name === "string" ? body.name.trim() : "";
                    const rel = typeof body.path === "string" ? body.path.trim() : "";
                    if (!isSafeDevPluginName(name) || !isSafeDevFilePath(rel)) {
                        send(400, JSON.stringify({ ok: false, error: "插件名或文件名非法" }));
                        return;
                    }
                    if (rel === DEV_ENTRY_TS || rel === DEV_ENTRY_JS) {
                        send(400, JSON.stringify({ ok: false, error: "入口文件不能单独删除；要删整个插件请用「删除插件」" }));
                        return;
                    }
                    const info = await readDevPlugin(devRoot(), name);
                    if (info)
                        devBackupDir(name, devPluginDir(devRoot(), name) ?? "");
                    const ok = await removeDevPluginFile(devRoot(), name, rel);
                    if (!ok) {
                        send(404, JSON.stringify({ ok: false, error: "文件不存在" }));
                        return;
                    }
                    // 子文件被删也要重新打包，否则旧内容还留在 bundle 里
                    if (pm) {
                        try {
                            await pm.reloadPlugin(name);
                        }
                        catch {
                            // 重载失败原因已记录
                        }
                    }
                    const after = await readDevPlugin(devRoot(), name);
                    send(200, JSON.stringify({ ok: true, path: rel, files: after?.files ?? [] }));
                    return;
                }
                if (req.method === "POST" && url === "/api/dev/plugin/delete") {
                    const body = JSON.parse(await readBody());
                    const name = typeof body.name === "string" ? body.name.trim() : "";
                    if (!isSafeDevPluginName(name)) {
                        send(400, JSON.stringify({ ok: false, error: "插件名非法" }));
                        return;
                    }
                    const dir = devPluginDir(devRoot(), name);
                    if (!dir || !existsSync(dir)) {
                        send(404, JSON.stringify({ ok: false, error: "插件目录不存在" }));
                        return;
                    }
                    devBackupDir(name, dir);
                    try {
                        // 先停用（顺手把 config 里的开关关掉），再删目录触发卸载
                        await bridge.disablePlugin(name);
                    }
                    catch {
                        // 插件本来就没启用时忽略
                    }
                    try {
                        await removeDevPlugin(devRoot(), name);
                    }
                    catch (e) {
                        send(500, JSON.stringify({ ok: false, error: `删除失败：${String(e?.message ?? e)}` }));
                        return;
                    }
                    if (pm) {
                        try {
                            await pm.reloadPlugin(name);
                        }
                        catch {
                            // 卸载异常不影响返回结果
                        }
                    }
                    send(200, JSON.stringify({
                        ok: true,
                        message: `已删除 plugin/dev/${name}/（整个插件目录），旧版本留在 app/data/dev/history/${name}/`,
                    }));
                    return;
                }
            }
            send(404, JSON.stringify({ error: "Not Found" }));
        }
        catch (e) {
            // 请求体过大等场景下 socket 可能已销毁，避免二次写入抛错
            if (!res.headersSent && !res.destroyed) {
                send(500, JSON.stringify({ error: e.message }));
            }
        }
    });
    // 端口占用时自动顺延：否则会出现「日志说启动完成、浏览器却打不开」的假启动。
    // 顺延结果会写进日志，用户照日志里的地址打开即可。
    const MAX_PORT_TRIES = 10;
    const startPort = port;
    const announce = (p) => {
        const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
        const baseUrl = `http://${displayHost}:${p}/`;
        const note = p === port ? "" : `（${port} 被占用，已自动改用 ${p}；如需固定请修改 config.json 的 webui.port）`;
        if (staticToken) {
            origLog(`[WebUI] 控制台已启动（静态令牌模式）: ${baseUrl}?token=${staticToken}${note}`);
        }
        else if (credential) {
            origLog(`[WebUI] 控制台已启动: ${baseUrl} （使用访问密码登录）${note}`);
        }
        else {
            origLog(`[WebUI] 控制台已启动: ${baseUrl} （首次访问请设置访问密码，仅限本机）${note}`);
        }
        // 非回环监听：密码/令牌会以明文 HTTP 传输，明确告警
        if (!(host === "127.0.0.1" || host === "localhost" || host === "::1")) {
            origWarn("[WebUI] 警告：当前监听非回环地址，密码/令牌将通过明文 HTTP 传输；请使用 SSH 隧道或 HTTPS 反向代理");
        }
    };
    const listenOn = (p, left) => {
        let onListening = null;
        const onError = (e) => {
            if (onListening) {
                server.removeListener("listening", onListening);
                onListening = null;
            }
            if (e?.code === "EADDRINUSE") {
                if (left > 1) {
                    origWarn(`[WebUI] 端口 ${p} 已被占用，尝试 ${p + 1} ...`);
                    listenOn(p + 1, left - 1);
                    return;
                }
                origError(`[WebUI] 端口 ${startPort}~${p} 全部被占用，控制台未能启动。`);
                origError(`[WebUI] 请修改 config.json 的 webui.port（例如 8090）后重新启动；机器人仍在运行。`);
                return;
            }
            origError(`[WebUI] 启动失败: ${e.message}`);
        };
        onListening = () => {
            server.removeListener("error", onError);
            announce(p);
            // 启动成功后仍需兜住运行期错误，避免无人接管的 error 事件把进程带崩
            server.on("error", (e) => origError(`[WebUI] 运行期错误: ${e.message}`));
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(p, host);
    };
    listenOn(port, MAX_PORT_TRIES);
    return {
        // 等待 server 真正关闭后再返回，避免热重载换端口时 EADDRINUSE
        async close() {
            for (const res of sseClients) {
                try {
                    res.end();
                }
                catch { /* ignore */ }
            }
            sseClients.clear();
            await new Promise((done) => {
                let settled = false;
                let timer;
                const finish = () => {
                    if (settled)
                        return;
                    settled = true;
                    if (timer)
                        clearTimeout(timer);
                    done();
                };
                try {
                    server.close(() => finish());
                    // 断开空闲 keep-alive 连接，让 close 回调尽快触发（不中断进行中的请求）
                    server.closeIdleConnections?.();
                }
                catch {
                    finish();
                }
                timer = setTimeout(finish, 1500);
            });
        },
    };
}


