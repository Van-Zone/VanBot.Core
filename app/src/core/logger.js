// 结构化日志工具：插件/自定义模块可用它输出带机器人标识的一行日志。
// 注意：内核的「机器人收发」已不再走这里（消息可见性由实时事件流统一提供），
// 这里的 botLog 现在只服务于插件自身的事件/通知/调试打印，保持向后兼容。
const GREEN = process.stdout && process.stdout.isTTY ? "\x1b[32m" : "";
const RESET = process.stdout && process.stdout.isTTY ? "\x1b[0m" : "";
function getTime() {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    const h = String(d.getHours()).padStart(2, "0");
    const mi = String(d.getMinutes()).padStart(2, "0");
    const s = String(d.getSeconds()).padStart(2, "0");
    return `${m}-${day} ${h}:${mi}`;
}
// 输出一条带机器人标识的日志
// @param selfId 机器人 ID（绿色）
// @param dir 方向，<- 收到 / -> 发出
// @param type 私聊/群聊/通知/事件/插件
// @param targetId 群号/对方 ID/触发者 ID
// @param content 事件/消息/调试文本
export function botLog(selfId, dir, type, targetId, content) {
    const time = getTime();
    const botStr = `${GREEN}${selfId}${RESET}`;
    console.log(`${time} | ${botStr} ${dir} ${type} (${targetId}) ${content}`);
}
