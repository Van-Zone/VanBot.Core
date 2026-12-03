// ─── 环境变量注入 ────────────────────────────────────────────────
// config.json 里任意字符串值都可以写成 ${ENV_NAME}，加载时替换为环境变量值。
// 这样真实密钥（AppSecret / token / 数据库 key）可以只存在于环境变量或系统密钥库中，
// config.json 本身可以安全备份、入库、分享。
const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
// 深拷贝并展开 ${ENV}；未定义的变量保留原样并告警（避免静默拿到空串）。
export function expandEnvDeep(input) {
    const walk = (value) => {
        if (typeof value === "string") {
            return value.replace(ENV_REF, (raw, name) => {
                const v = process.env[name];
                if (v === undefined) {
                    console.warn(`[配置] 环境变量 ${name} 未设置，保留占位符 ${raw}`);
                    return raw;
                }
                return v;
            });
        }
        if (Array.isArray(value))
            return value.map(walk);
        if (value && typeof value === "object") {
            const out = {};
            for (const [k, v] of Object.entries(value))
                out[k] = walk(v);
            return out;
        }
        return value;
    };
    return walk(input);
}
// 检测仍以明文形式写在配置里的敏感字段（只看字段名，不读取/输出值）。
// 用于启动时提醒用户改用 ${ENV}，并配合 .gitignore 防止误提交。
const SECRET_KEY_RE = /(secret|token|password|passwd|api_?key|private_?key|key)$/i;
export function findPlaintextSecrets(config) {
    const found = [];
    const check = (obj, prefix) => {
        if (!obj || typeof obj !== "object")
            return;
        for (const [k, v] of Object.entries(obj)) {
            if (typeof v === "string" && v.length > 0 && !v.startsWith("${") && SECRET_KEY_RE.test(k)) {
                found.push(`${prefix}${k}`);
            }
        }
    };
    for (const bot of config.bots ?? []) {
        check(bot, `${bot.botId}.`);
    }
    check(config.webui, "webui.");
    check(config.ai, "ai.");
    return found;
}
