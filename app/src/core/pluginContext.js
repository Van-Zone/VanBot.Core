// 插件上下文与 definePlugin（插件体系）
// - ctx 隔离：每个插件获得独立 PluginContext，禁止随意污染全局；
// - 副作用追踪：插件只能用 ctx.setTimeout / ctx.setInterval / ctx.on，
// 内核记录所有定时器与监听句柄，插件卸载/热重载时自动全部清理；
// - 中立 Skill 注册：ctx.registerSkill()，既服务人工命令也服务外部工具。
import { globalBus } from "./eventBus.js";
import { get_bot } from "./botRegistry.js";
import { skillRegistry } from "./skillRegistry.js";
import { hasCapabilities } from "./capabilities.js";
// 插件上下文：隔离 + 副作用追踪 + 回复（自动内核降级）
export class PluginContext {
    name;
    effects = new Set();
    // 本插件注册过的全部技能定义（停用后保留，重新启用时可再次提交）
    skills = new Map();
    // 当前已提交到全局 SkillRegistry 的技能名
    registeredSkills = new Set();
    disposed = false;
    active = false;
    // 受控代理 API（由 PluginManager 启用插件时注入；未授权调用会抛错）
    api;
    constructor(name) {
        this.name = name;
    }
    get skillCount() {
        return this.skills.size;
    }
    // 定时器（框架封装，卸载时自动清理）
    setTimeout(fn, ms, ...args) {
        const id = setTimeout(fn, ms, ...args);
        this.effects.add({ dispose: () => clearTimeout(id) });
        return id;
    }
    setInterval(fn, ms, ...args) {
        const id = setInterval(fn, ms, ...args);
        this.effects.add({ dispose: () => clearInterval(id) });
        return id;
    }
    clearTimeout(id) {
        clearTimeout(id);
    }
    clearInterval(id) {
        clearInterval(id);
    }
    // 限流：同一个 key 在 ms 毫秒内只放行一次，返回 true 表示本次放行。
    // 关键词回复这类插件必须用它做冷却，否则群里有人反复提到关键词就会刷屏。
    // 键建议带上会话维度，例如 `kw:${event.groupId ?? event.userId}`。
    throttleAt = new Map();
    throttle(key, ms) {
        const now = Date.now();
        const last = this.throttleAt.get(key);
        if (last !== undefined && now - last < ms)
            return false;
        this.throttleAt.set(key, now);
        // 长期运行防膨胀：条目过多时清掉已过期的键
        if (this.throttleAt.size > 2000) {
            for (const [k, at] of this.throttleAt) {
                if (now - at > 60_000)
                    this.throttleAt.delete(k);
            }
        }
        return true;
    }
    // 事件监听（追踪，卸载时自动移除）
    on(eventName, cb) {
        globalBus.on(eventName, cb);
        this.effects.add({ dispose: () => globalBus.off(eventName, cb) });
    }
    off(eventName, cb) {
        globalBus.off(eventName, cb);
    }
    // Skill 注册（始终记录定义；启用状态下立即提交）
    registerSkill(skill) {
        if (!skill?.name)
            return;
        this.skills.set(skill.name, skill);
        if (this.active && !this.disposed) {
            skillRegistry.register(skill);
            this.registeredSkills.add(skill.name);
        }
    }
    // 插件启用时提交全部技能
    activate() {
        if (this.disposed || this.active)
            return;
        this.active = true;
        for (const s of this.skills.values()) {
            skillRegistry.register(s);
            this.registeredSkills.add(s.name);
        }
    }
    // 停用：清理副作用并注销技能，但保留技能定义与上下文，允许再次 activate。
    // 与 dispose 的区别：deactivate 可逆（对应插件开关），dispose 不可逆（对应卸载/热重载）。
    deactivate() {
        if (!this.active)
            return;
        this.active = false;
        for (const e of this.effects) {
            try {
                e.dispose();
            }
            catch {
                // ignore
            }
        }
        this.effects.clear();
        for (const n of this.registeredSkills) {
            skillRegistry.unregister(n);
        }
        this.registeredSkills.clear();
        // 限流表属于运行期状态，停用后清空，重新启用不带上旧窗口
        this.throttleAt.clear();
        console.log(`[插件:${this.name}] 已停用并清理副作用（定时器/监听/Skill）`);
    }
    // 回复（自动内核降级 + traceId 日志）
    // 回复当前事件来源会话。
    // 自动带上 event.capabilities 走内核发送降级；
    // 日志携带 traceId，贯穿接收→回复全程。
    reply(event, message) {
        const bot = get_bot(event.botId);
        if (!bot) {
            return Promise.reject(new Error(`[插件:${this.name}] 找不到机器人 ${event.botId}`));
        }
        const target = event.groupId ? { groupId: event.groupId } : { userId: event.userId };
        return bot.sendMsg(target, message, { capabilities: event.capabilities }).then((r) => {
            if (event.traceId) {
                console.log(`[reply:${this.name}] traceId=${event.traceId} → ${event.groupId ? `群${event.groupId}` : `私聊${event.userId}`}`);
            }
            return r;
        });
    }
    // 判断当前会话能力是否满足（业务代码只判断能力标记，不判断平台）
    hasCapabilities(caps, need) {
        return hasCapabilities(caps, need);
    }
    // 调用其他插件注册的 skill（跨插件调用）
    // skill 不存在时抛错，调用方需 try-catch
    async callSkill(name, event, params = {}) {
        const skill = skillRegistry.get(name);
        if (!skill)
            throw new Error(`技能 ${name} 未注册（对应插件可能未安装或未启用）`);
        return skill.invoke(event, params);
    }
    // 列出所有已注册的 skill 名
    listSkills() {
        return skillRegistry.list().map(s => s.name);
    }
    // 销毁：停用并丢弃上下文（热重载 / 卸载时调用，不可再次启用）
    dispose() {
        if (this.disposed)
            return;
        this.deactivate();
        this.disposed = true;
        this.skills.clear();
        this.api = undefined;
        console.log(`[插件:${this.name}] 上下文已销毁`);
    }
}
// 定义插件（新式插件唯一入口：ctx 隔离 + 副作用追踪 + 能力判断）
// @example
// export default definePlugin(
// { name: "greet", description: "示例插件", requiresCapabilities: ["text"] },
// (ctx) => ({
// onEvent: async (event, bot) => {
// if (event.postType === "private_message") {
// await ctx.reply(event, "你好！")
// }
// },
// }),
// )
export function definePlugin(meta, setup) {
    const ctx = new PluginContext(meta.name);
    const handlers = (setup(ctx) ?? {});
    return { kind: "vanbot-plugin", meta, ctx, handlers };
}
