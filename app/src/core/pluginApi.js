// 插件代理 API（受控能力层）
// 设计目标：插件不能直接触碰内核原始对象（adapter / pluginManager / botRegistry），
// 只能通过本层暴露的【只读快照 + 受控操作】与框架交互。
// 权限模型（两道闸门，缺一不可）：
// 1. 插件声明：definePlugin 元数据里声明 `apis: PluginApiName[]`（未声明则全部禁用）；
// 2. 配置白名单：config.json 的 plugins 字段可对该插件再收窄
// （`"example": { "enable": true, "apis": ["bot.status"] }`）。
// 实际可用 = 插件声明 ∩ 配置白名单；配置未写 apis 时视为不额外限制（跟随插件声明）。
// 每个插件获得一个独立受限代理。
// 未授权的调用直接抛错（明确提示缺声明还是缺白名单）。
export class PluginApiProxy {
    pluginName;
    bridge;
    allowed;
    constructor(pluginName, declared, bridge, cfgAllowed) {
        this.pluginName = pluginName;
        this.bridge = bridge;
        // 可用 = 插件声明 ∩ 配置白名单（config 未写 apis 则跟随声明）
        const list = cfgAllowed
            ? declared.filter((a) => cfgAllowed.includes(a))
            : [...declared];
        this.allowed = new Set(list);
    }
    // 该插件实际被授权的 API 列表（供调试/日志）
    get granted() {
        return [...this.allowed];
    }
    check(name) {
        if (!this.allowed.has(name)) {
            throw new Error(`[API] 插件 ${this.pluginName} 无权调用 ${name}（需在 definePlugin 声明 apis，且 config.json plugins 白名单允许）`);
        }
    }
    // 机器人
    listBots() {
        this.check("bot.list");
        return this.bridge.listBots();
    }
    getBotStatus(botId) {
        this.check("bot.status");
        return this.bridge.getBotStatus(botId);
    }
    async enableBot(botId) {
        this.check("bot.enable");
        return this.bridge.enableBot(botId);
    }
    async disableBot(botId) {
        this.check("bot.disable");
        return this.bridge.disableBot(botId);
    }
    async addBot(cfg) {
        this.check("bot.add");
        return this.bridge.addBot(cfg);
    }
    async removeBot(botId) {
        this.check("bot.remove");
        return this.bridge.removeBot(botId);
    }
    // 插件
    listPlugins() {
        this.check("plugin.list");
        return this.bridge.listPlugins();
    }
    async enablePlugin(name) {
        this.check("plugin.enable");
        return this.bridge.enablePlugin(name);
    }
    async disablePlugin(name) {
        this.check("plugin.disable");
        return this.bridge.disablePlugin(name);
    }
    // 收发统计
    getMessageStats() {
        this.check("stats.messages");
        return this.bridge.getMessageStats();
    }
    // 系统信息
    async getSystemInfo() {
        this.check("sys.info");
        return this.bridge.getSystemInfo();
    }
}
// 代理 API 管理器：为每个启用插件创建受限代理。
export class PluginApiManager {
    bridge;
    constructor(bridge) {
        this.bridge = bridge;
    }
    createApi(pluginName, declared, cfgAllowed) {
        return new PluginApiProxy(pluginName, declared, this.bridge, cfgAllowed);
    }
}
