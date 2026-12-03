const RULES = [
    { level: "danger", rule: "执行外部进程", re: /\b(child_process|execSync|spawnSync|spawn|execFile|fork)\b/ },
    { level: "danger", rule: "动态执行代码", re: /\b(eval|new\s+Function)\s*\(/ },
    { level: "danger", rule: "VM / 线程能力", re: /\b(vm|worker_threads)\b/ },
    { level: "warn", rule: "读写本地文件", re: /\b(fs|writeFile|writeFileSync|appendFile|unlink|rmSync|rmdir|mkdir)\b/ },
    {
        level: "warn",
        rule: "网络访问",
        re: /(?:from\s+|require\(\s*)["'](?:node:)?(?:http|https|net|dns|dgram|tls)["']|\b(fetch|axios|playwright)\b/,
    },
    { level: "warn", rule: "文件写入/删除调用", re: /\b(rmSync|unlinkSync|unlink|writeFileSync|writeFile|rmdirSync)\s*\(/ },
    { level: "info", rule: "读取环境变量", re: /\bprocess\.env\b/ },
    { level: "info", rule: "发起网络请求", re: /\b(fetch|axios)\s*\(/ },
];
// 去掉注释，保留行号，避免注释里的关键词造成误报
function maskComments(source) {
    return source
        .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
        .replace(/(^|[^:])\/\/[^\n]*/g, (m, prefix) => prefix + " ".repeat(m.length - prefix.length));
}
function extractStringList(source, key) {
    const m = source.match(new RegExp(`${key}\\s*:\\s*\\[([\\s\\S]*?)\\]`));
    if (!m)
        return [];
    return [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]);
}
export function scanPluginSource(source) {
    const masked = maskComments(source);
    const lines = source.split(/\r?\n/);
    const maskedLines = masked.split(/\r?\n/);
    const findings = [];
    const seen = new Set();
    for (let i = 0; i < maskedLines.length; i++) {
        const line = maskedLines[i];
        for (const rule of RULES) {
            if (!rule.re.test(line))
                continue;
            const key = `${rule.rule}:${i + 1}`;
            if (seen.has(key))
                continue;
            seen.add(key);
            findings.push({
                level: rule.level,
                rule: rule.rule,
                line: i + 1,
                code: (lines[i] ?? "").trim().slice(0, 160),
            });
        }
    }
    const declaredApis = extractStringList(source, "apis");
    const calledApis = [
        ...new Set([...source.matchAll(/ctx\s*\.\s*api\s*\??\.\s*([A-Za-z_]\w*)\s*\(/g)].map((m) => m[1])),
    ];
    // 方法名 → 代理 API 名称（用于判断是否已在 meta.apis 声明）
    const METHOD_TO_API = {
        listBots: "bot.list",
        getBotStatus: "bot.status",
        enableBot: "bot.enable",
        disableBot: "bot.disable",
        addBot: "bot.add",
        removeBot: "bot.remove",
        listPlugins: "plugin.list",
        enablePlugin: "plugin.enable",
        disablePlugin: "plugin.disable",
        getMessageStats: "stats.messages",
        getSystemInfo: "sys.info",
    };
    const undeclaredApis = calledApis.filter((m) => !declaredApis.includes(METHOD_TO_API[m] ?? m));
    if (undeclaredApis.length > 0) {
        findings.push({
            level: "warn",
            rule: "调用未声明的代理 API",
            line: 0,
            code: undeclaredApis.join(", "),
        });
    }
    const danger = findings.filter((f) => f.level === "danger").length;
    const warn = findings.filter((f) => f.level === "warn").length;
    const risk = danger > 0 ? "高" : warn >= 2 ? "中" : "低";
    const summary = findings.length === 0
        ? "未发现高风险调用"
        : `${risk}风险：${danger} 项危险、${warn} 项警告、${findings.length - danger - warn} 项提示`;
    return { risk, findings, declaredApis, calledApis, undeclaredApis, summary };
}
