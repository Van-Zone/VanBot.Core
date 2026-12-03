// 开发页的 AI 写代码（OpenAI 兼容协议）
//
// 设计取舍：
// - 只用「用户自己的 Key」：Key 只在服务端使用，浏览器拿不到，也不写进页面 JS。
// - 只做「生成 -> 自动校验 -> 错误回灌重试」，不自动保存/启用：插件在本机有执行权限，
//   最后一步（写盘并加载）必须由人点一下「保存并加载」。
// - 校验是真的跑：契约检查 + 每个文件语法检查 + 在临时目录里真打一次包，
//   这样「缺少 ./rules.js」「用了不存在的 ctx 方法」这类问题在模型那轮就被发现，
//   而不是等用户保存后才发现插件加载不起来。
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { bundleDevPlugin, isSafeDevFilePath, DEV_ENTRY_TS, DEV_ENTRY_JS, DEV_MAX_FILES, DEV_MAX_FILE_BYTES } from "./devPlugins.js";
// 常见几家（都兼容 OpenAI 的 /chat/completions），只是给用户照着填，不写死
export const AI_PRESETS = [
    { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", note: "便宜、代码质量稳" },
    { id: "zhipu", name: "智谱 BigModel", baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4.5", note: "国内直连、速度快" },
    { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", note: "需要能访问 api.openai.com" },
];
const INSTRUCTION_LIMIT = 4000;
// 从网页/聊天窗口粘贴的地址常带零宽字符（U+200B）、BOM、不换行空格：
// 肉眼完全看不出来，但拼出来的 URL 会变成 .../v4/chat/completions%E2%80%8B 直接 404。
const INVISIBLE_RE = /[\u200b\u200c\u200d\u2060\ufeff\u00a0\u200e\u200f]/g;
function cleanText(v) {
    return String(v ?? "").replace(INVISIBLE_RE, "").trim();
}
// 给页面的状态：永远不返回 apiKey（连脱敏都不返回，避免猜长度）
export function describeAi(cfg) {
    const baseUrl = cleanText(cfg?.baseUrl);
    const model = cleanText(cfg?.model);
    const key = cleanText(cfg?.apiKey);
    const enabled = cfg?.enable !== false;
    const missing = [];
    if (!baseUrl)
        missing.push("baseUrl");
    if (!model)
        missing.push("model");
    if (!key || key.startsWith("${"))
        missing.push("apiKey");
    return {
        configured: missing.length === 0,
        enabled,
        baseUrl,
        model,
        maxAttempts: Number(cfg?.maxAttempts) >= 0 ? Number(cfg?.maxAttempts) : 2,
        timeoutMs: Number(cfg?.timeoutMs) > 0 ? Number(cfg?.timeoutMs) : 60000,
        keySet: Boolean(key) && !key.startsWith("${"),
        reason: missing.length ? `还没配置：缺 ${missing.join("、")}` : enabled ? "已配置" : "ai.enable = false，AI 写代码已关闭",
        presets: AI_PRESETS,
        configPath: "config.json → ai",
    };
}
function joinUrl(baseUrl) {
    // 兜底再洗一遍：手改 config.json 带进来的不可见字符不能进 URL
    const b = cleanText(baseUrl).replace(/\/+$/, "");
    if (/\/chat\/completions$/.test(b))
        return b;
    return b + "/chat/completions";
}
// 校验控制台提交的配置：只做「能不能写进 config.json」的判断，不碰网络
export function normalizeAiPatch(raw) {
    if (!raw || typeof raw !== "object")
        return { ok: false, error: "提交内容不是对象" };
    const patch = {};
    if (typeof raw.enable === "boolean")
        patch.enable = raw.enable;
    if (raw.baseUrl !== undefined) {
        if (typeof raw.baseUrl !== "string")
            return { ok: false, error: "baseUrl 必须是字符串" };
        const v = cleanText(raw.baseUrl).replace(/\/+$/, "");
        if (!v)
            return { ok: false, error: "baseUrl 不能为空（例：https://api.deepseek.com/v1）" };
        if (!/^https?:\/\/[^\s]+$/i.test(v))
            return { ok: false, error: "baseUrl 必须以 http:// 或 https:// 开头" };
        patch.baseUrl = v;
    }
    if (raw.model !== undefined) {
        if (typeof raw.model !== "string")
            return { ok: false, error: "model 必须是字符串" };
        const v = cleanText(raw.model);
        if (!v)
            return { ok: false, error: "model 不能为空（例：deepseek-chat）" };
        if (v.length > 100)
            return { ok: false, error: "model 太长（最多 100 个字符）" };
        patch.model = v;
    }
    if (raw.apiKey !== undefined) {
        if (typeof raw.apiKey !== "string")
            return { ok: false, error: "apiKey 必须是字符串" };
        const v = cleanText(raw.apiKey);
        if (v.length > 400)
            return { ok: false, error: "apiKey 太长（最多 400 个字符）" };
        if (/\s/.test(v))
            return { ok: false, error: "apiKey 里不能有空格或换行" };
        patch.apiKey = v;
    }
    if (raw.maxAttempts !== undefined) {
        const n = Number(raw.maxAttempts);
        if (!Number.isInteger(n) || n < 0 || n > 5)
            return { ok: false, error: "maxAttempts 只能是 0-5 的整数" };
        patch.maxAttempts = n;
    }
    if (raw.timeoutMs !== undefined) {
        const n = Number(raw.timeoutMs);
        if (!Number.isInteger(n) || n < 3000 || n > 300000)
            return { ok: false, error: "timeoutMs 只能是 3000-300000 的整数" };
        patch.timeoutMs = n;
    }
    if (!Object.keys(patch).length)
        return { ok: false, error: "没有要保存的字段" };
    return { ok: true, patch };
}
// 思考型模型（如智谱 glm-4.1v-thinking-*）会把推理过程塞在 content 里，
// 里面常有花括号和反引号，直接解析 JSON 会被带偏，所以先剥掉思考段
function stripThinking(content) {
    let t = content.replace(/<think[^>]*>[\s\S]*?<\/think>/gi, "");
    t = t.replace(/<reasoning[^>]*>[\s\S]*?<\/reasoning>/gi, "");
    // 被 max_tokens 截断、只有开头没有收尾的思考段：从最后一个 </think> 之后取
    const lastEnd = t.lastIndexOf("</think>");
    if (lastEnd >= 0)
        t = t.slice(lastEnd + "</think>".length);
    return t.trim();
}
// 「测试连接」：发一条极短的请求，只验证 baseUrl / model / Key 能用
export async function probeAi(cfg, deps) {
    const status = describeAi(cfg);
    if (!status.configured)
        return { ok: false, message: status.reason, latencyMs: 0 };
    const started = Date.now();
    try {
        const chat = deps?.chat ?? chatOnce;
        const reply = await chat({ baseUrl: status.baseUrl, model: status.model, apiKey: cleanText(cfg?.apiKey), timeoutMs: 20000 }, [{ role: "user", content: "只回复两个字：可用" }]);
        // 思考型模型会把推理写在回复里，展示时剥掉，只留答案
        const shown = stripThinking(reply) || reply;
        return { ok: true, message: `连接正常，模型回复：${shown.slice(0, 40)}`, latencyMs: Date.now() - started };
    }
    catch (e) {
        return { ok: false, message: `连接失败：${String(e?.message ?? e)}`, latencyMs: Date.now() - started };
    }
}
const SYSTEM_PROMPT = `你是 VanBot.Core 框架的插件作者，按用户需求写出能直接加载运行的插件代码。

【硬性契约，违反就无法加载】
1. 入口文件必须叫 index.ts，内容必须是：
   import { definePlugin } from "../../../src/core/pluginContext.js"
   export default definePlugin({ name, version, description, requiresCapabilities }, (ctx) => ({ onEvent: async (event) => { ... } }))
   —— 内核引用路径一字不能改（开发区在 plugin/dev/，相对 app/src 深三层）。
1.1 要发文本回复的插件，meta 里必须写 requiresCapabilities: ["text"]，不要留成空数组 []（会拿不到回复能力）。
2. 只允许 import 相对路径的本地子文件（写带 .js 后缀，例如 "./rules.js"）和 node 内置模块。
   不要 import 任何 npm 包，也不要用 fetch 之外的网络库。
3. 子文件名只能是 .ts / .js / .json / .md / .txt，每个文件不超过 200 KB，一个插件最多 60 个文件。
4. 事件对象关键字段：event.postType（"group_message" | "private_message" | "notice" | "request" | "meta_event"）、
   event.messageType（"private_message" | "group_message"）、event.groupId、event.userId、event.message。
   文本要自己拼：const text = (event.message ?? []).filter(s => s.type === "text").map(s => String(s.data?.text ?? "")).join("")
   判断群聊只看 event.messageType === "group_message"（内核统一补齐这个字段，适配器差异已被抹平）。
   不要用 event.postType 判断群聊，不要写 postType !== "message" 就 return，也不要把 messageType 和 postType 用 && 串起来。
4.1 代码里所有字符串统一用双引号 "..."；文案里要强调某个词就写中文引号「」，绝对不要在半角单引号里再嵌半角单引号（会直接语法错误）。
   所有反斜杠只用于必要的转义（\\n），不要在 JSON 里写 \\" 或 \\' 这种额外一层的转义。
5. ctx 提供的方法只有这些（不要发明别的方法）：
   - ctx.reply(event, message)           回复（自动降级到内核发送）
   - ctx.throttle(key, ms)               滑动窗口限流，窗口内第二次调用返回 false
   - ctx.setTimeout(fn, ms) / ctx.setInterval(fn, ms) / ctx.clearTimeout / ctx.clearInterval（卸载自动清理）
   - ctx.on(name, fn) / ctx.off(name, fn) 订阅事件总线
   - ctx.hasCapabilities(["text"])       能力判断
   - ctx.api（受控代理 API，必须先在 meta.apis 里声明，否则调用会抛错）
6. 凡是自动回复，必须先用 ctx.throttle 做冷却，key 里带上会话/用户维度，避免刷屏。
7. 开发区按 ESM 加载：绝对不要写 __dirname、__filename、require、module.exports、exports（运行时会直接报 __dirname is not defined in ES module scope）。
   需要读写插件自己目录下的文件：const here = new URL("./", import.meta.url)，然后配合 node:fs/promises 用 here 拼路径。

【输出格式（必须照做）】
第 1 行写：NOTE: 一句话说明插件做了什么
然后每个文件一个代码块，代码块的信息串里写 path=文件名，块内就是完整文件内容，例如：

\`\`\`ts path=index.ts
import { definePlugin } from "../../../src/core/pluginContext.js"
...
\`\`\`

\`\`\`ts path=rules.ts
export const GREET = "你好"
\`\`\`

要求：
- 只输出 NOTE 行 + 代码块，不要解释、不要省略号、不要在代码块外再写代码。
- 代码块内不要做额外缩进，文件内容要能直接保存运行。
- 如果确实只能用 JSON，才可以输出 {"note":"","files":[{"path":"index.ts","code":"..."}]}，但代码块格式优先。`;
function buildMessages(input) {
    const existingList = (input.existing ?? []).map((f) => f.path).join("、") || "（空目录）";
    const user = [
        `插件名：${input.name}`,
        `目录里已有文件：${existingList}`,
        `需求：${input.instruction}`,
    ];
    if (input.existing?.length) {
        const entry = input.existing.find((f) => f.path === DEV_ENTRY_TS || f.path === DEV_ENTRY_JS);
        if (entry)
            user.push(`现有入口文件内容（需要时在此基础上改）：\n${entry.code.slice(0, DEV_MAX_FILE_BYTES)}`);
    }
    if (input.feedback?.length) {
        user.push(`上次生成没通过校验，请修正这些问题后重新给出完整文件：\n- ${input.feedback.join("\n- ")}`);
    }
    return [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: user.join("\n\n") },
    ];
}
// 模型偶尔会写出非法 JSON 转义，整段解析失败就白跑一轮，这里做几处常见修复再解析：
//  - `\'` 这种 JSON 不允许的转义
//  - `\\"` 这种双重转义的引号（模型自己把自己的转义又转义了一遍）
//  - 尾随逗号
// 最后再兜一档：整体把 `\\` 折成 `\`（有的模型整篇都双重转义）
function repairJson(text) {
    let t = text;
    t = t.replace(/\\'/g, "'");
    t = t.replace(/\\\\"/g, '\\"');
    t = t.replace(/\\`/g, "`");
    t = t.replace(/,\s*([}\]])/g, "$1");
    return t;
}
function parseJsonLoose(slice) {
    const candidates = [slice, repairJson(slice), repairJson(slice).replace(/\\\\/g, "\\")];
    let lastErr = "";
    for (const c of candidates) {
        try {
            return { ok: true, data: JSON.parse(c) };
        }
        catch (e) {
            if (!lastErr)
                lastErr = String(e?.message ?? e);
        }
    }
    return { ok: false, error: lastErr };
}
// 代码块格式（首选）：```ts path=index.ts ... ```。
// 相比 JSON，代码块不需要转义，模型爱怎么写引号都不会把结构写坏。
function parseFencedFiles(text) {
    const raw = [];
    const re = /```([^\n`]*)\r?\n([\s\S]*?)```/g;
    let m;
    while ((m = re.exec(text))) {
        const info = cleanText(m[1]);
        let body = m[2];
        let path = /(?:path|file)\s*=\s*\.?\/?([^\s]+)/i.exec(info)?.[1] ?? "";
        if (!path) {
            // 也兼容在代码块第一行写注释标路径
            const firstLine = body.split("\n")[0] ?? "";
            const fm = /^\s*(?:\/\/|#)\s*(?:path|file)\s*[:=]\s*([^\s]+)/i.exec(firstLine);
            if (fm) {
                path = fm[1];
                body = body.split("\n").slice(1).join("\n");
            }
        }
        const code = body.replace(/^\n+/, "").replace(/\s+$/, "");
        if (!code.trim())
            continue;
        if (/^(json|JSON)$/.test(info) || /^json\b/i.test(info))
            continue; // 整段 JSON 的围栏不是文件
        raw.push({ path: path ? cleanText(path).replace(/^\.\//, "") : "", code });
    }
    if (!raw.length)
        return null;
    // 只有一个块、又没标路径：按入口文件收下
    if (raw.length === 1 && !raw[0].path)
        raw[0].path = DEV_ENTRY_TS;
    const files = [];
    const seen = new Set();
    for (const f of raw) {
        if (!f.path || !isSafeDevFilePath(f.path) || f.code.length > DEV_MAX_FILE_BYTES || seen.has(f.path))
            continue;
        seen.add(f.path);
        files.push({ path: f.path, code: f.code });
    }
    if (!files.length)
        return null;
    const noteM = /(?:^|\n)\s*(?:NOTE|备注|说明)\s*[:：]\s*(.+)/i.exec(text);
    return { note: cleanText(noteM?.[1] ?? "").slice(0, 300), files };
}
// 有些模型会把 JSON 转义写得前后不一致（引号一会儿双转义、一会儿单转义），
// 整段 JSON.parse 必然失败。这里退一步：按 "path"/"code" 直接抠字段，
// 只要路径合法、代码能过后面的契约+语法+打包校验，就仍然可用。
function extractFilesLoose(text) {
    const marks = [];
    const pathRe = /"path"\s*:\s*"([^"\\]+)"/g;
    let m;
    while ((m = pathRe.exec(text))) {
        const codeKey = text.indexOf('"code"', m.index);
        if (codeKey < 0)
            continue;
        const colon = text.indexOf(":", codeKey);
        if (colon < 0)
            continue;
        const quote = text.indexOf('"', colon + 1);
        if (quote < 0)
            continue;
        marks.push({ path: m[1], codeStart: quote + 1 });
    }
    if (!marks.length)
        return null;
    const unescapeLoose = (s) => 
    // 只认常见的转义字符：一串反斜杠 + n/" 之类的一律折成单层，
    // 模型把 \" 写成 \\" 甚至 \\\" 都能收拾回来
    s.replace(/\\+([\\nrt"'`])/g, (_m, ch) => ch === "n" ? "\n" : ch === "r" ? "" : ch === "t" ? "\t" : ch);
    const files = [];
    for (let i = 0; i < marks.length; i++) {
        const cur = marks[i];
        const next = marks[i + 1];
        // 结束位置：下一个文件的 "path" 之前，或整段 JSON 的最后一个 }
        let endIdx = next ? next.codeStart : text.length;
        if (next) {
            const lastQuote = text.lastIndexOf('"', next.codeStart - 1);
            if (lastQuote > cur.codeStart)
                endIdx = lastQuote;
        }
        else {
            endIdx = text.lastIndexOf("}");
            if (endIdx < cur.codeStart)
                endIdx = text.length;
        }
        let code = text.slice(cur.codeStart, endIdx);
        // 去掉结尾残留的 引号/花括号/逗号
        code = code.replace(/["'\s]*[}\]],?["'\s]*$/, "");
        const path = cur.path.trim();
        if (!path || !code.trim())
            continue;
        if (!isSafeDevFilePath(path))
            continue;
        files.push({ path, code: unescapeLoose(code) });
    }
    return files.length ? files : null;
}
// 从模型输出里抠出 JSON：兼容它把 JSON 包在 ```json 里、或者前后多说几句话
// 也要兼容思考型模型先输一段 <think>推理</think> 再给答案
export function parseAiOutput(content) {
    let text = stripThinking(String(content ?? ""));
    // 首选代码块格式：不用转义，最不容易被模型的引号写法带坏
    const fenced = parseFencedFiles(text);
    if (fenced)
        return { ok: true, note: fenced.note, files: fenced.files };
    const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/.exec(text);
    if (fence)
        text = fence[1].trim();
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) {
        // 没给 JSON 就直接把整段当入口代码用，别让用户白等一次
        if (/export\s+default\s+definePlugin/.test(text)) {
            return { ok: true, note: "模型直接输出了入口代码", files: [{ path: DEV_ENTRY_TS, code: text }] };
        }
        return { ok: false, error: "模型没有返回 JSON，也没返回可识别的插件代码" };
    }
    const slice = text.slice(start, end + 1);
    const loose = parseJsonLoose(slice);
    let data = null;
    if (loose.ok)
        data = loose.data;
    else {
        // 转义写坏了：先按字段硬抠一次，能抠出合法文件就继续走校验
        const rescued = extractFilesLoose(slice);
        if (rescued) {
            const note = /"note"\s*:\s*"([^"\\]*)"/.exec(slice)?.[1] ?? "转义修好后解析出的文件";
            return { ok: true, note, files: rescued };
        }
        // 走到这里说明它确实给的是 JSON（只是不合法）：整个 JSON 文本不能当代码收下，
        // 否则契约/语法检查会对着包装层报错，误导用户
        if (!text.startsWith("{")) {
            // 常见情况：模型没给 JSON，直接吐了代码（代码里本来就有花括号），此时按入口代码收下
            if (/export\s+default\s+definePlugin/.test(text)) {
                return { ok: true, note: "模型直接输出了入口代码", files: [{ path: DEV_ENTRY_TS, code: text }] };
            }
        }
        return { ok: false, error: `模型返回的 JSON 不合法（转义或引号写坏了）：${loose.error}` };
    }
    const rawFiles = data?.files;
    if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
        return { ok: false, error: "返回里没有 files 数组" };
    }
    const files = [];
    const seen = new Set();
    for (const f of rawFiles) {
        const path = String(f?.path ?? "").trim();
        const code = String(f?.code ?? "");
        if (!path || !code)
            return { ok: false, error: "files 里有成员缺少 path 或 code" };
        if (!isSafeDevFilePath(path))
            return { ok: false, error: `文件名非法：${path}` };
        if (seen.has(path))
            continue;
        seen.add(path);
        if (code.length > DEV_MAX_FILE_BYTES)
            return { ok: false, error: `${path} 超过 200 KB 上限` };
        files.push({ path, code });
    }
    if (files.length > DEV_MAX_FILES)
        return { ok: false, error: `文件数超过 ${DEV_MAX_FILES} 个上限` };
    const note = String(data?.note ?? "").slice(0, 300);
    return { ok: true, note, files };
}
// 高频写错：内核引用层级写少了。开发目录是 plugin/dev/<名字>，到 app/src 要三层。
// 这类错误一眼就能确定怎么改，直接修掉并在提示里说明，比让模型重写一轮更省 token。
const DEV_IMPORT_TARGET = 'from "../../../src/core/pluginContext.js"';
const ENTRY_IMPORT_FIXES = [
    [/from\s+["']\.\.\/src\/core\/pluginContext(?:\.js)?["']/g, DEV_IMPORT_TARGET],
    [/from\s+["']\.\.\/\.\.\/src\/core\/pluginContext(?:\.js)?["']/g, DEV_IMPORT_TARGET],
    [/from\s+["']\.\.\/\.\.\/\.\.\/src\/core\/pluginContext(?:\.js)?["']/g, DEV_IMPORT_TARGET],
    [/from\s+["']\.\.\/\.\.\/core\/pluginContext(?:\.js)?["']/g, DEV_IMPORT_TARGET],
    [/from\s+["'](?:\.\/)?src\/core\/pluginContext(?:\.js)?["']/g, DEV_IMPORT_TARGET],
];
export function fixKnownEntryIssues(files) {
    const notes = [];
    const out = files.map((f) => {
        if (f.path !== DEV_ENTRY_TS && f.path !== DEV_ENTRY_JS)
            return f;
        const before = f.code;
        let code = f.code;
        for (const [re, to] of ENTRY_IMPORT_FIXES)
            code = code.replace(re, to);
        if (code !== before && !notes.length)
            notes.push("已自动修正内核引用路径（统一写成 ../../../src/core/pluginContext.js）");
        return code === before ? f : { ...f, code };
    });
    return { files: out, notes };
}
// 真校验：契约 + 语法 + 真打一次包
export async function validateAiFiles(files) {
    const errors = [];
    const entry = files.find((f) => f.path === DEV_ENTRY_TS || f.path === DEV_ENTRY_JS);
    if (!entry) {
        errors.push(`缺少入口文件 ${DEV_ENTRY_TS}`);
        return errors;
    }
    const { devContractIssue, devSyntaxCheck, devEsmIssue } = await import("./webui.js");
    const contract = devContractIssue(entry.code);
    if (contract)
        errors.push(`入口契约问题：${contract}`);
    for (const f of files) {
        if (!/\.(ts|js|mjs|cjs)$/.test(f.path))
            continue;
        // CommonJS 写法在 ESM 加载时必炸（__dirname / require / module.exports），
        // 提前拦下来让模型在重试里改掉，比保存时才报错强
        const esm = devEsmIssue(f.code);
        if (esm)
            errors.push(`${f.path}：${esm}`);
        const r = await devSyntaxCheck(f.code);
        if (r.ok)
            continue;
        const e0 = r.errors?.[0];
        errors.push(`${f.path} 语法错误${e0?.line ? `（第 ${e0.line} 行）` : ""}：${e0?.text ?? "无法解析"}`);
    }
    if (errors.length)
        return errors;
    // 打一次包，抓「import 了不存在的子文件」这类运行时才会暴露的问题
    let dir = "";
    try {
        dir = mkdtempSync(join(tmpdir(), "vanbot-ai-"));
        mkdirSync(join(dir, "gen"), { recursive: true });
        for (const f of files) {
            const full = join(dir, "gen", f.path);
            mkdirSync(dirname(full), { recursive: true });
            writeFileSync(full, f.code, "utf-8");
        }
        const r = await bundleDevPlugin(dir, "gen");
        if (!r.ok && !r.skipped) {
            const unresolved = /Could not resolve "([^"]+)"/.exec(String(r.error ?? ""));
            errors.push(unresolved ? `缺少文件 ${unresolved[1]}（要么补上这个文件，要么改 import）` : `打包失败：${r.error}`);
        }
    }
    catch (e) {
        errors.push(`打包校验失败：${String(e?.message ?? e)}`);
    }
    finally {
        if (dir) {
            try {
                rmSync(dir, { recursive: true, force: true });
            }
            catch {
                // 临时目录删不掉不影响结论
            }
        }
    }
    return errors;
}
async function chatOnce(cfg, messages) {
    const timeoutMs = Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : 60000;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
        const res = await fetch(joinUrl(cfg.baseUrl), {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${cfg.apiKey}`,
            },
            body: JSON.stringify({ model: cfg.model, messages, temperature: 0.2, stream: false }),
            signal: ac.signal,
        });
        const text = await res.text();
        let data = null;
        try {
            data = JSON.parse(text);
        }
        catch {
            // 上游返回非 JSON（代理错误页等），下面按原文报错
        }
        if (!res.ok) {
            const msg = data?.error?.message ?? data?.message ?? text.slice(0, 300);
            // 404 基本都是地址拼错：末尾多写了 /chat/completions，或者粘贴时带了不可见字符
            if (res.status === 404) {
                throw new Error(`上游返回 404：${msg}（检查 baseUrl 一般填到 /v1 或 /v4 为止，不要自己加 /chat/completions；也别让末尾带空格或不可见字符）`);
            }
            throw new Error(`上游返回 ${res.status}：${msg}`);
        }
        const content = data?.choices?.[0]?.message?.content;
        if (typeof content !== "string" || !content.trim()) {
            throw new Error("上游没有返回内容（choices[0].message.content 为空）");
        }
        return content;
    }
    catch (e) {
        if (e?.name === "AbortError")
            throw new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
        throw e;
    }
    finally {
        clearTimeout(timer);
    }
}
// 生成主流程：调用 -> 解析 -> 校验 -> 有错就带着报错重写（最多 maxAttempts 轮）
export async function generateDevPlugin(input) {
    const status = describeAi(input.cfg);
    if (!status.configured) {
        return { ok: false, attempts: 0, errors: [], error: status.reason, message: status.reason };
    }
    if (!status.enabled) {
        return { ok: false, attempts: 0, errors: [], error: status.reason, message: status.reason };
    }
    const instruction = String(input.instruction ?? "").trim();
    if (!instruction)
        return { ok: false, attempts: 0, errors: [], error: "先写一句需求，比如「群里发 签到 就回签到排行」", message: "需求为空" };
    if (instruction.length > INSTRUCTION_LIMIT) {
        return {
            ok: false,
            attempts: 0,
            errors: [],
            error: `需求太长（超过 ${INSTRUCTION_LIMIT} 字）`,
            message: "需求过长",
        };
    }
    const cfg = input.cfg;
    const chat = input.deps?.chat ?? chatOnce;
    const validate = input.deps?.validate ?? validateAiFiles;
    // maxAttempts 传 0 是「不要自动重写」的合法设置，别被 || 默认值吃掉
    const rawRounds = Number(cfg.maxAttempts);
    const retryRounds = Number.isInteger(rawRounds) && rawRounds >= 0 ? Math.min(rawRounds, 3) : 2;
    const maxAttempts = retryRounds + 1;
    const errors = [];
    let lastError = "";
    let rounds = 0;
    for (let i = 1; i <= maxAttempts; i++) {
        rounds = i;
        try {
            const content = await chat({ baseUrl: cleanText(cfg.baseUrl), model: cleanText(cfg.model), apiKey: cleanText(cfg.apiKey), timeoutMs: cfg.timeoutMs }, buildMessages({ instruction, name: input.name, existing: input.existing, feedback: i === 1 ? undefined : errors }));
            const parsed = parseAiOutput(content);
            if (!parsed.ok) {
                lastError = parsed.error;
                errors.push(parsed.error);
                continue;
            }
            const fixed = fixKnownEntryIssues(parsed.files);
            const problems = await validate(fixed.files);
            if (!problems.length) {
                const note = [parsed.note, ...fixed.notes].filter(Boolean).join("；");
                return {
                    ok: true,
                    files: fixed.files,
                    note,
                    attempts: i,
                    errors: [],
                    message: i === 1 ? "生成完成，校验通过" : `第 ${i} 轮生成后校验通过`,
                };
            }
            errors.push(...problems);
            lastError = problems[0];
        }
        catch (e) {
            lastError = String(e?.message ?? e);
            errors.push(lastError);
            // 网络/鉴权类错误重试没意义，直接退出
            if (/上游返回 4\d\d|超时|fetch failed|ECONN|ENOTFOUND/i.test(lastError))
                break;
        }
    }
    return {
        ok: false,
        attempts: rounds,
        errors,
        error: lastError || "生成失败",
        message: "生成未通过校验",
    };
}
