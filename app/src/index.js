// 必须第一个 import：在 webui 劫持 console 之前装好写盘 tee，
// 否则 webui 绑定到的 original 是原生 console，内核日志不会落盘
import "./core/fileLog.js";
import { readFile, writeFile } from "fs/promises";
import { watch, existsSync, readFileSync, unlinkSync, writeFileSync, mkdirSync, readdirSync, chmodSync, statSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "node:url";
import os from "os";
import { PluginManager } from "./core/pluginManager.js";
import { expandEnvDeep, findPlaintextSecrets } from "./core/config.js";
import { BotRuntime } from "./core/botRuntime.js";
import { PluginApiManager } from "./core/pluginApi.js";
import { startWebUI } from "./core/webui.js";
import { startDesktopStatusPublisher } from "./core/desktopStatus.js";
import { APP_ROOT, DEV_DIR, LEGACY_PLUGIN_DIR, PLUGIN_DIR } from "./core/paths.js";
// 框架本体以 app/ 为工作目录：从桌面端、命令行、计划任务启动都落到同一套 config/data/logs，
// 不依赖启动器传进来的 cwd。
process.chdir(APP_ROOT);
const CONFIG_PATH = join(APP_ROOT, "config.json");
// 当前生效的配置：开发页 AI 写代码要在每次请求时拿到最新的 ai 段（改 config.json 即生效）
let liveConfig;
// 单实例锁文件
const LOCK_FILE = join(APP_ROOT, "data", ".vanbot.lock");
// 当前进程是否持有单实例锁（重复实例退出时不删除锁，避免误删首个实例的锁）
let lockOwner = false;
// 锁心跳定时器：持锁期间定期刷新 mtime，用来区分"真的在跑"和"PID 被别的进程复用"
let lockBeat = null;
// 检查 PID 对应的进程是否存活（Windows/Linux 通用）
function isPidAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        return err?.code === "EPERM"; // 存在但无权访问
    }
}
// 获取单实例锁：已有存活实例则退出。
// 只存 PID 会被 PID 复用骗到（旧 PID 恰好被别的进程占用 → 误判"已在运行"）。
// 所以锁里带启动时间，并且持锁期间每 30 秒刷新一次文件时间当心跳：
// PID 活着但心跳停了 90 秒以上，说明是残留文件，直接接管。
function acquireSingleInstance() {
    try {
        if (existsSync(LOCK_FILE)) {
            let oldPid = 0;
            let beatAge = Infinity;
            try {
                const raw = readFileSync(LOCK_FILE, "utf8").trim();
                oldPid = raw.startsWith("{") ? Number(JSON.parse(raw).pid) || 0 : parseInt(raw, 10) || 0;
                beatAge = Date.now() - statSync(LOCK_FILE).mtimeMs;
            }
            catch { /* 锁文件损坏就按残留处理 */ }
            if (oldPid && oldPid !== process.pid && isPidAlive(oldPid) && beatAge < 90000) {
                console.error(`[启动] 检测到已有 VanBot.Core 实例在运行 (PID ${oldPid})，禁止重复启动，程序退出。`);
                console.error(`[启动] 如需重启请先关闭旧实例。`);
                process.exit(1);
            }
            if (oldPid)
                console.log(`[启动] 接管残留锁（PID ${oldPid}，上次心跳 ${Math.round(beatAge / 1000)} 秒前）`);
        }
        mkdirSync(join(APP_ROOT, "data"), { recursive: true });
        const payload = JSON.stringify({ pid: process.pid, start: Date.now(), exe: process.execPath });
        writeFileSync(LOCK_FILE, payload, "utf8");
        lockOwner = true;
        lockBeat = setInterval(() => {
            try { writeFileSync(LOCK_FILE, payload, "utf8"); }
            catch { /* 写不进去下次再试，不影响运行 */ }
        }, 30000);
        if (typeof lockBeat.unref === "function") lockBeat.unref();
    }
    catch (err) {
        console.error("[启动] 写入单实例锁失败（不影响启动）:", err);
    }
}
// 释放单实例锁（仅持锁进程）
function releaseSingleInstance() {
    if (!lockOwner)
        return;
    try {
        if (lockBeat)
            clearInterval(lockBeat);
        unlinkSync(LOCK_FILE);
    }
    catch {
        // 忽略
    }
}
// 采集系统信息：CPU 占用（两次采样）+ 内存 + 运行时间
async function collectSystemInfo() {
    const cpu1 = os.cpus();
    await new Promise((r) => setTimeout(r, 200)); // 采样间隔，取 CPU 变化量
    const cpu2 = os.cpus();
    const sum = (cs) => cs.reduce((acc, c) => {
        const t = c.times;
        const total = t.user + t.nice + t.sys + t.idle + t.irq;
        return { idle: acc.idle + t.idle, total: acc.total + total };
    }, { idle: 0, total: 0 });
    const a = sum(cpu1);
    const b = sum(cpu2);
    const idleDelta = b.idle - a.idle;
    const totalDelta = b.total - a.total;
    const cpuUsage = totalDelta > 0 ? Math.min(100, Math.max(0, Math.round((1 - idleDelta / totalDelta) * 100))) : 0;
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    return {
        cpuUsage,
        totalMem,
        freeMem,
        memUsage: Math.round(((totalMem - freeMem) / totalMem) * 100),
        systemUptime: os.uptime(),
        processUptime: process.uptime(),
        platform: os.platform(),
        arch: os.arch(),
    };
}
// Larry 3D
const LOGO = `
 __  __                   ____            __        _____  ____       
/\\ \\/\\ \\                 /\\  _\`\\         /\\ \\__    /\\___ \\/\\  _\`\\     
\\ \\ \\ \\ \\     __      ___\\ \\ \\L\\ \\    ___\\ \\ ,_\\   \\/__/\\ \\ \\,\\L\\_\\   
 \\ \\ \\ \\ \\  /'__\`\\  /' _ \`\\ \\  _ <'  / __\`\\ \\ \\/      _\\ \\ \\/_\\__ \\   
  \\ \\ \\_/ \\/\\ \\L\\.\\_/\\ \\/\\ \\ \\ \\L\\ \\/\\ \\L\\ \\ \\ \\_  __/\\ \\_\\ \\/\\ \\L\\ \\ 
   \\ \`\\___/\\ \\__/.\\_\\ \\_\\ \\_\\ \\____/\\ \\____/\\ \\__\\/\\_\\ \\____/\\ \`\\____\\
    \`\\/__/  \\/__/\\/_/\\/_/\\/_/\\/___/  \\/___/  \\/__/\\/_/\\/___/  \\/_____/   
`;
async function readConfigFile() {
    // 初次启动无 config.json 时自动创建默认配置
    if (!existsSync(CONFIG_PATH)) {
        const defaultConfig = {
            adapterApi: "",
            pluginApi: "",
            webui: { enable: true, host: "127.0.0.1", port: 8888 },
            hotReload: true,
            bots: [],
            plugins: {},
        };
        await writeFile(CONFIG_PATH, JSON.stringify(defaultConfig, null, 2) + "\n", "utf8");
        console.log("[配置] 未找到 config.json，已自动创建默认配置文件");
        return defaultConfig;
    }
    const raw = JSON.parse(await readFile(CONFIG_PATH, "utf8"));
    // config.json 只接受对象格式：{ bots, plugins, ... }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error('config.json 必须是对象格式：{ "bots": [...], "plugins": {...} }');
    }
    // plugins 的值统一为对象（旧的 true/false 简写已移除，直接报错而不是静默当成启用）
    const plugins = raw.plugins;
    if (plugins && typeof plugins === "object") {
        for (const [name, value] of Object.entries(plugins)) {
            if (!value || typeof value !== "object" || Array.isArray(value)) {
                throw new Error(`config.json 的 plugins.${name} 必须是对象：{ "enable": true, "apis": [] }`);
            }
        }
    }
    return raw;
}
// 运行时配置：展开 ${ENV_NAME}（密钥可只存在于环境变量中）
async function loadConfig() {
    return expandEnvDeep(await readConfigFile());
}
// POSIX 下收紧配置文件权限（Windows 由用户目录 ACL 隔离）
function hardenConfigPermissions() {
    if (process.platform === "win32")
        return;
    try {
        chmodSync(CONFIG_PATH, 0o600);
    }
    catch {
        // 忽略
    }
}
// 适配器运行时注册表：扫描代码同目录下的 adapter/ 里已安装的适配器，动态加载。
// 框架核心不内置任何适配器 —— 未安装的类型会提示 van adapter install。
// 目录基准取代码位置而不是 cwd：这样源码运行（src/）与发布产物（dist/）都能找到
// 与 index 同级的 adapter 目录，用户装适配器不受启动目录影响。
const adapterCtors = new Map();
// 扫描 adapter/<name>/client.{ts,js}，探测导出的 Adapter 类并注册（目录名 = type）。
// 同时接受 .ts（源码/市场直发）与 .js（发布产物）：入口 import 固定写 .js，
// tsx 会把 .js 映射到 .ts，纯 node 直接命中 .js。
// 加载失败（缺依赖 / 平台不支持等）跳过该适配器，不影响其它平台启动。
async function loadAdapters() {
    const dir = fileURLToPath(new URL("./adapter/", import.meta.url));
    if (!existsSync(dir))
        return;
    const names = readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() &&
        (existsSync(join(dir, d.name, "client.ts")) || existsSync(join(dir, d.name, "client.js"))))
        .map((d) => d.name);
    const loaded = [];
    for (const name of names) {
        try {
            const mod = await import(`./adapter/${name}/client.js`);
            const ctorKey = Object.keys(mod).find((k) => k.endsWith("Adapter") && typeof mod[k] === "function");
            if (!ctorKey) {
                console.warn("[配置] 适配器 " + name + " 未导出 Adapter 类，跳过");
                continue;
            }
            adapterCtors.set(name, mod[ctorKey]);
            loaded.push(name);
        }
        catch (e) {
            console.warn("[配置] 适配器 " + name + " 加载失败，已跳过: " + e.message);
        }
    }
    console.log("[启动] 已加载适配器: " + (loaded.length ? loaded.join(", ") : "无"));
}
async function bootstrap() {
    // 单实例锁：禁止重复启动
    acquireSingleInstance();
    console.log(LOGO);
    console.log("VanBot.Core 启动中...\n");
    // 加载配置
    const config = await loadConfig();
    hardenConfigPermissions();
    console.log(`[配置] 已加载 ${config.bots.length} 个机器人实例`);
    console.log(`[配置] 插件热加载: ${config.hotReload !== false ? "开启" : "关闭"}`);
    // 明文密钥提醒：只打印字段名，不打印值；必须检查原始配置，避免把环境变量注入误判为明文
    const plaintextSecrets = findPlaintextSecrets(await readConfigFile());
    if (plaintextSecrets.length > 0) {
        console.warn(`[安全] config.json 中存在明文敏感字段: ${plaintextSecrets.join(", ")}`);
        console.warn("[安全] 建议改为 \"${环境变量名}\" 形式，通过环境变量注入；并确认 config.json 已被 .gitignore 忽略");
    }
    // 机器人运行时：适配器生命周期 + config.json 写入的唯一入口（见 core/botRuntime.ts）
    const runtime = new BotRuntime({
        configPath: CONFIG_PATH,
        readConfig: readConfigFile,
        adapterCtors,
    });
    // 记录启动时读到的配置原文，避免 watcher 首次触发时重复应用
    runtime.noteAppliedText(existsSync(CONFIG_PATH) ? await readFile(CONFIG_PATH, "utf8") : "");
    // 插件启停：写回 config.json（保留 apis 白名单），再同步运行时状态
    async function setPluginEnabled(name, enable) {
        await runtime.mutate((c) => {
            if (!c.plugins)
                c.plugins = {};
            const cur = c.plugins[name] ?? {};
            c.plugins[name] = { ...cur, enable };
        });
        await pluginManager.syncEnabled((await loadConfig()).plugins ?? {});
    }
    // 加载插件（市场目录 plugin/ts/）
    // 代理 API 桥（受限能力，不暴露内核原始对象）
    let pluginApiManager;
    let pluginManager;
    const pluginApiBridge = {
        listBots: () => runtime.listBots(),
        getBotStatus: (botId) => runtime.getBotStatus(botId),
        enableBot: (botId) => runtime.setBotEnable(botId, true),
        disableBot: (botId) => runtime.setBotEnable(botId, false),
        // webui 侧已校验 botId/type 为非空字符串，这里按 BotConfig 收口
        addBot: (cfg) => runtime.addBot(cfg),
        getBotConfig: (botId) => runtime.getBotConfig(botId),
        updateBot: (botId, cfg) => runtime.updateBot(botId, cfg),
        removeBot: (botId) => runtime.removeBot(botId),
        listPlugins: () => pluginManager.listAllPlugins(),
        enablePlugin: (n) => setPluginEnabled(n, true),
        disablePlugin: (n) => setPluginEnabled(n, false),
        getMessageStats: () => runtime.getMessageStats(),
        getSystemInfo: () => collectSystemInfo(),
        // 需要在 WebUI 上提示用户的运行时状态（如插件热重载次数用尽）
        getWarnings: () => {
            const warnings = [];
            if (pluginManager.restartRequired) {
                warnings.push("插件热重载次数已达上限，文件监听已停止；建议重启进程释放旧模块内存");
            }
            return warnings;
        },
    };
    pluginApiManager = new PluginApiManager(pluginApiBridge);
    // 控制台里改「AI 写代码」配置：走运行时唯一写入口，再刷新内存快照，改完立刻生效
    async function saveAiConfig(patch) {
        await runtime.mutate((c) => {
            const cur = { ...(c.ai ?? {}) };
            if (patch.enable !== undefined)
                cur.enable = patch.enable;
            if (patch.baseUrl !== undefined)
                cur.baseUrl = patch.baseUrl;
            if (patch.model !== undefined)
                cur.model = patch.model;
            if (patch.maxAttempts !== undefined)
                cur.maxAttempts = patch.maxAttempts;
            if (patch.timeoutMs !== undefined)
                cur.timeoutMs = patch.timeoutMs;
            if (patch.apiKey !== undefined) {
                // 空串表示清除已保存的 Key；未提交该字段表示保持原 Key
                if (patch.apiKey === "")
                    delete cur.apiKey;
                else
                    cur.apiKey = patch.apiKey;
            }
            c.ai = cur;
        });
        // mutate 只同步适配器侧，控制台读的是 liveConfig，这里补一次
        liveConfig = await loadConfig();
        console.log("[配置] AI 配置已从控制台更新（Key 不打印）");
    }
    // WebUI 控制台（config.webui 可开关/改端口/改监听地址/改令牌；热重载同步）
    let webuiServer;
    let webuiHost = "";
    let webuiPort = 0;
    let webuiToken = "";
    async function closeWebUI() {
        if (!webuiServer)
            return;
        const server = webuiServer;
        webuiServer = undefined;
        try {
            await server.close();
        }
        catch {
            // 忽略关闭异常
        }
        console.log("[WebUI] 控制台已关闭");
    }
    async function syncWebUI(cfg) {
        liveConfig = cfg;
        const w = cfg.webui ?? { enable: true, port: 8080 };
        if (w.enable === false) {
            await closeWebUI();
            return;
        }
        const host = w.host ?? "127.0.0.1";
        const port = w.port ?? 8080;
        const tokenCfg = w.token ?? "";
        if (webuiServer) {
            // 无变化直接返回；监听地址/端口/静态令牌变化则重启
            if (host === webuiHost && port === webuiPort && tokenCfg === webuiToken)
                return;
            console.log(`[WebUI] 监听/令牌配置变更 (${webuiHost}:${webuiPort} → ${host}:${port})，重启控制台...`);
            await closeWebUI();
        }
        webuiServer = startWebUI(pluginApiBridge, w, {
            pluginManager: () => pluginManager,
            devDir: DEV_DIR,
            // 每次请求现读：改 config.json 的 ai 段后无需重启控制台
            aiConfig: () => liveConfig?.ai,
            saveAiConfig,
            // 插件页删除：先卸载并删源码，再把 config.plugins 里的条目清掉，控制台状态立刻同步
            removePlugin: async (name) => {
                const result = await pluginManager.removePlugin(name);
                await runtime.mutate((c) => {
                    if (c.plugins)
                        delete c.plugins[name];
                });
                liveConfig = await loadConfig();
                console.log(`[插件] ${name} 已从控制台删除`);
                return result;
            },
        });
        webuiHost = host;
        webuiPort = port;
        webuiToken = tokenCfg;
    }
    // 开发区目录先建好：首次启动时它还不存在，监听器和开发页都依赖这个目录
    mkdirSync(DEV_DIR, { recursive: true });
    pluginManager = new PluginManager(PLUGIN_DIR, config.plugins ?? {}, config.hotReload !== false, {
        // 插件启用时按「声明 ∩ config 白名单」注入受控 ctx.api
        apiFactory: (name, metaApis, cfgApis) => pluginApiManager.createApi(name, metaApis, cfgApis),
        // 用户开发区：plugin/dev/<名字>/index.ts，与市场安装区 plugin/ts/ 分开
        devDir: DEV_DIR,
        // 旧格式兼容：plugin/ 根下直接放 .js/.ts 也照样加载（优先级低于 ts/ 与 dev/）
        legacyDir: LEGACY_PLUGIN_DIR,
    });
    await pluginManager.loadAll();
    // 扫描加载已安装适配器（支持热重载，未安装类型提示安装命令）
    await loadAdapters();
    // 启动适配器（支持热重载）
    await runtime.applyConfig(config, true);
    // 桌面壳状态快照：独立于 WebUI 启停，账号页始终能拿到真实 selfId。
    const desktopStatusPublisher = startDesktopStatusPublisher(pluginApiBridge);
    // 启动 WebUI 控制台
    await syncWebUI(config);
    if (runtime.runningCount === 0) {
        console.warn("[启动] 当前没有运行中的适配器（全部禁用或连接失败）。程序保持运行，可修改 config.json 热重载，或通过代理 API（#启用机器人 <botId>）恢复。");
    }
    const enabled = pluginManager.getEnabledNames();
    console.log(`\n[启动] 已启用插件: ${enabled.length > 0 ? enabled.join(", ") : "无"}`);
    console.log("[启动] VanBot.Core 启动完成，等待事件...\n");
    // config.json 热重载（改机器人配置 / 插件开关自动生效）
    let configTimer;
    const configWatcher = watch(CONFIG_PATH, () => {
        clearTimeout(configTimer);
        configTimer = setTimeout(async () => {
            try {
                const text = await readFile(CONFIG_PATH, "utf8");
                // 自身写回（或未实际改动）不重复应用；外部编辑才触发热重载
                if (runtime.isAppliedText(text))
                    return;
                const newConfig = await loadConfig();
                runtime.noteAppliedText(text);
                console.log("\n[热重载] 检测到 config.json 变更，应用新配置...");
                await runtime.applyConfig(newConfig);
                await pluginManager.syncEnabled(newConfig.plugins ?? {});
                await syncWebUI(newConfig);
                console.log("[热重载] 配置已生效\n");
            }
            catch (err) {
                console.error("[热重载] 配置应用失败（保持原配置运行）:", err);
            }
        }, 800);
    });
    // 优雅关闭
    const shutdown = async (signal) => {
        console.log(`\n[关闭] 收到 ${signal} 信号，正在优雅关闭...`);
        if (configTimer)
            clearTimeout(configTimer);
        configWatcher.close();
        desktopStatusPublisher.close();
        if (webuiServer) {
            await closeWebUI();
            console.log("[关闭] WebUI 已关闭");
        }
        await pluginManager.destroy();
        for (const adapter of runtime.getRunningAdapters()) {
            try {
                await adapter.destroy();
                console.log(`[关闭] ${adapter.botId} 已断开`);
            }
            catch (err) {
                console.error(`[关闭] ${adapter.botId} 断开异常:`, err);
            }
        }
        console.log("[关闭] 全部资源已释放，程序退出");
        process.exit(0);
    };
    // 7×24 挂机保护：未捕获异常默认会带走整个进程，一个插件的异步错误就能让全部机器人掉线。
    // 这里只记录并继续跑；但一分钟内爆太多次说明进程状态已经不可信，主动退出让桌面壳重启框架
    let crashLock = false;
    const crashWindow = [];
    const noteCrash = (kind, err) => {
        const now = Date.now();
        crashWindow.push(now);
        while (crashWindow.length > 0 && now - crashWindow[0] > 60000)
            crashWindow.shift();
        console.error(`[异常] ${kind}（近 60 秒第 ${crashWindow.length} 次）:`, err);
        if (crashWindow.length >= 20 && !crashLock) {
            crashLock = true;
            console.error("[异常] 一分钟内异常过多，进程状态不可信，准备退出（桌面端会自动重启框架）");
            shutdown("crash-loop").catch(() => process.exit(1));
        }
    };
    process.on("unhandledRejection", (reason) => {
        noteCrash("未处理的 Promise 拒绝", reason instanceof Error ? reason.stack ?? reason.message : reason);
    });
    process.on("uncaughtException", (err, origin) => {
        noteCrash(`未捕获异常（${origin}）`, err?.stack ?? err);
    });
    // 进程退出时释放单实例锁（仅持锁进程）
    process.on("exit", releaseSingleInstance);
    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
}
bootstrap().catch(err => {
    console.error("[启动失败]", err);
    process.exit(1);
});


