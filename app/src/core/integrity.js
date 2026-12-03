// 源码完整性校验（市场清单里的 sha256）
import { createHash } from "node:crypto";
export function sha256Hex(input) {
    return createHash("sha256").update(input).digest("hex");
}
export function verifySha256(input, expected) {
    if (typeof expected !== "string" || !/^[a-f0-9]{64}$/i.test(expected))
        return false;
    return sha256Hex(input) === expected.toLowerCase();
}
