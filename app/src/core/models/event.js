// 获取事件能力集（等价于 event.getCapabilities()）。
// 事件经过管道后 capabilities 已填充；未经过管道的兜底空集。
export function getEventCapabilities(event) {
    return event.capabilities ?? {};
}
