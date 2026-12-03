// 统一路径：以「框架本体所在目录」为基准，不依赖启动时的工作目录。
// 内核只认识框架本体和通用插件目录；工具目录由插件层/桌面壳自己解析。
// app/
// ├─ src/                 框架本体（本文件在 app/src/core）
// └─ plugin/
//    ├─ ts/               市场安装的 TS/JS 插件
//    ├─ dev/              网页「开发」页自己写的插件
//    └─ xxx.js/xxx.ts     旧格式：直接放在 plugin/ 根下，同样会被加载
import { resolve } from "path";
import { fileURLToPath } from "node:url";
export const APP_ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const DESKTOP_ROOT = resolve(APP_ROOT, "..");
function envPath(name, fallback) {
    const value = process.env[name];
    return value && value.trim() ? resolve(value.trim()) : fallback;
}
// 市场插件目录：网页市场安装、插件管理器加载都只认这一处
export const PLUGIN_DIR = envPath("VANBOT_PLUGIN_DIR", resolve(APP_ROOT, "plugin", "ts"));
// 旧格式插件目录：老版本框架把插件直接丢在 plugin/ 根下（plugin/xxx.js、plugin/xxx.ts）。
// 这里只做「兼容加载」：市场安装、网页写入、删除按钮仍走 PLUGIN_DIR，避免新旧两套目录互相踩。
// 只认根目录下的 .js/.ts 单文件，子目录（ts/dev/mc/xlz）不参与扫描，dll 插件不受影响。
export const LEGACY_PLUGIN_DIR = envPath("VANBOT_LEGACY_PLUGIN_DIR", resolve(APP_ROOT, "plugin"));
// 开发插件目录：网页「开发」页只读写这一处
export const DEV_DIR = envPath("VANBOT_DEV_DIR", resolve(APP_ROOT, "plugin", "dev"));
