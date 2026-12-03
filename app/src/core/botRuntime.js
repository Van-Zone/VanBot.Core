// 机器人运行时（适配器生命周期 + config.json 写入的唯一入口）
//
// 为什么单独抽这一层：
// 1. 机器人状态实际有三份：config.json（持久化）、内存快照（webui 的 listBots 读它）、
//    运行中的 adapter 实例。三份必须一起更新，否则会出现
//    「webui 里加了机器人但列表不刷新，重启框架才出现」。
//    所以所有配置写入统一走 mutate()：写盘 → 更新快照 → 应用适配器，一条链路做完，
//    新增 webui 操作只要走 mutate 就不会再漏同步。
// 2. bootstrap 会绑端口、扫 adapter 目录、加载插件，不适合直接进单元测试。
//    抽成类之后可以用临时 config.json + 假适配器直接测生命周期。
import { writeFile } from "fs/promises";
import { expandEnvDeep } from "./config.js";
export class BotRuntime {
    opts;
    adapterMap = new Map();
    adapterCfgMap = new Map();
    // 当前配置里的 bots 全量（含 enable:false 的禁用项），webui 的 listBots() 读它
    botsConfig = [];
    // 最近一次已应用的 config.json 原文：外部 watcher 用它跳过自身写回触发的重复应用
    appliedText = "";
    log;
    warn;
    error;
    constructor(opts) {
        this.opts = opts;
        this.log = opts.log ?? ((m) => console.log(m));
        this.warn = opts.warn ?? ((m) => console.warn(m));
        this.error = opts.error ?? ((m, ...a) => console.error(m, ...a));
    }
    // ─── 配置应用 ────────────────────────────────────────────────
    // 标记某份配置原文已应用（启动时记录一次，防止 watcher 首次触发重复应用）
    noteAppliedText(text) {
        this.appliedText = text;
    }
    // 该配置原文是否就是已应用的那份（自身写回 → 跳过热重载）
    isAppliedText(text) {
        return text === this.appliedText;
    }
    // 应用整份配置：刷新内存快照 + 启动/重建/移除适配器。
    // 用于启动（init=true）和外部手改 config.json 的热重载。
    async applyConfig(config, init = false) {
        this.botsConfig = config.bots;
        await this.applyBots(config, init);
    }
    // 【唯一写配置入口】
    // 读原始配置 → mutator 修改 → 写回（保留 ${ENV} 占位符）→ 刷新快照 → 应用适配器。
    // 任何要改 config.json 的操作都必须走这里，否则内存快照会落后于磁盘。
    async mutate(mutator) {
        const cfg = await this.opts.readConfig();
        mutator(cfg);
        const text = JSON.stringify(cfg, null, 2) + "\n";
        await writeFile(this.opts.configPath, text, "utf8");
        // 先记原文：watcher 随后触发的同一份内容会被 isAppliedText 拦住
        this.appliedText = text;
        // 运行时配置要展开 ${ENV}；expandEnvDeep 返回深拷贝，不会改到上面写盘的原始配置
        await this.applyConfig(expandEnvDeep(cfg));
    }
    // ─── 机器人操作 ──────────────────────────────────────────────
    async setBotEnable(botId, enable) {
        await this.mutate((c) => {
            const b = c.bots.find((x) => x.botId === botId);
            if (b)
                b.enable = enable;
        });
    }
    async addBot(cfg) {
        await this.mutate((c) => {
            // 已存在同 botId 时不重复添加（保持原有语义：不覆盖已有配置）
            if (!c.bots.some((b) => b.botId === cfg.botId)) {
                c.bots.push({ ...cfg, enable: cfg.enable ?? true });
            }
        });
    }
    // 读取单个机器人的原始配置（保留 config.json 里的 ${ENV} 占位符）
    // 编辑表单必须用它填充，否则会把展开后的密钥写回磁盘，破坏环境变量占位。
    async getBotConfig(botId) {
        const cfg = await this.opts.readConfig();
        const bot = (cfg.bots ?? []).find((b) => b.botId === botId);
        return bot ? { ...bot } : undefined;
    }
    // 覆盖已有机器人配置：botId / 适配器类型是身份，不允许在编辑里改。
    async updateBot(botId, cfg) {
        await this.mutate((c) => {
            const idx = c.bots.findIndex((b) => b.botId === botId);
            if (idx < 0)
                throw new Error("机器人不存在: " + botId);
            const current = c.bots[idx];
            if (cfg.botId && cfg.botId !== botId)
                throw new Error("编辑不能修改 botId");
            if (cfg.type && current.type && cfg.type !== current.type)
                throw new Error("编辑不能修改适配器类型，请删除后重新添加");
            c.bots[idx] = { ...cfg, botId, enable: cfg.enable ?? current.enable ?? true };
        });
    }
    async removeBot(botId) {
        await this.mutate((c) => {
            c.bots = c.bots.filter((b) => b.botId !== botId);
        });
    }
    // ─── 只读查询（不暴露原始 adapter）────────────────────────────
    listBots() {
        return this.botsConfig.map((cfg) => this.snapshot(this.adapterMap.get(cfg.botId), cfg, cfg.enable !== false));
    }
    getBotStatus(botId) {
        if (botId) {
            const a = this.adapterMap.get(botId);
            const cfg = this.botsConfig.find((c) => c.botId === botId);
            return a ? this.snapshot(a, cfg, cfg?.enable !== false) : undefined;
        }
        return this.listBots();
    }
    getMessageStats() {
        const o = {};
        for (const [botId, a] of this.adapterMap)
            o[botId] = { ...a.stats };
        return o;
    }
    // 运行中的适配器（关闭时逐个 destroy 并打日志）
    getRunningAdapters() {
        return [...this.adapterMap.values()];
    }
    get runningCount() {
        return this.adapterMap.size;
    }
    // ─── 内部实现 ────────────────────────────────────────────────
    // 机器人只读快照（adapter 可为 undefined，表示未运行/禁用）
    snapshot(adapter, cfg, enabled = true) {
        return {
            botId: cfg?.botId ?? adapter?.botId ?? "",
            type: cfg?.type ?? "",
            connected: !!adapter?.connected,
            enabled,
            selfId: adapter ? (adapter.selfId ?? "") : "",
            stats: adapter ? { ...adapter.stats } : { received: 0, sent: 0 },
        };
    }
    async createAdapter(cfg) {
        const Ctor = this.opts.adapterCtors.get(cfg.type);
        if (!Ctor) {
            this.error("[配置] 未安装适配器类型 " + cfg.type + " (botId: " + cfg.botId + ")，请运行: van adapter install " + cfg.type);
            return null;
        }
        try {
            const adapter = new Ctor(cfg);
            // ignoreSelf 由内核显式注入，避免依赖适配器内部私有字段
            adapter.ignoreSelf = cfg.ignoreSelf !== false;
            return adapter;
        }
        catch (e) {
            this.error("[配置] 适配器 " + cfg.type + " 实例化失败（可能缺少依赖）: " + e.message);
            return null;
        }
    }
    // 按配置启动/重建/移除适配器。
    // - enable === false → 若在运行则断开（不启动）
    // - 新增 botId → 启动新适配器
    // - 已有 botId 配置变更 → 销毁旧实例并重建重连
    // - 配置中已删除的 botId → 销毁移除
    async applyBots(config, init = false) {
        const tag = init ? "[启动]" : "[热重载]";
        const seen = new Set();
        for (const cfg of config.bots) {
            // bot 级开关：enable === false 时不启动，运行中的断开
            if (cfg.enable === false) {
                const disabled = this.adapterMap.get(cfg.botId);
                if (disabled) {
                    this.log(`${tag} ${cfg.botId} 已禁用（enable=false），断开...`);
                    try {
                        await disabled.destroy();
                    }
                    catch (err) {
                        this.error(`${tag} ${cfg.botId} 断开异常:`, err);
                    }
                    this.adapterMap.delete(cfg.botId);
                    this.adapterCfgMap.delete(cfg.botId);
                }
                continue;
            }
            seen.add(cfg.botId);
            const existing = this.adapterMap.get(cfg.botId);
            const oldCfg = this.adapterCfgMap.get(cfg.botId);
            const cfgChanged = !!oldCfg && JSON.stringify(oldCfg) !== JSON.stringify(cfg);
            if (existing && !cfgChanged)
                continue; // 无变化，保持连接
            if (existing) {
                // 配置变更 → 重建
                this.log(`${tag} ${cfg.botId} 配置变更，重建适配器...`);
                try {
                    await existing.destroy();
                }
                catch (err) {
                    this.error(`${tag} ${cfg.botId} 销毁异常:`, err);
                }
                this.adapterMap.delete(cfg.botId);
                this.adapterCfgMap.delete(cfg.botId);
            }
            const adapter = await this.createAdapter(cfg);
            if (!adapter)
                continue;
            try {
                await adapter.connect();
                this.adapterMap.set(cfg.botId, adapter);
                this.adapterCfgMap.set(cfg.botId, cfg);
                this.log(`${tag} ${cfg.type} 适配器已启动: ${cfg.botId}`);
            }
            catch (err) {
                this.error(`${tag} ${cfg.botId} 连接失败:`, err);
            }
        }
        // 移除配置中已删除的机器人
        for (const [botId, adapter] of this.adapterMap) {
            if (!seen.has(botId)) {
                this.log(`${tag} 配置中已移除机器人，断开: ${botId}`);
                try {
                    await adapter.destroy();
                }
                catch (err) {
                    this.error(`${tag} ${botId} 断开异常:`, err);
                }
                this.adapterMap.delete(botId);
                this.adapterCfgMap.delete(botId);
            }
        }
    }
}
