// 路径 / 名称安全工具
// 所有来自「远端清单 / HTTP 请求 / 用户输入」的名称与文件名都必须先经这里校验，
// 防止路径穿越（../../）、绝对路径、盘符路径与 shell 元字符注入。
import { resolve, sep } from "path";
// 插件 / 适配器名称：字母数字开头，只允许 . _ -，最长 64，且不能包含 ..
export function isSafeName(name) {
    if (typeof name !== "string")
        return false;
    if (name.length === 0 || name.length > 64)
        return false;
    if (name.includes(".."))
        return false;
    return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name);
}
// 把相对路径拼到 base 目录下，并保证结果仍位于 base 内。
// 允许子目录（如 lib/transEvent.ts），拒绝绝对路径、盘符、空段、. 与 ..
// @returns 绝对路径；非法输入返回 null
export function safeJoin(baseDir, relative) {
    if (typeof relative !== "string" || relative.length === 0)
        return null;
    if (relative.includes("\0"))
        return null;
    const normalized = relative.replace(/\\/g, "/");
    if (normalized.startsWith("/"))
        return null;
    if (/^[A-Za-z]:/.test(normalized))
        return null;
    const parts = normalized.split("/");
    if (parts.some((p) => p === "" || p === "." || p === ".."))
        return null;
    const base = resolve(baseDir);
    const full = resolve(base, ...parts);
    if (full !== base && !full.startsWith(base + sep))
        return null;
    return full;
}
// 校验 npm 依赖声明（来自远端清单或适配器 package.json）。
// 只允许「包名 / @scope/包名 + 可选版本」，拒绝空白、分号、管道、& 等 shell 元字符，
// 避免 execSync("npm install " + deps.join(" ")) 被注入任意命令。
export function isValidDependency(spec) {
    if (typeof spec !== "string")
        return false;
    if (spec.length === 0 || spec.length > 214)
        return false;
    if (/\s/.test(spec))
        return false;
    // 不允许 file: / git+ / http: 等协议依赖
    if (spec.includes(":"))
        return false;
    return /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(\/[A-Za-z0-9._-]+)?(@[A-Za-z0-9.^~<>=|*+-]+)?$/i.test(spec);
}
// 过滤依赖列表：非法项直接丢弃并告警（不阻断安装流程）
export function filterSafeDependencies(list) {
    if (!Array.isArray(list))
        return [];
    const out = [];
    for (const item of list) {
        if (isValidDependency(item))
            out.push(item);
        else
            console.warn(`[安全] 忽略非法依赖声明: ${String(item).slice(0, 80)}`);
    }
    return out;
}
