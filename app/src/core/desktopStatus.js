// 桌面壳运行状态桥。
// 与 WebUI 是否启用、是否登录无关：只要框架进程在跑，就持续写本地快照，
// 桌面壳只读这个文件就能拿到真实在线的 selfId，不需要碰 WebUI 密码或会话。
import { mkdirSync, renameSync, rmSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { globalBus } from "./eventBus.js";
import { APP_ROOT } from "./paths.js";

const STATUS_FILE = join(APP_ROOT, "data", "logs", "desktop-status.json");
const STATUS_INTERVAL_MS = 3000;

export async function buildDesktopStatus(bridge) {
    const [system, bots, plugins] = await Promise.all([
        bridge.getSystemInfo(),
        Promise.resolve(bridge.listBots()),
        Promise.resolve(bridge.listPlugins()),
    ]);
    return {
        at: Date.now(),
        system,
        bots,
        plugins,
        events: globalBus.errors,
        warnings: bridge.getWarnings?.() ?? [],
    };
}

export function writeDesktopStatus(data) {
    try {
        mkdirSync(dirname(STATUS_FILE), { recursive: true });
        const tmp = STATUS_FILE + ".tmp";
        writeFileSync(tmp, JSON.stringify(data), "utf8");
        renameSync(tmp, STATUS_FILE);
    }
    catch { /* 状态桥失败不能影响框架本身 */ }
}

export function startDesktopStatusPublisher(bridge, intervalMs = STATUS_INTERVAL_MS) {
    let timer = null;
    let closed = false;
    const publish = async () => {
        if (closed) return;
        try {
            writeDesktopStatus(await buildDesktopStatus(bridge));
        }
        catch { /* bridge 尚未就绪时跳过这一轮 */ }
    };
    void publish();
    timer = setInterval(() => { void publish(); }, intervalMs);
    timer.unref?.();
    return {
        close() {
            closed = true;
            if (timer) {
                clearInterval(timer);
                timer = null;
            }
            try { rmSync(STATUS_FILE, { force: true }); }
            catch { /* 已被其他进程删除 */ }
        },
        publish,
    };
}
