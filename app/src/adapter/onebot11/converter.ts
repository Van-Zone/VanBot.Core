import type { BotEvent } from "../../core/models/event.js"
import { normalizeSegments } from "../../core/messageUtils.js"
import type { OneBot11Adapter } from "./client.js"

// 将 OneBot V11 原始事件转换为框架统一事件并派发
export function convertOb11Event(raw: any, botId: string, bot: OneBot11Adapter): void {
    const event: BotEvent = {
        botId,
        selfId: raw.self_id ?? 0,
        userId: raw.sender?.user_id ?? raw.user_id ?? 0,
        groupId: raw.group_id ?? undefined,
        // OneBot 的 message 可能是数组、单段对象或 CQ 字符串；
        // 统一归一化为段数组，避免下游插件/日志按数组处理时崩溃。
        message: normalizeSegments(raw.message ?? raw.message_chain ?? []),
        postType: "group_message",
        raw,
    }

    let eventName = ""
    if (raw.post_type === "message") {
        eventName = raw.message_type === "group" ? "group_message" : "private_message"
    } else if (raw.post_type === "notice") {
        eventName = "notice"
    } else if (raw.post_type === "meta_event") {
        eventName = "meta_event"
    } else if (raw.post_type === "request") {
        eventName = "request"
    } else if (raw.post_type === "message_sent") {
        eventName = "message_sent"
    }

    event.postType = eventName as BotEvent["postType"]

    if (eventName) {
        bot.emitEvent(eventName, event)
    }
}
