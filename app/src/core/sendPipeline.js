import { hasCapabilities } from "./capabilities.js";
const MAX_DEPTH = 5;
// 递归降级一段消息。
// @param seg     消息段
// @param caps    会话能力集
// @param depth   递归深度（防 fallback 自引用死循环）
function downgradeSeg(seg, caps, depth) {
    if (hasCapabilities(caps, seg.capabilities)) {
        return [seg];
    }
    // 能力不足 → 使用 fallback（若 fallback 内部也有能力声明，继续降级）
    if (seg.fallback && seg.fallback.length > 0 && depth < MAX_DEPTH) {
        const out = [];
        for (const f of seg.fallback) {
            out.push(...downgradeSeg(f, caps, depth + 1));
        }
        return out;
    }
    // 无 fallback → 丢弃
    return [];
}
// 对整条消息链执行能力降级，返回全新数组。
// @param chain  原始消息链（不修改入参）
// @param caps   当前会话能力集
export function applySendFallback(chain, caps) {
    const out = [];
    for (const seg of chain) {
        if (!seg)
            continue;
        out.push(...downgradeSeg(seg, caps, 0));
    }
    return out;
}
// 判断一段消息是否需要降级（供调试/日志输出，不改动）。
export function needsDowngrade(seg, caps) {
    return !hasCapabilities(caps, seg.capabilities);
}
