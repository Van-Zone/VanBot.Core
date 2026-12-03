// 已发送消息去重表
// 同一个平台消息可能被记两次：本地发送成功后内核记一次，平台回显（如 OneBot 的
// post_type=message_sent）又上报一次。这里按 platform:messageId 做短期去重，
// 保证「一条平台消息 = 一个 message_sent 事件」。
const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 5000;
const seen = new Map();
function sweep(now) {
    if (seen.size <= MAX_ENTRIES)
        return;
    for (const [key, at] of seen) {
        if (now - at > TTL_MS)
            seen.delete(key);
    }
    // 极端情况下仍超限：按插入顺序淘汰最旧的
    while (seen.size > MAX_ENTRIES) {
        const first = seen.keys().next();
        if (first.done)
            break;
        seen.delete(first.value);
    }
}
// 返回 true 表示这是第一次见到该消息（应当记账）；
// 返回 false 表示重复上报，应丢弃。messageId 为空时无法去重，一律放行。
export function claimSent(key, now = Date.now()) {
    if (!key)
        return true;
    const prev = seen.get(key);
    if (prev !== undefined && now - prev < TTL_MS)
        return false;
    seen.set(key, now);
    sweep(now);
    return true;
}
// 仅供测试：清空去重状态
export function resetSentRegistry() {
    seen.clear();
}
