# 插件开发

插件是业务逻辑的唯一载体：回复、命令、定时推送、对接外部服务。一个插件一个文件，放在 `plugin/ts/` 下，文件名就是插件名。

## 最小插件

```ts
// plugin/ts/greet.ts
import { definePlugin } from "../../src/core/pluginContext.js"

export default definePlugin(
  {
    name: "greet",
    description: "私聊打个招呼",
    requiresCapabilities: ["text"],
  },
  (ctx) => ({
    onEvent: async (event: any, bot: any) => {
      if (event.postType !== "private_message") return
      if (event.message?.[0]?.type !== "text") return
      if (event.message[0].data?.text?.trim() !== "你好") return
      await ctx.reply(event, "你好，有什么需要？")
    },
  }),
)
```

启用它要在 `config.json` 里加一项：

```json
{ "plugins": { "greet": { "enable": true } } }
```

`enable` 缺省为 true，写 false 表示装了但不跑。

## 定义

`definePlugin(meta, setup)`，`setup(ctx)` 返回处理函数：

| 处理函数 | 时机 |
| --- | --- |
| `onEvent(event, bot)` | 每条事件，事件已归一化 |
| `onEnable()` | 插件启用时，可在这里建定时器、连外部服务 |
| `onDisable()` | 插件停用或热更新前，必须清理自己开的东西 |

`meta` 支持的字段：

- `name`：插件名，与文件名一致
- `description`：一句话说明
- `requiresCapabilities`：数组，会话能力不满足时该插件不接收事件
- `apis`：声明要用哪些受控 API，见下文
- `dependencies`：需要额外安装的 npm 包

## 上下文

`ctx` 是插件唯一能碰的东西，不要直接 import 内核内部模块。

| 成员 | 说明 |
| --- | --- |
| `ctx.reply(event, message)` | 回复事件来源会话，自动带上会话能力做降级 |
| `ctx.setTimeout` / `ctx.setInterval` | 定时器，插件停用时自动清理 |
| `ctx.clearTimeout` / `ctx.clearInterval` | 手动清理 |
| `ctx.on(name, cb)` / `ctx.off` | 事件监听，停用时自动解绑 |
| `ctx.throttle(key, ms)` | 按 key 限流，返回 true 表示这次可以执行 |
| `ctx.hasCapabilities(caps, need)` | 判断当前会话能不能发图片、视频、按钮等 |
| `ctx.registerSkill(skill)` | 注册可被其他插件或外部工具调用的技能 |
| `ctx.callSkill(name, event, params)` | 调用别的插件注册的技能 |
| `ctx.listSkills()` | 列出可用技能名 |
| `ctx.api` | 受控 API 代理，只有 `meta.apis` 与配置白名单都允许的才存在 |

写业务代码只判断能力，不判断平台。`ctx.hasCapabilities(event.capabilities, ["image"])` 为 true 才发图，为 false 就走文字分支。

## 受控 API

`ctx.api` 是框架状态和操作的受限代理，由 `src/core/pluginApi.js` 按声明白名单注入。可用方法：

| 方法 | 权限名 |
| --- | --- |
| `listBots()` | `bot.list` |
| `getBotStatus(botId)` | `bot.status` |
| `enableBot(botId)` / `disableBot(botId)` | `bot.enable` / `bot.disable` |
| `addBot(cfg)` / `removeBot(botId)` | `bot.add` / `bot.remove` |
| `listPlugins()` | `plugin.list` |
| `enablePlugin(name)` / `disablePlugin(name)` | `plugin.enable` / `plugin.disable` |
| `getMessageStats()` | `stats.messages` |
| `getSystemInfo()` | `sys.info` |

```ts
export default definePlugin(
  { name: "monitor", apis: ["bot.list", "stats.messages"] },
  (ctx) => ({
    onEnable: async () => {
      const bots = ctx.api.listBots()
      console.log(`[monitor] 在线机器人 ${bots.length} 个`)
    },
  }),
)
```

`meta.apis` 声明只是第一道闸门，`config.json` 里还能再收窄：

```json
{ "plugins": { "monitor": { "enable": true, "apis": ["bot.list"] } } }
```

实际可用 = 插件声明 ∩ 配置白名单，配置不写 `apis` 则跟随声明。调没授权的方法会直接抛错，不是返回 undefined。

## 热重载

`hotReload: true` 时，`plugin/ts/` 下的文件保存即重新加载：旧实例走 `onDisable` 并清理定时器、监听，新实例重新走 `onEnable`。改插件不需要重启框架。

开发期的多文件插件放 `plugin/dev/<名字>/index.ts`，保存任意子文件都会重载。子目录里的文件不参与市场扫描，只作为源码。

## 目录插件

旧式目录插件放在 `plugin/<名字>/index.js`，导出对象而不是 `definePlugin`：

```js
module.exports = {
  name: "legacy",
  async onEvent(event) { /* ... */ },
}
```

新插件不要这样写，用 `definePlugin` 才能拿到副作用回收和能力判断。

## 分发

市场安装把 `<名字>.ts` 写到 `plugin/ts/`，其余文件按清单里的相对路径一起下载。清单格式见 [market.md](market.md)。

装之前框架会扫描源码：出现 `child_process`、`eval`、`vm`、原始文件系统写操作等会标风险等级，高危需要用户二次确认。这不是沙箱，只是提示，插件仍然以框架进程的权限运行。
