const MAX_SNAPSHOTS = 200;
export class MiddlewarePipeline {
    fns = [];
    snapshots = [];
    seq = 0;
    // 注册中间件（可命名，便于快照追踪）
    use(fn, name = fn.name || `mw${this.fns.length + 1}`) {
        this.fns.push({ name, fn });
    }
    // 最近 N 条中间件快照（调试用）
    getSnapshots() {
        return [...this.snapshots];
    }
    clearSnapshots() {
        this.snapshots = [];
    }
    // 运行整条中间件链（最内层触发 globalBus）。
    // @returns 返回 Promise，但调用方无需 await（fire-and-forget）
    async run(event, adapter, emit) {
        let i = 0;
        const dispatch = async () => {
            if (i >= this.fns.length) {
                emit();
                return;
            }
            const { name, fn } = this.fns[i++];
            const before = this.snapshotOf(event);
            try {
                await fn(event, dispatch);
            }
            catch (err) {
                console.error(`[中间件:${name}] 执行异常:`, err);
                // 中间件出错不中断整条链，继续下一层
                await dispatch();
            }
            const after = this.snapshotOf(event);
            if (before !== after) {
                this.pushSnapshot(name, before, after);
            }
        };
        await dispatch();
    }
    snapshotOf(event) {
        try {
            return JSON.stringify({ ...event, message: event.message });
        }
        catch {
            return "<unserializable>";
        }
    }
    pushSnapshot(name, before, after) {
        this.snapshots.push({ seq: ++this.seq, middleware: name, before, after, at: Date.now() });
        if (this.snapshots.length > MAX_SNAPSHOTS) {
            this.snapshots.splice(0, this.snapshots.length - MAX_SNAPSHOTS);
        }
    }
}
// 全局共享的中间件管道（适配器 emitEvent 时自动经过）
export const globalMiddleware = new MiddlewarePipeline();
