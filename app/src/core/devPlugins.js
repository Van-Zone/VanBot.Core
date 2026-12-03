// 用户开发区（plugin/dev/）的读写与打包
//
// 为什么单独一个目录：
// - plugin/ts/ 是「市场安装区」，内容由社区源决定，升级/重装会覆盖；
// - plugin/dev/ 是「我自己写的」区，开发页只读写这里，升级时按用户资产保留。
// 两边都参与启动加载，但互不覆盖，开发页也不会把市场装的插件混进「我的插件」。
//
// 为什么每个插件是一个文件夹：
// 单个文件装不下一整套逻辑（关键词表、工具函数、配置）。约定固定入口
// plugin/dev/<名字>/index.ts，同目录可以随便放别的 .ts/.json 文件。
// 目录插件在加载前先用 esbuild 打成一个 bundle：改任何一个子文件都能真正热更，
// 否则 Node 会命中子文件的模块缓存，改了等于没改。
import { readdir, readFile, mkdir, rename, rm, stat, writeFile } from "fs/promises";
import { existsSync } from "fs";
import { dirname, join, relative } from "path";
import { safeJoin } from "./pathSafety.js";
export const DEV_ENTRY_TS = "index.ts";
export const DEV_ENTRY_JS = "index.js";
// 打包产物：与入口同目录，保证插件里 `../../../src/core/...` 的相对引用仍然指到内核
export const DEV_BUNDLE = "index.bundle.mjs";
// 单个文件上限（开发页编辑器还要把内容塞进一个 POST body）
export const DEV_MAX_FILE_BYTES = 200 * 1024;
// 一个插件目录里最多允许的文件数，防止误操作把大目录塞进来
export const DEV_MAX_FILES = 60;
// 允许在编辑器里新建/删除的文件类型：只放代码与文本，避免变成任意文件写入器
const DEV_FILE_RE = /\.(ts|js|mjs|cjs|json|md|txt)$/;
// 插件名：沿用全局安全规则（字母数字开头，允许 . _ -），再排除下划线草稿前缀
export function isSafeDevPluginName(name) {
    if (typeof name !== "string")
        return false;
    if (name.startsWith("_"))
        return false;
    return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.includes("..");
}
// 目录内的相对文件路径：允许子目录，但每段都必须是普通名字，且后缀在白名单内
export function isSafeDevFilePath(rel) {
    if (typeof rel !== "string" || rel.length === 0 || rel.length > 120)
        return false;
    if (rel.includes("\0") || rel.includes("\\"))
        return false;
    if (rel.startsWith("/") || /^[A-Za-z]:/.test(rel))
        return false;
    const parts = rel.split("/");
    if (parts.some((p) => p === "" || p === "." || p === ".."))
        return false;
    return DEV_FILE_RE.test(rel);
}
export function devPluginDir(devDir, name) {
    if (!isSafeDevPluginName(name))
        return null;
    return safeJoin(devDir, name);
}
export function devFilePath(devDir, name, rel) {
    if (!isSafeDevPluginName(name) || !isSafeDevFilePath(rel))
        return null;
    const dir = safeJoin(devDir, name);
    if (!dir)
        return null;
    return safeJoin(dir, rel);
}
// 递归列出插件目录里的文件（跳过打包产物本身，界面不展示它）
async function walk(dir, base, out, depth = 0) {
    if (depth > 3 || out.length > DEV_MAX_FILES + 20)
        return;
    let items;
    try {
        items = await readdir(dir, { withFileTypes: true });
    }
    catch {
        return;
    }
    for (const it of items) {
        const full = join(dir, it.name);
        if (it.isDirectory()) {
            await walk(full, base, out, depth + 1);
        }
        else if (it.isFile()) {
            if (it.name === DEV_BUNDLE)
                continue;
            const rel = relative(base, full).replace(/\\/g, "/");
            let size = 0;
            try {
                size = (await stat(full)).size;
            }
            catch {
                // 读不到大小按 0 处理，不影响列表展示
            }
            out.push({ path: rel, size });
        }
    }
}
// 列出一个开发插件（目录形式）；目录里没有入口文件时也列出来，方便用户在界面上补
export async function readDevPlugin(devDir, name) {
    const dir = devPluginDir(devDir, name);
    if (!dir)
        return null;
    try {
        const s = await stat(dir);
        if (!s.isDirectory())
            return null;
    }
    catch {
        return null;
    }
    const files = [];
    await walk(dir, dir, files);
    files.sort((a, b) => (a.path === DEV_ENTRY_TS ? -1 : b.path === DEV_ENTRY_TS ? 1 : a.path.localeCompare(b.path)));
    const entry = files.some((f) => f.path === DEV_ENTRY_TS)
        ? DEV_ENTRY_TS
        : files.some((f) => f.path === DEV_ENTRY_JS)
            ? DEV_ENTRY_JS
            : DEV_ENTRY_TS;
    return { name, entry, files, bundled: existsSync(join(dir, DEV_BUNDLE)) };
}
export async function listDevPlugins(devDir) {
    let items;
    try {
        items = await readdir(devDir, { withFileTypes: true });
    }
    catch {
        return [];
    }
    const names = items
        .filter((it) => it.isDirectory() && isSafeDevPluginName(it.name))
        .map((it) => it.name)
        .sort((a, b) => a.localeCompare(b));
    const result = [];
    for (const n of names) {
        const info = await readDevPlugin(devDir, n);
        if (info)
            result.push(info);
    }
    return result;
}
// 读取插件目录里的一个文件；不存在返回 null
export async function readDevPluginFile(devDir, name, rel) {
    const full = devFilePath(devDir, name, rel);
    if (!full)
        return null;
    try {
        return await readFile(full, "utf-8");
    }
    catch {
        return null;
    }
}
// 写一个文件（自动建父目录）；返回是否成功。调用方负责先做体积校验
export async function writeDevPluginFile(devDir, name, rel, code) {
    const full = devFilePath(devDir, name, rel);
    if (!full)
        return false;
    const dir = devPluginDir(devDir, name);
    if (!dir)
        return false;
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, code, "utf-8");
    return true;
}
export async function removeDevPlugin(devDir, name) {
    const dir = devPluginDir(devDir, name);
    if (!dir)
        return false;
    if (!existsSync(dir))
        return false;
    await rm(dir, { recursive: true, force: true });
    return true;
}
export async function removeDevPluginFile(devDir, name, rel) {
    const full = devFilePath(devDir, name, rel);
    if (!full || !existsSync(full))
        return false;
    await rm(full, { force: true });
    return true;
}
let devBuild = null;
// 打包串行化：保存时会直接触发一次重载，文件监听又会在 1 秒后再触发一次，
// 两次并发打包会抢同一个输出文件（Windows 上表现为 Access is denied）
const bundleLocks = new Map();
// 把目录插件打成单文件 bundle。
// - external 掉 `../../../src/*` 以及历史路径（内核模块必须共用同一份，否则 pluginContext / eventBus 会被复制）
// - `packages: "external"`：npm 包不打包，运行时从根 node_modules 解析
// - 输出与入口同目录：插件里写的 `../../../src/core/pluginContext.js` 深度才对得上
// esbuild 缺失时返回 skipped，加载器退回直载入口（多文件热更会失效，重启后生效）
export async function bundleDevPlugin(devDir, name) {
    // 等上一个同名打包结束再开始，避免并发写同一个输出文件
    const prev = bundleLocks.get(name);
    if (prev) {
        try {
            await prev;
        }
        catch {
            // 上一次失败不影响这一次重试
        }
    }
    const job = doBundle(devDir, name);
    bundleLocks.set(name, job);
    try {
        return await job;
    }
    finally {
        if (bundleLocks.get(name) === job)
            bundleLocks.delete(name);
    }
}
async function doBundle(devDir, name) {
    const dir = devPluginDir(devDir, name);
    if (!dir)
        return { ok: false, error: "插件名非法" };
    // 老约定入口是 index.ts，但开发者也可能直接写 index.js：两个都认，别让 .js 插件死在打包这一步
    const tsEntry = join(dir, DEV_ENTRY_TS);
    const jsEntry = join(dir, DEV_ENTRY_JS);
    const entry = existsSync(tsEntry) ? tsEntry : existsSync(jsEntry) ? jsEntry : "";
    if (!entry) {
        return { ok: false, error: `缺少入口文件 ${DEV_ENTRY_TS}` };
    }
    try {
        devBuild ??= await import("esbuild");
    }
    catch {
        return { ok: false, skipped: true, error: "包内没有 esbuild，已跳过打包（多文件改动需重启才生效）" };
    }
    const outfile = join(dir, DEV_BUNDLE);
    // 唯一临时名 + 后缀 .mjs：esbuild 按后缀判断输出格式
    const tmp = join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}.mjs`);
    try {
        // write:false + 自己落盘：esbuild 原生写文件在部分受限环境（沙箱/杀软）会 EACCES，
        // 而 Node 的 fs 写同一个目录是正常的，所以输出取回来自己写到临时文件
        const out = await devBuild.build({
            entryPoints: [entry],
            outfile: tmp,
            bundle: true,
            format: "esm",
            platform: "node",
            target: "es2022",
            write: false,
            logLevel: "silent",
            sourcemap: false,
            packages: "external",
            // 兜一层 CommonJS 习惯：手写/老代码里常见的 __dirname / require 在 ESM 里没有，
            // 直接把等价定义垫在最前面，避免「语法没问题但加载即崩」。
            // 用 var 不用 const，插件里自己再声明同名变量时才不会重复声明报错。
            banner: {
                js: [
                    'import { fileURLToPath as __vanbotFileURLToPath } from "node:url";',
                    'import { createRequire as __vanbotCreateRequire } from "node:module";',
                    'var __dirname = __vanbotFileURLToPath(new URL(".", import.meta.url));',
                    'var __filename = __vanbotFileURLToPath(import.meta.url);',
                    'var require = __vanbotCreateRequire(import.meta.url);',
                ].join("\n"),
            },
            // 内核一律 external：插件和框架必须共用同一份模块实例
            // 新布局是 plugin/dev/<名字> → ../../../src；保留旧路径兼容历史插件
            // 注意 esbuild 的 external 通配符每条只能有一个 `*`
            external: ["../../../src/*", "../../src/*", "../src/*"],
        });
        const built = out?.outputFiles?.[0]?.text ?? "";
        if (!built)
            throw new Error("esbuild 没有返回打包结果");
        await writeFile(tmp, built, "utf-8");
    }
    catch (e) {
        try {
            await rm(tmp, { force: true });
        }
        catch {
            // 清理临时文件失败不掩盖真正的报错
        }
        const list = Array.isArray(e?.errors) ? e.errors : [];
        const errors = list.length
            ? list.map((x) => ({
                line: Number(x?.location?.line ?? 0),
                column: Number(x?.location?.column ?? 0),
                text: String(x?.text ?? ""),
            }))
            : [{ line: 0, column: 0, text: String(e?.message ?? e) }];
        return { ok: false, error: errors[0].text, errors };
    }
    // 替换旧产物：Windows 上文件可能被杀软/监听器短暂占用，重试几次
    let lastErr = null;
    for (let i = 0; i < 5; i++) {
        try {
            await rm(outfile, { force: true });
            await rename(tmp, outfile);
            return { ok: true, bundlePath: outfile };
        }
        catch (e) {
            lastErr = e;
            await new Promise((r) => setTimeout(r, 120));
        }
    }
    try {
        await rm(tmp, { force: true });
    }
    catch {
        // 临时文件清不掉就算了，不影响返回的失败原因
    }
    return { ok: false, error: `写入打包文件失败：${String(lastErr?.message ?? lastErr)}` };
}
