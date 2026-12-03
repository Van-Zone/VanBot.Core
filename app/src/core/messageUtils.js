// 跨平台统一消息工具
// 让「一份插件用全部平台」成为可能：
// 插件发给适配器的 message 可以是 ——
// 1. 纯字符串："你好"
// 2. 单段对象：{ type: "text", data: { text: "你好" } }
// 3. 段数组：  [{ type: "text", data: { text: "你好" } }, { type: "image", data: { url: "..." } }]
// 所有适配器在发送入口统一调用 normalizeSegments() 归一化成段数组，
// 再各自转换成平台格式；未知/不支持的消息段用 segmentsToText() 兜底渲染为文本，绝不崩溃。
// 任意 message 输入 → 标准段数组 [{type, data, capabilities?, fallback?}]
export function normalizeSegments(message) {
    if (message === null || message === undefined)
        return [];
    if (typeof message === "string") {
        return [{ type: "text", data: { text: message } }];
    }
    const toSeg = (s) => {
        const out = { type: String(s?.type ?? "text"), data: (s?.data ?? {}) };
        if (Array.isArray(s?.capabilities) && s.capabilities.length)
            out.capabilities = [...s.capabilities];
        if (Array.isArray(s?.fallback) && s.fallback.length)
            out.fallback = s.fallback.map(toSeg);
        return out;
    };
    if (Array.isArray(message)) {
        return message.map(toSeg);
    }
    if (typeof message === "object") {
        const m = message;
        if (typeof m.type === "string" || "type" in message) {
            return [toSeg(m)];
        }
    }
    return [{ type: "text", data: { text: String(message ?? "") } }];
}
// 段数组 → 纯文本（全类型兜底渲染，未知类型也不崩溃）
export function segmentsToText(segments) {
    let text = "";
    for (const seg of segments) {
        const t = String(seg.type ?? "");
        const d = (seg.data ?? {});
        switch (t) {
            case "text":
                text += String(d.text ?? "");
                break;
            case "at":
                text += `@${d.name ?? d.qq ?? d.id ?? ""} `;
                break;
            case "face":
                text += `[face:${d.id ?? d.name ?? ""}]`;
                break;
            case "markdown":
                text += String(d.content ?? d.text ?? "");
                break;
            case "button":
                text += `[button:${d.text ?? d.label ?? ""}]`;
                break;
            case "image":
                text += "[image]";
                break;
            case "record":
                text += "[voice]";
                break;
            case "video":
                text += "[video]";
                break;
            case "file":
                text += `[file:${d.name ?? ""}]`;
                break;
            case "reply":
                text += "[reply]";
                break;
            case "forward":
                text += "[forward]";
                break;
            case "json":
                text += "[json]";
                break;
            case "dice":
                text += "[dice]";
                break;
            case "rps":
                text += "[rps]";
                break;
            case "poke":
                text += "[poke]";
                break;
            case "music":
                text += "[music]";
                break;
            default:
                text += d.text ? String(d.text) : `[${t}]`;
        }
    }
    return text;
}
