// 导出类本身，便于单元测试用独立实例（不污染 globalBus）
export class EventBus {
    map = {};
    wildcardHandlers = [];
    // 观测：监听器异常累计次数与最后一次错误。
    // 插件 handler 是 fire-and-forget 的，异常过去只打在控制台，出问题时很难定位；
    // 这里累计并暴露给 WebUI，让"某个插件一直抛错"能直接看到，而不是翻日志。
    errorTotal = 0;
    lastErrorText = "";
    lastErrorAt = 0;
    get errors() {
        return { total: this.errorTotal, lastText: this.lastErrorText, lastAt: this.lastErrorAt };
    }
    recordError(scope, err) {
        this.errorTotal++;
        this.lastErrorText = `${scope} ${err?.message ?? String(err)}`;
        this.lastErrorAt = Date.now();
        console.error(scope, err);
    }
    on(event, cb) {
        if (event === "*") {
            this.wildcardHandlers.push(cb);
            return;
        }
        if (!this.map[event])
            this.map[event] = [];
        this.map[event].push(cb);
    }
    // 移除指定监听，用于插件热重载
    off(event, cb) {
        if (event === "*") {
            const idx = this.wildcardHandlers.indexOf(cb);
            if (idx >= 0)
                this.wildcardHandlers.splice(idx, 1);
            return;
        }
        const list = this.map[event];
        if (!list)
            return;
        const idx = list.indexOf(cb);
        if (idx >= 0)
            list.splice(idx, 1);
    }
    // 移除某个事件的全部监听
    clear(event) {
        if (event === "*") {
            this.wildcardHandlers = [];
            return;
        }
        delete this.map[event];
    }
    // 调用单个监听器：同步抛错和异步 reject 都必须被隔离。
    // 注意不能写成 Promise.resolve(cb(...)) —— cb 在 Promise.resolve 之前就已执行，
    // 同步抛出会直接冒出 emit，导致同一次 emit 里排在后面的监听器全部收不到事件
    // （一个插件同步报错就能"静音"其它插件）。
    invoke(cb, scope, event, payload) {
        try {
            Promise.resolve(cb(event, ...payload)).catch((e) => this.recordError(scope, e));
        }
        catch (e) {
            this.recordError(scope, e);
        }
    }
    emit(event, ...payload) {
        // 先执行通配监听
        for (const cb of this.wildcardHandlers) {
            this.invoke(cb, "通配事件异常:", event, payload);
        }
        // 再执行对应事件单独监听
        const list = this.map[event];
        if (!list)
            return;
        for (const cb of list) {
            this.invoke(cb, `${event} 事件异常:`, event, payload);
        }
    }
}
export const globalBus = new EventBus();
