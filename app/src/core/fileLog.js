// 内核日志落盘：终端里打印的内容同时写一份到 data/logs/runtime-YYYYMMDD.log。
// 桌面壳只管自己那份 desktop-<日期>.log，框架跑在计划任务/命令行时没有留档，
// 出问题只能靠回滚现场。这里按天切分，单文件 20MB 后轮转，启动时清掉 7 天前的旧文件。
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from "fs";
import { join } from "path";
import { APP_ROOT } from "./paths.js";

const DIR = join(APP_ROOT, "data", "logs");
const MAX_BYTES = 20 * 1024 * 1024;
const KEEP_DAYS = 7;

let stream = null;
let dayKey = "";
let size = 0;

function pad(n) {
    return String(n).padStart(2, "0");
}

function dayOf(d) {
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

function cleanup(now) {
    try {
        mkdirSync(DIR, { recursive: true });
        const cutoff = now.getTime() - KEEP_DAYS * 86400000;
        for (const name of readdirSync(DIR)) {
            if (!/^runtime-\d{8}(\.\d)?\.log$/.test(name))
                continue;
            const p = join(DIR, name);
            try {
                if (statSync(p).mtimeMs < cutoff)
                    unlinkSync(p);
            }
            catch { /* 单个文件删不掉不影响启动 */ }
        }
    }
    catch { /* 日志目录不可用时静默跳过，绝不能拦住启动 */ }
}

function open(key) {
    const file = join(DIR, `runtime-${key}.log`);
    size = existsSync(file) ? statSync(file).size : 0;
    stream = createWriteStream(file, { flags: "a" });
    // 磁盘满/权限变化时把句柄丢掉，下次写入重新打开；不能让日志组件把进程带崩
    stream.on("error", () => { stream = null; });
    dayKey = key;
}

function writeLine(level, args) {
    try {
        const now = new Date();
        const key = dayOf(now);
        mkdirSync(DIR, { recursive: true });
        if (!stream || key !== dayKey)
            open(key);
        const text = args.map((a) => {
            if (typeof a === "string") return a;
            if (a instanceof Error) return a.stack ?? a.message;
            try { return JSON.stringify(a); } catch { return String(a); }
        }).join(" ");
        const line = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())} [${level}] ${text}\n`;
        if (size > MAX_BYTES) {
            try { stream.end(); } catch { /* 已经关掉就算了 */ }
            stream = null;
            try { renameSync(join(DIR, `runtime-${key}.log`), join(DIR, `runtime-${key}.1.log`)); }
            catch { /* 改名失败就继续往原文件追加 */ }
            open(key);
        }
        stream.write(line);
        size += Buffer.byteLength(line);
    }
    catch { /* 落盘失败不影响主流程 */ }
}

function tee(level, original) {
    return (...args) => {
        original(...args);
        writeLine(level, args);
    };
}

cleanup(new Date());
const oLog = console.log.bind(console);
const oWarn = console.warn.bind(console);
const oError = console.error.bind(console);
console.log = tee("info", oLog);
console.warn = tee("warn", oWarn);
console.error = tee("error", oError);
