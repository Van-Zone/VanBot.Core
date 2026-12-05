import { readdir, readFile } from "fs/promises";
import { watch } from "fs";
import { readdirSync } from "fs";
import { access } from "fs/promises";
import { existsSync, rmSync, statSync } from "fs";
import { join, resolve } from "path";
import { createHash } from "node:crypto";
import { globalBus } from "./eventBus.js";
import { hasCapabilities } from "./capabilities.js";
import { DEV_BUNDLE, DEV_ENTRY_JS, DEV_ENTRY_TS, bundleDevPlugin, isSafeDevPluginName } from "./devPlugins.js";
function entryEnabled(v) {
    // 未配置视为禁用；{} 或 { enable: true } 视为启用
    return v !== undefined && v.enable !== false;
}
function entryApis(v) {
    if (v && Array.isArray(v.apis))
        return v.apis;
    return undefined;
}
// 插件文件后缀：同时接受源码（.ts）与发布产物（.js）。
// 市场直发源码时是 .ts；发布包内只带编译产物时是 .js。两者都认，
// 切换分发形态不需要再改加载链。
const PLUGIN_FILE_RE = /\.(ts|js)$/;
function isPluginFile(file) {
    return !file.startsWith("_") && PLUGIN_FILE_RE.test(file);
}
function pluginNameOf(file) {
    return file.replace(PLUGIN_FILE_RE, "");
}
// 旧格式目录里被改过名的插件：旧名 -> 新名。
// 新插件已经在 plugin/ts/ 时，旧文件不再加载，避免同一个宿主被挂两遍。
// 文件不删，只是跳过；想彻底清掉自己删。
const LEGACY_RENAMED = {};
// 热重载硬上限：Node ESM 无法卸载旧模块，达到上限后停止文件监听，避免内存无限增长。
// 可通过 VANBOT_PLUGIN_RELOAD_LIMIT 调整；设置为 0 表示不限制（不推荐）。
const MAX_PLUGIN_RELOADS = Math.max(0, Number(process.env.VANBOT_PLUGIN_RELOAD_LIMIT ?? 50) || 0);
// 插件管理器
export class PluginManager {
    plugins = new Map();
    pluginDir;
    // 用户开发区：plugin/dev/<名字>/index.ts。与 pluginDir 一起加载，但开发页只认这里
    devDir;
    // 旧格式插件目录：plugin/ 根下的 .js/.ts 单文件（老版本框架的放法）。
    // 只做兼容加载，优先级最低（dev > ts > 旧目录），市场安装仍只写 plugin/ts/
    legacyDir;
    enabledMap;
    hotReload;
    reloadTimers = new Map();
    watcher = null;
    devWatcher = null;
    legacyWatcher = null;
    // 已被新名字取代的旧插件只需提示一次，避免每次扫描刷屏
    supersededWarned = new Set();
    // 热重载次数：Node ESM 无法卸载旧模块，累计过多时提示重启释放内存
    reloadCount = 0;
    reloadBlocked = false;
    // 最近一次加载/重载失败原因（WebUI 开发页要回显给写代码的人；
    // 只打终端的话，用户在网页上看到的等于「什么都没发生」）
    loadErrors = new Map();
    // 插件连续异常次数：挂机场景下不能因为一个插件一直抛错就无限刷日志、拖慢事件循环
    failures = new Map();
    // 代理 API 工厂：启用 definePlugin 时注入 ctx.api（受权限管控）
    apiFactory;
    constructor(pluginDir, enabledMap, hotReload = true, options = {}) {
        this.pluginDir = resolve(pluginDir);
        this.enabledMap = enabledMap;
        this.hotReload = hotReload;
        this.apiFactory = options.apiFactory;
        this.devDir = options.devDir ? resolve(options.devDir) : undefined;
        // 旧格式目录与市场目录重合时（有人把 VANBOT_PLUGIN_DIR 直接指向 plugin/）就关掉兼容扫描，
        // 否则同一批文件会被扫两遍
        const legacy = options.legacyDir ? resolve(options.legacyDir) : undefined;
        this.legacyDir = legacy && legacy !== this.pluginDir ? legacy : undefined;
    }
    // 旧格式里已被新名字取代的插件：新名字的文件存在时，旧文件不加载
    isSupersededLegacy(name) {
        const next = LEGACY_RENAMED[name];
        if (!next)
            return false;
        let hit = false;
        for (const ext of [".js", ".ts"]) {
            if (existsSync(join(this.pluginDir, next + ext))) {
                hit = true;
                break;
            }
        }
        if (hit && !this.supersededWarned.has(name)) {
            this.supersededWarned.add(name);
            console.warn(`[插件] ${name} 已被 plugin/ts/${next} 取代，旧目录里的 ${name} 不再加载（文件可删）`);
        }
        return hit;
    }
    // 枚举一个目录里的插件：市场目录是扁平的单文件，开发区是「一插件一文件夹」
    async scanDir(dir, kind) {
        const out = [];
        let items;
        try {
            items = await readdir(dir);
        }
        catch {
            if (kind === "market")
                console.warn(`[插件] 插件目录不存在: ${dir}`);
            return out;
        }
        if (kind === "market") {
            for (const file of items.filter(isPluginFile)) {
                out.push({ name: pluginNameOf(file), filePath: join(dir, file) });
            }
            return out;
        }
        // 旧格式目录：plugin/ 根下的单文件。只认文件，不认子目录
        // （ts/dev/mc/xlz 是子目录，dll 插件也不会匹配 .js/.ts 后缀）
        if (kind === "legacy") {
            for (const file of items.filter(isPluginFile)) {
                const name = pluginNameOf(file);
                if (this.isSupersededLegacy(name))
                    continue;
                try {
                    if (!statSync(join(dir, file)).isFile())
                        continue;
                }
                catch {
                    continue;
                }
                out.push({ name, filePath: join(dir, file) });
            }
            return out;
        }
        // 开发区：只认子目录，入口固定 index.ts / index.js
        for (const name of items) {
            if (!isSafeDevPluginName(name))
                continue;
            const sub = join(dir, name);
            try {
                const s = await statSync(sub);
                if (!s.isDirectory())
                    continue;
            }
            catch {
                continue;
            }
            const entry = existsSync(join(sub, DEV_ENTRY_TS))
                ? join(sub, DEV_ENTRY_TS)
                : existsSync(join(sub, DEV_ENTRY_JS))
                    ? join(sub, DEV_ENTRY_JS)
                    : null;
            if (entry)
                out.push({ name, filePath: entry });
        }
        return out;
    }
    // 开发区插件在加载前先打包（多文件改动能真正热更），返回实际要 import 的文件
    async prepareDevEntry(name, entryPath) {
        if (!this.devDir)
            return entryPath;
        const r = await bundleDevPlugin(this.devDir, name);
        if (r.ok && r.bundlePath)
            return r.bundlePath;
        if (r.skipped) {
            console.warn(`[插件] ${name} 跳过打包：${r.error}；加载入口文件，多文件改动需重启生效`);
            return entryPath;
        }
        // 打包错误信息对写代码的人太生硬（Could not resolve "./rules.js"），翻成能照做的提示
        const unresolved = /Could not resolve "([^"]+)"/.exec(String(r.error ?? ""));
        if (unresolved) {
            throw new Error(`缺少文件 ${unresolved[1]}：请在 plugin/dev/${name}/ 里补上这个文件（或用「新建文件」创建），保存后会自动加载`);
        }
        throw new Error(`打包失败：${r.error}`);
    }
    // 扫描并加载所有插件（市场目录 + 旧格式根目录 + 开发区）
    async loadAll() {
        const market = await this.scanDir(this.pluginDir, "market");
        const legacy = this.legacyDir ? await this.scanDir(this.legacyDir, "legacy") : [];
        const dev = this.devDir ? await this.scanDir(this.devDir, "dev") : [];
        console.log(`[插件] 发现 ${market.length} 个插件文件、${legacy.length} 个旧目录插件、${dev.length} 个开发插件`);
        // 同名冲突时开发区优先（用户手写的东西不该被市场插件顶掉），但要留痕
        const devNames = new Set(dev.map((d) => d.name));
        for (const item of market) {
            if (devNames.has(item.name)) {
                console.warn(`[插件] ${item.name} 同时存在于 plugin/ts/ 与 plugin/dev/，本次以 plugin/dev/ 为准`);
            }
        }
        // 旧格式目录优先级最低：与 ts/ 或 dev/ 同名时以新位置为准（免得旧文件忘了删而一直顶掉新版）
        const marketNames = new Set(market.map((m) => m.name));
        const legacyOnly = legacy.filter((l) => {
            if (devNames.has(l.name)) {
                console.warn(`[插件] ${l.name} 同时存在于 plugin/ 与 plugin/dev/，以 plugin/dev/ 为准（旧文件可删）`);
                return false;
            }
            if (marketNames.has(l.name)) {
                console.warn(`[插件] ${l.name} 同时存在于 plugin/ 与 plugin/ts/，以 plugin/ts/ 为准（旧文件可删）`);
                return false;
            }
            return true;
        });
        for (const item of [...market.filter((m) => !devNames.has(m.name)), ...legacyOnly, ...dev]) {
            try {
                const entry = this.devDir && devNames.has(item.name)
                    ? await this.prepareDevEntry(item.name, item.filePath)
                    : item.filePath;
                await this.loadPlugin(item.name, entry);
            }
            catch (err) {
                this.setLoadError(item.name, err);
                console.error(`[插件] 加载 ${item.name} 失败:`, err);
            }
        }
        if (this.hotReload)
            this.startWatch();
    }
    // 加载单个插件（必须使用 definePlugin 新式写法）
    async loadPlugin(name, filePath) {
        const mod = await this.dynamicImport(filePath);
        const vanbot = mod.default?.kind === "vanbot-plugin" ? mod.default : undefined;
        if (!vanbot || !vanbot.ctx) {
            throw new Error(`插件 ${name} 必须 export default definePlugin(...)，已拒绝加载`);
        }
        const handler = this.buildHandler(name, vanbot);
        const plugin = {
            name,
            handler,
            filePath,
            enabled: false,
            vanbot,
        };
        this.plugins.set(name, plugin);
        const shouldEnable = entryEnabled(this.enabledMap[name]);
        if (shouldEnable) {
            // 依赖检查（仅提示，不阻断）
            if (vanbot.meta.dependencies?.length) {
                for (const dep of vanbot.meta.dependencies) {
                    if (!this.enabledMap[dep]) {
                        console.warn(`[插件] ${name} 依赖 ${dep}，但该插件未启用`);
                    }
                }
            }
            await this.enablePlugin(name);
        }
        else {
            console.log(`[插件] ${name} 已加载（未启用）`);
        }
        // 加载成功：清掉上一次的失败记录（开发页据此显示「已加载」）
        this.loadErrors.delete(name);
    }
    // 根据 definePlugin 产物构建事件处理器（ctx 隔离 + requiresCapabilities 自动过滤）
    buildHandler(name, vp) {
        const onEvent = vp.handlers?.onEvent;
        return (eventName, event, bot) => {
            if (!onEvent)
                return;
            // 插件声明所需会话能力：事件能力不足时自动跳过（能力下沉内核）
            if (vp.meta.requiresCapabilities?.length) {
                const caps = event.capabilities ?? {};
                if (!hasCapabilities(caps, vp.meta.requiresCapabilities))
                    return;
            }
            // 一次成功就清零：只有"连续"失败才说明插件真的坏了，偶发网络错误不该被熔断
            Promise.resolve(onEvent(event, bot))
                .then(() => { if (this.failures.has(name)) this.failures.delete(name); })
                .catch(e => {
                    const n = (this.failures.get(name) ?? 0) + 1;
                    this.failures.set(name, n);
                    console.error(`[插件:${name}] onEvent 异常（连续 ${n} 次）:`, e);
                    if (n >= 5) {
                        this.failures.delete(name);
                        console.error(`[插件:${name}] 连续 ${n} 次异常，已自动停用；修好后在控制台重新启用`);
                        this.disablePlugin(name).catch(err => console.error(`[插件:${name}] 自动停用失败:`, err));
                    }
                });
        };
    }
    // 动态导入模块，按【文件内容哈希】绕过缓存。
    // 使用内容哈希而非时间戳：同一份内容重复触发的 fs 事件会复用同一个 URL，
    // 避免无意义地重复加载；内容真正变化时才产生新模块（旧 ESM 模块无法卸载，见 reloadCount 提示）。
    async dynamicImport(filePath) {
        const normalized = filePath.replace(/\\/g, "/");
        let version = Date.now().toString(36);
        try {
            version = createHash("sha1").update(await readFile(filePath)).digest("hex").slice(0, 16);
        }
        catch {
            // 读取失败时退回时间戳，保证仍能尝试加载
        }
        return await import(`file:///${normalized}?v=${version}`);
    }
    // 启用插件
    async enablePlugin(name) {
        const plugin = this.plugins.get(name);
        if (!plugin) {
            console.warn(`[插件] 未找到 ${name}`);
            return;
        }
        if (plugin.enabled)
            return;
        globalBus.on("*", plugin.handler);
        // definePlugin：注入受控代理 API → 提交缓存的 Skill（activate）→ 执行 onEnable
        // 两道闸门：插件声明 apis + config 白名单（交集），未声明则 api 为 undefined（全禁用）
        const metaApis = plugin.vanbot.meta.apis;
        if (this.apiFactory && metaApis?.length) {
            plugin.vanbot.ctx.api = this.apiFactory(name, metaApis, entryApis(this.enabledMap[name]));
        }
        plugin.vanbot.ctx.activate();
        if (plugin.vanbot.handlers?.onEnable) {
            try {
                await plugin.vanbot.handlers.onEnable();
            }
            catch (err) {
                // onEnable 失败不应留下半启用状态：注销 handler、回滚 ctx 并抛出
                globalBus.off("*", plugin.handler);
                plugin.vanbot.ctx.deactivate();
                throw err;
            }
        }
        plugin.enabled = true;
        console.log(`[插件] ${name} 已启用`);
    }
    // 按新配置同步插件启停（config.json 热重载用）：只处理变化的插件，不重复加载
    async syncEnabled(enabledMap) {
        // 更新内部开关表
        for (const key of Object.keys(this.enabledMap))
            delete this.enabledMap[key];
        Object.assign(this.enabledMap, enabledMap);
        // 热插拔：新启用但尚未加载的插件（如初始禁用、热重载后打开），动态加载
        const market = await this.scanDir(this.pluginDir, "market");
        const legacy = this.legacyDir ? await this.scanDir(this.legacyDir, "legacy") : [];
        const dev = this.devDir ? await this.scanDir(this.devDir, "dev") : [];
        const devNames = new Set(dev.map((d) => d.name));
        const marketNames = new Set(market.map((m) => m.name));
        for (const item of [
            ...market.filter((m) => !devNames.has(m.name)),
            ...legacy.filter((l) => !devNames.has(l.name) && !marketNames.has(l.name)),
            ...dev,
        ]) {
            const name = item.name;
            if (entryEnabled(enabledMap[name]) && !this.plugins.has(name)) {
                try {
                    const entry = devNames.has(name) ? await this.prepareDevEntry(name, item.filePath) : item.filePath;
                    await this.loadPlugin(name, entry);
                    console.log(`[插件] ${name} 已动态加载（config 热重载启用）`);
                }
                catch (err) {
                    this.setLoadError(name, err);
                    console.error(`[插件] 加载 ${name} 失败:`, err);
                }
            }
        }
        // 只启停变化的插件（单个插件异常不影响其它插件）
        for (const name of this.plugins.keys()) {
            const should = entryEnabled(this.enabledMap[name]);
            const plugin = this.plugins.get(name);
            try {
                if (should && !plugin.enabled)
                    await this.enablePlugin(name);
                else if (!should && plugin.enabled)
                    await this.disablePlugin(name);
            }
            catch (err) {
                console.error(`[插件] 同步 ${name} 状态失败:`, err);
            }
        }
    }
    // 禁用插件（可逆：保留 ctx 与技能定义，之后仍可 enablePlugin）
    async disablePlugin(name) {
        const plugin = this.plugins.get(name);
        if (!plugin || !plugin.enabled)
            return;
        globalBus.off("*", plugin.handler);
        // definePlugin：先 onDisable，再 deactivate 清理副作用（定时器/监听/Skill）
        try {
            await plugin.vanbot.handlers?.onDisable?.();
        }
        catch (err) {
            // onDisable 抛错也必须继续清理，避免句柄泄漏
            console.error(`[插件] ${name} onDisable 异常:`, err);
        }
        plugin.vanbot.ctx.deactivate();
        plugin.enabled = false;
        console.log(`[插件] ${name} 已禁用`);
    }
    // 定位插件入口：开发区（目录式）优先，其次市场目录的 .ts / .js
    async resolvePluginFile(name) {
        if (this.devDir && isSafeDevPluginName(name)) {
            const sub = join(this.devDir, name);
            if (existsSync(join(sub, DEV_ENTRY_TS)))
                return join(sub, DEV_ENTRY_TS);
            if (existsSync(join(sub, DEV_ENTRY_JS)))
                return join(sub, DEV_ENTRY_JS);
        }
        for (const ext of [".ts", ".js"]) {
            const p = join(this.pluginDir, name + ext);
            try {
                await access(p);
                return p;
            }
            catch {
                // 换下一个后缀继续找
            }
        }
        // 旧格式：plugin/ 根下的同名单文件（优先级低于 plugin/ts/）
        if (this.legacyDir) {
            for (const ext of [".ts", ".js"]) {
                const p = join(this.legacyDir, name + ext);
                try {
                    await access(p);
                    return p;
                }
                catch {
                    // 换下一个后缀继续找
                }
            }
        }
        return null;
    }
    // 是否是开发区插件（决定加载前要不要打包）
    isDevPlugin(name) {
        if (!this.devDir || !isSafeDevPluginName(name))
            return false;
        const sub = join(this.devDir, name);
        return existsSync(join(sub, DEV_ENTRY_TS)) || existsSync(join(sub, DEV_ENTRY_JS));
    }
    // 彻底删除插件：停用 → dispose → 卸载注册 → 删掉源码（自写目录整目录 / 市场单文件）。
    // 不可逆，只给控制台「插件」页的删除按钮用；配置条目的清理由调用方负责。
    async removePlugin(name) {
        if (!name || name.startsWith("_") || name.includes("/") || name.includes("\\")) {
            throw new Error("插件名不合法");
        }
        const plugin = this.plugins.get(name);
        if (plugin?.enabled)
            await this.disablePlugin(name);
        if (plugin) {
            try {
                plugin.vanbot.ctx.dispose();
            }
            catch (err) {
                // dispose 抛错也要继续删，否则文件删了内存里还留着 handler
                console.error(`[插件] ${name} dispose 异常:`, err);
            }
            this.plugins.delete(name);
        }
        this.loadErrors.delete(name);
        // 配置快照里也删掉，否则 listAllPlugins 还会把它当「配置里存在、没加载」再列出来
        delete this.enabledMap[name];
        const files = [];
        if (this.devDir && isSafeDevPluginName(name)) {
            const dir = join(this.devDir, name);
            if (existsSync(dir)) {
                rmSync(dir, { recursive: true, force: true });
                files.push(dir);
            }
        }
        for (const ext of [".ts", ".js"]) {
            const f = join(this.pluginDir, name + ext);
            if (existsSync(f)) {
                rmSync(f, { force: true });
                files.push(f);
            }
        }
        // 旧格式位置的同名文件也一并删掉，否则删完重启又被 plugin/ 根下的旧文件加载回来
        if (this.legacyDir) {
            for (const ext of [".ts", ".js"]) {
                const f = join(this.legacyDir, name + ext);
                if (existsSync(f)) {
                    rmSync(f, { force: true });
                    files.push(f);
                }
            }
        }
        console.log(`[插件] ${name} 已删除${files.length ? `（${files.join(", ")}）` : ""}`);
        return { removed: files.length > 0, files };
    }
    // 热重载单个插件
    async reloadPlugin(name) {
        // 只处理顶层 .ts（下划线开头为禁用的草稿文件）
        if (!name || name.startsWith("_") || name.includes("/") || name.includes("\\"))
            return;
        if (this.reloadBlocked)
            return;
        const plugin = this.plugins.get(name);
        // 文件监听发现「新文件」：旧逻辑直接 return，导致新增插件必须改 config 才能加载。
        // 现在按 enabledMap 决定是否同时启用（未配置则只加载不启用，与启动时行为一致）。
        if (!plugin) {
            const filePath = await this.resolvePluginFile(name);
            if (!filePath)
                return; // 文件已不存在（删除事件的收尾）
            try {
                const entry = this.isDevPlugin(name) ? await this.prepareDevEntry(name, filePath) : filePath;
                await this.loadPlugin(name, entry);
                console.log(`[插件] ${name} 已动态加载（文件监听）`);
            }
            catch (err) {
                this.setLoadError(name, err);
                console.error(`[插件] 动态加载 ${name} 失败:`, err);
            }
            return;
        }
        // 文件已被删除 → 彻底卸载（off handler + dispose + 移除注册），避免旧模块 handler 残留重复响应
        // 开发区是目录：入口文件没了或整个目录没了都算删除
        const gone = this.isDevPlugin(name) ? !(await this.resolvePluginFile(name)) : !existsSync(plugin.filePath);
        if (gone) {
            console.log(`[插件] ${name} 文件已删除，彻底卸载`);
            await this.disablePlugin(name);
            plugin.vanbot.ctx.dispose();
            this.plugins.delete(name);
            return;
        }
        const wasEnabled = plugin.enabled;
        if (wasEnabled)
            await this.disablePlugin(name);
        const oldCtx = plugin.vanbot.ctx;
        const oldVanbot = plugin.vanbot;
        const oldHandler = plugin.handler;
        try {
            // 开发区插件先重新打包：改了 rules.ts 这类子文件，只有整包重建才能真正生效
            let entryPath = plugin.filePath;
            if (this.isDevPlugin(name)) {
                const src = (await this.resolvePluginFile(name)) ?? plugin.filePath;
                entryPath = await this.prepareDevEntry(name, src);
            }
            const mod = await this.dynamicImport(entryPath);
            const next = mod.default?.kind === "vanbot-plugin" ? mod.default : undefined;
            if (!next) {
                throw new Error(`插件 ${name} 必须 export default definePlugin(...)`);
            }
            // 关键：同步更新 vanbot 引用（新模块会 create 新的 PluginContext），
            // 否则 enablePlugin 仍向旧 ctx 注入 api，新 handler 捕获的新 ctx.api 会是 undefined
            plugin.vanbot = next;
            plugin.handler = this.buildHandler(name, next);
            // 记录实际加载的文件（开发区是 bundle），下次删除检测与重载都以它为准
            if (this.isDevPlugin(name))
                plugin.filePath = entryPath;
            if (wasEnabled)
                await this.enablePlugin(name);
            // 内容未变时 dynamicImport 会复用同一模块（同一 ctx），此时不能 dispose
            if (oldCtx !== plugin.vanbot.ctx)
                oldCtx.dispose();
            this.reloadCount++;
            if (this.reloadCount % 20 === 0) {
                console.warn(`[插件] 已累计热重载 ${this.reloadCount} 次；Node ESM 无法卸载旧模块，建议适时重启进程释放内存`);
            }
            if (MAX_PLUGIN_RELOADS > 0 && this.reloadCount >= MAX_PLUGIN_RELOADS) {
                this.reloadBlocked = true;
                this.watcher?.close();
                this.watcher = null;
                this.devWatcher?.close();
                this.devWatcher = null;
                this.legacyWatcher?.close();
                this.legacyWatcher = null;
                console.error(`[插件] 已达到热重载上限 ${MAX_PLUGIN_RELOADS} 次，停止文件监听以避免内存继续增长；` +
                    "请重启进程后继续修改插件（可用 VANBOT_PLUGIN_RELOAD_LIMIT 调整上限）");
            }
            console.log(`[插件] ${name} 热重载完成`);
            this.loadErrors.delete(name);
        }
        catch (err) {
            this.setLoadError(name, `热重载失败，已回滚到原版本：${err instanceof Error ? err.message : String(err)}`);
            console.error(`[插件] ${name} 热重载失败，回滚到原版本:`, err);
            // 回滚引用（disable 现在是可逆的 deactivate，可直接重新 activate 旧 ctx）
            plugin.vanbot = oldVanbot;
            plugin.handler = oldHandler;
            if (wasEnabled) {
                try {
                    await this.enablePlugin(name);
                }
                catch (e) {
                    console.error(`[插件] ${name} 回滚启用失败:`, e);
                }
            }
        }
    }
    // 记录加载/重载失败原因（开发页看不到终端，必须能在网页上回显）
    setLoadError(name, err) {
        const msg = err instanceof Error ? err.message : String(err);
        // 只留首行：Node 的模块解析错误常带大段堆栈，界面上显示不了
        this.loadErrors.set(name, msg.split("\n")[0].trim());
    }
    // 开发页视图：只列「我自己写的」插件（plugin/dev/ 目录），市场装的不混进来；
    // 带出该插件的加载/启用状态与最近一次失败原因
    getDevStatus() {
        if (!this.devDir)
            return [];
        let names = [];
        try {
            names = readdirSync(this.devDir, { withFileTypes: true })
                .filter((d) => d.isDirectory() && isSafeDevPluginName(d.name))
                .map((d) => d.name)
                .sort((a, b) => a.localeCompare(b));
        }
        catch {
            // 开发区还没建（首次启动）时按空处理
        }
        return names.map((name) => {
            const p = this.plugins.get(name);
            let files = 0;
            try {
                files = readdirSync(join(this.devDir, name), { withFileTypes: true }).filter((d) => d.isFile() && d.name !== DEV_BUNDLE).length;
            }
            catch {
                // 目录读不到时文件数按 0 显示
            }
            return { name, loaded: !!p, enabled: !!p?.enabled, error: this.loadErrors.get(name) ?? null, files };
        });
    }
    // 是否需要重启进程：热重载次数达上限后文件监听已停止，旧 ESM 模块无法卸载，
    // 继续跑只会留着内存不释放（WebUI 用这个提示用户重启）。
    get restartRequired() {
        return this.reloadBlocked;
    }
    // 获取已加载插件名列表
    getEnabledNames() {
        const result = [];
        for (const p of this.plugins.values()) {
            if (p.enabled)
                result.push(p.name);
        }
        return result;
    }
    // 获取全部已加载插件及启用状态（供代理 API 只读查询，不暴露内部对象）
    getAllPlugins() {
        return [...this.plugins.values()].map((p) => ({ name: p.name, enabled: p.enabled }));
    }
    // 列出全部插件（含未加载/禁用的），供代理 API 的 plugin.list 与「插件」页使用
    // error 是加载失败原因：控制台概览要能直接看到「哪个插件挂了、为什么」，不用跳日志翻
    // source 用来区分「市场安装」和「开发页自己写的」，插件页的标签靠它显示
    listAllPlugins() {
        const result = new Map();
        const add = (name, source) => {
            const p = this.plugins.get(name);
            result.set(name, {
                name,
                loaded: !!p,
                enabled: !!p?.enabled,
                skills: p?.vanbot?.ctx?.skillCount ?? 0,
                error: this.loadErrors.get(name) ?? null,
                source,
            });
        };
        try {
            for (const f of readdirSync(this.pluginDir).filter(isPluginFile))
                add(pluginNameOf(f), "market");
        }
        catch {
            // 插件目录不可读时忽略
        }
        // 旧格式插件（plugin/ 根下的单文件）：已被 ts/dev 同名覆盖的不再单列
        if (this.legacyDir) {
            try {
                for (const f of readdirSync(this.legacyDir).filter(isPluginFile)) {
                    const name = pluginNameOf(f);
                    if (result.has(name))
                        continue;
                    if (this.isSupersededLegacy(name))
                        continue;
                    try {
                        if (!statSync(join(this.legacyDir, f)).isFile())
                            continue;
                    }
                    catch {
                        continue;
                    }
                    add(name, "legacy");
                }
            }
            catch {
                // 旧目录不可读时忽略
            }
        }
        if (this.devDir) {
            try {
                for (const d of readdirSync(this.devDir, { withFileTypes: true })) {
                    if (d.isDirectory() && isSafeDevPluginName(d.name))
                        add(d.name, "dev");
                }
            }
            catch {
                // 开发区不存在时忽略
            }
        }
        for (const name of Object.keys(this.enabledMap)) {
            if (result.has(name))
                continue;
            // 被新名字取代的旧插件：配置里可能还留着旧条目，不再列成「未加载」
            if (this.isSupersededLegacy(name))
                continue;
            // 配置里还剩、但文件已经没了的条目：按开发区里是否还有同名目录判断来源
            const source = this.devDir && existsSync(join(this.devDir, name)) ? "dev" : "market";
            result.set(name, { name, loaded: false, enabled: false, skills: 0, error: this.loadErrors.get(name) ?? null, source });
        }
        return [...result.values()];
    }
    // 启动文件监听实现热加载
    startWatch() {
        try {
            this.watcher = watch(this.pluginDir, { persistent: false }, (eventType, filename) => {
                if (!filename || !isPluginFile(filename))
                    return;
                const name = pluginNameOf(filename);
                this.scheduleReload(name);
            });
            console.log(`[插件] 热加载监听已启动: ${this.pluginDir}`);
        }
        catch (err) {
            console.warn(`[插件] 热加载监听启动失败:`, err);
        }
        // 旧格式目录：只监听 plugin/ 根下的单文件（非递归，子目录里改动由各自的监听负责）
        if (this.legacyDir) {
            try {
                this.legacyWatcher = watch(this.legacyDir, { persistent: false }, (eventType, filename) => {
                    if (!filename || !isPluginFile(filename))
                        return;
                    this.scheduleReload(pluginNameOf(filename));
                });
                console.log(`[插件] 旧目录监听已启动: ${this.legacyDir}`);
            }
            catch (err) {
                console.warn(`[插件] 旧目录监听启动失败:`, err);
            }
        }
        // 开发区是目录结构：递归监听，文件名形如 `名字/index.ts`、`名字/rules.ts`
        if (!this.devDir)
            return;
        try {
            this.devWatcher = watch(this.devDir, { persistent: false, recursive: true }, (eventType, filename) => {
                if (!filename)
                    return;
                const norm = filename.replace(/\\/g, "/");
                // 打包产物会写进被监听的目录里，必须过滤，否则打包→触发→打包 无限循环
                if (norm.endsWith(DEV_BUNDLE) || norm.includes(".tmp-"))
                    return;
                const name = norm.split("/")[0];
                if (!isSafeDevPluginName(name))
                    return;
                if (!(norm.endsWith(".ts") || norm.endsWith(".js") || norm.endsWith(".json")))
                    return;
                this.scheduleReload(name);
            });
            console.log(`[插件] 开发目录监听已启动: ${this.devDir}`);
        }
        catch (err) {
            console.warn(`[插件] 开发目录监听启动失败（可点保存手动热加载）:`, err);
        }
    }
    // 防抖：1000ms 内同一插件的多次改动只重载一次
    scheduleReload(name) {
        if (this.reloadTimers.has(name))
            return;
        const timer = setTimeout(() => {
            this.reloadTimers.delete(name);
            this.reloadPlugin(name).catch((e) => console.error(`[插件] ${name} 重载异常:`, e));
        }, 1000);
        this.reloadTimers.set(name, timer);
    }
    // 停止所有插件并清理
    async destroy() {
        if (this.watcher) {
            this.watcher.close();
            this.watcher = null;
        }
        if (this.devWatcher) {
            this.devWatcher.close();
            this.devWatcher = null;
        }
        if (this.legacyWatcher) {
            this.legacyWatcher.close();
            this.legacyWatcher = null;
        }
        for (const t of this.reloadTimers.values())
            clearTimeout(t);
        this.reloadTimers.clear();
        for (const name of [...this.plugins.keys()]) {
            await this.disablePlugin(name);
        }
        // 停用是可逆的；真正的卸载才销毁上下文（单个失败不阻断其余清理）
        for (const plugin of this.plugins.values()) {
            try {
                plugin.vanbot.ctx.dispose();
            }
            catch (err) {
                console.error(`[插件] ${plugin.name} 清理异常:`, err);
            }
        }
        this.plugins.clear();
    }
}
