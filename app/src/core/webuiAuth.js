// WebUI 密码凭据（scrypt 哈希存储，不保存明文密码）
// - 首次访问由用户设置密码，写入 data/.webui-credential.json（0600）
// - 登录成功后由服务端签发内存会话 + HttpOnly Cookie，后续请求不再传输密码
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 256;
// 密码强度校验：只要求长度（允许长密码/口令），返回 null 表示通过
export function validatePassword(password) {
    if (typeof password !== "string")
        return "密码格式无效";
    if (password.length < MIN_PASSWORD_LENGTH)
        return `密码至少 ${MIN_PASSWORD_LENGTH} 位`;
    if (password.length > MAX_PASSWORD_LENGTH)
        return `密码不能超过 ${MAX_PASSWORD_LENGTH} 位`;
    return null;
}
export function hashPassword(password) {
    const salt = randomBytes(16);
    const hash = scryptSync(password, salt, 64);
    return {
        v: 1,
        algo: "scrypt",
        salt: salt.toString("hex"),
        hash: hash.toString("hex"),
        createdAt: new Date().toISOString(),
    };
}
export function verifyPassword(password, record) {
    if (!record || record.algo !== "scrypt" || !record.salt || !record.hash)
        return false;
    try {
        const expected = Buffer.from(record.hash, "hex");
        if (expected.length === 0)
            return false;
        const actual = scryptSync(password, Buffer.from(record.salt, "hex"), expected.length);
        return expected.length === actual.length && timingSafeEqual(expected, actual);
    }
    catch {
        return false;
    }
}
export function loadPasswordRecord(file) {
    try {
        if (!existsSync(file))
            return null;
        const parsed = JSON.parse(readFileSync(file, "utf8"));
        if (parsed?.v === 1 &&
            parsed.algo === "scrypt" &&
            typeof parsed.salt === "string" &&
            typeof parsed.hash === "string") {
            return parsed;
        }
    }
    catch {
        // 损坏/不可读时视为未初始化，由上层引导重新设置
    }
    return null;
}
export function savePasswordRecord(file, password) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(hashPassword(password), null, 2) + "\n", {
        encoding: "utf8",
        mode: 0o600,
    });
}
// 首次初始化仅允许本机回环地址，防止把 WebUI 绑到 0.0.0.0 时被局域网抢先设置密码
export function isLoopbackAddress(address) {
    if (!address)
        return false;
    return (address === "127.0.0.1" ||
        address === "::1" ||
        address === "::ffff:127.0.0.1");
}
// 校验 Host 头是否为回环主机名。
// 作用：即使请求来自 127.0.0.1（例如反向代理/SSH 隧道），只要 Host 是公网域名
// 或 DNS rebinding 域名，也不允许完成首次密码初始化。
export function isLoopbackHost(hostHeader) {
    if (!hostHeader)
        return false;
    try {
        const hostname = new URL(`http://${hostHeader}`).hostname.toLowerCase();
        return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
    }
    catch {
        return false;
    }
}
// 解析 Cookie（只取需要的那一个，避免引入依赖）
export function parseCookie(header, name) {
    if (!header)
        return "";
    for (const part of header.split(";")) {
        const idx = part.indexOf("=");
        if (idx <= 0)
            continue;
        if (part.slice(0, idx).trim() !== name)
            continue;
        try {
            return decodeURIComponent(part.slice(idx + 1).trim());
        }
        catch {
            return part.slice(idx + 1).trim();
        }
    }
    return "";
}
