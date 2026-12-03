# 内核结构

## 进程

一个进程就是一个框架实例。`src/index.js` 启动时先抢 `data/.vanbot.lock`，同一目录下重复启动会被拒绝，避免两个进程同时消费同一个账号的事件。

启动顺序：

1. 读 `config.json`，没有就按默认值生成一份
2. 加载 `plugin/ts/` 的插件，启用 `plugins` 里 `enable` 不为 false 的那些
3. 加载 `src/adapter/` 下所有适配器模块（只做模块加载，不连接）
4. 按 `bots` 逐个创建实例并连接
5. 启动 WebUI，接管配置修改、日志、插件开关

插件先于适配器：适配器一连上就可能吐事件，插件必须已经注册好，否则开机瞬间那几条消息会落到空处。

任何一步失败都不会拖垮整个进程：适配器连接失败只标记为未就绪，插件抛错只停用它自己。

## 事件流水线

适配器收到平台消息后调用 `emitEvent(eventName, event)`，之后全部由内核处理：

```
适配器 emitEvent
  → 生成 traceId
  → normalizeEvent      统一字段：postType / scene / groupId / userId / message
  → computeCapabilities 适配器上报当前会话能力（群/私聊、是否管理员）
  → globalMiddleware    全局中间件，可改写或拦截
  → globalBus           eventBus 广播
  → 各插件 onEvent      业务逻辑
```

字段归一化之后，事件里不再出现平台原始结构。平台特有的东西放在 `event.platformExtra`，插件不应该读它来判断平台，要判断就判断能力。

### 能力

`src/core/capabilities.js` 定义能力键：`text`、`image`、`video`、`audio`、`file`、`forward`、`json`、`markdown`、`button`、`at`、`reply`、`face`，以及群管理的 `canMuteMember`、`canKickMember`、`isGroupOwner`、`isGroupAdmin`。

能力是会话粒度的。同一个 QQ 适配器，群里可以是 `canMuteMember: true`，私聊里就没有这一项。适配器不实现 `computeCapabilities` 时默认全能力，行为与引入能力体系之前一致。

插件通过 `ctx.hasCapabilities(caps, ["image"])` 判断能不能发图，不要写 `if (event.platform === "qq")`。

### 发送

插件调 `ctx.reply` 或 `bot.sendGroupMsg`，最终都落到 `BaseAdapter.sendUnifiedMessage`：

```
消息段归一化
  → applySendFallback   按会话能力降级（不支持视频就转成文字链接等）
  → transmit            适配器唯一需要实现的发送方法
  → stats.sent++ / message_sent 事件
```

记账、`message_sent` 广播都只在内核做一次。适配器自己不要再 emit `message_sent`，也不要在 `callApi` 里加计数。

## 插件

插件跑在 `PluginContext` 里。`ctx.setTimeout`、`ctx.setInterval`、`ctx.on` 注册的副作用在插件停用或热更新时统一回收，避免旧的定时器继续发消息。

插件管理见 `src/core/pluginManager.js`，支持三种位置：

- `plugin/ts/*.ts`、`*.js`：市场安装的单文件插件
- `plugin/<name>/`：旧式目录插件，入口 `index.js`
- `plugin/dev/`：开发目录，保存即重载，用 esbuild 打包多文件

## WebUI

`src/core/webui.js` 是一个不依赖框架的 HTTP 服务，页面在 `src/core/webui/index.html`。

- 首次访问设置密码，之后用会话 cookie 鉴权（`webuiAuth.js`）
- 只监听 `127.0.0.1`，需要局域网访问再改 `webui.host`
- 适配器清单只读 `config.schema.json`，不 import 适配器模块，第三方适配器缺依赖也不会把控制台拖崩
- 安装插件或适配器前先跑 `securityScan.js`，命中高危规则要求二次确认

## 数据目录

```
data/
  .vanbot.lock          单实例锁
  logs/                 运行日志
  <adapter>/            适配器自己的状态（登录凭证、游标等）
  assets-cache/         桌面端缓存的外部资源
```

插件不要往 `data/` 之外写文件；需要持久化就用 `ctx` 提供的目录，或者在插件目录下自建子目录。
