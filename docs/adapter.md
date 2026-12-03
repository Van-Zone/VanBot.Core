# 适配器开发

适配器负责一个平台的全部协议细节：连接、收消息、发消息、平台 API。内核只认统一的 `BotEvent` 和消息段。

## 目录

```
src/adapter/<名称>/
  client.ts            必需，导出以 Adapter 结尾的类
  package.json         必需，声明名称、依赖、导出文件
  config.schema.json   可选，配置表单
  types.ts             可选，协议类型定义
  converter.ts         可选，协议转换
```

适配器目录名就是 `config.json` 里 `bots[].type` 的值。内核按目录扫描，存在 `client.ts` 或 `client.js` 才认。

## package.json

```json
{
  "name": "@vanbot/adapter-onebot11",
  "version": "1.0.0",
  "private": true,
  "description": "OneBot 11 协议适配器",
  "type": "module",
  "vanbotAdapter": "onebot11",
  "dependencies": { "ws": "^8.18.0" },
  "files": ["config.schema.json", "client.ts", "converter.ts", "types.ts"],
  "license": "AGPL-3.0"
}
```

`files` 是市场安装时要下载的文件清单，缺了就会装不全。`dependencies` 由框架在安装后自动 `npm install`。

## 配置表单

`config.schema.json` 同时给网页控制台和桌面端用，两边都不猜字段。

```json
{
  "version": 1,
  "groups": [{ "key": "connection", "label": "连接" }],
  "fields": [
    {
      "key": "mode",
      "label": "连接模式",
      "type": "select",
      "group": "connection",
      "default": "ws_reverse",
      "options": [
        { "value": "ws_reverse", "label": "反向 WS（框架监听）" },
        { "value": "ws_client", "label": "正向 WS（连服务端）" }
      ]
    },
    {
      "key": "port",
      "label": "监听端口",
      "type": "number",
      "group": "connection",
      "default": 8080,
      "min": 1,
      "max": 65535
    },
    {
      "key": "token",
      "label": "令牌",
      "type": "text",
      "group": "connection",
      "advanced": true,
      "required": false
    }
  ]
}
```

字段属性：

- `type`：`text`、`number`、`boolean`、`select`、`action`
- `group`：对应 `groups[].key`，不给就归到默认分组
- `advanced`：折叠到「高级」里
- `default`、`placeholder`、`help`、`min`、`max`、`required`
- `options`：`select` 用，`[{ value, label }]`

`type: "action"` 用来在表单上加按钮，桌面端点一下就是执行一条命令：

```json
{
  "key": "login",
  "label": "扫码登录",
  "type": "action",
  "command": "login",
  "title": "获取登录二维码",
  "args": [],
  "confirm": "会打开登录窗口，继续？",
  "doneText": "二维码已获取",
  "fill": { "token": "token" }
}
```

命令由 `van exec <command> <args...>` 执行，`fill` 把脚本输出的 JSON 字段回填到表单。

## 适配器类

适配器按包名引内核，不写相对路径：源码在 [VanBot.Adapter](https://github.com/Van-Zone/VanBot.Adapter)，装进 `app/src/adapter/<名称>/` 之后两种位置都要能解析。Core 侧由 `app/package.json` 的 `exports`（node 自引用）和 `app/tsconfig.json` 的 `paths`（tsx 解析 `.ts`）提供这两个入口。

```ts
import { BaseAdapter } from "vanbot-core/adapter"
import { registerBot } from "vanbot-core/core/botRegistry.js"

export class MyAdapter extends BaseAdapter {
  public readonly botId: string
  private readonly cfg: Record<string, any>
  private timer?: NodeJS.Timeout

  constructor(config: Record<string, any>) {
    super()
    this.cfg = config
    this.botId = config.botId
    registerBot(this)
  }

  async connect(): Promise<void> {
    // 连上之后设置自身标识
    this.selfId = "10000"
    this.connected = true
  }

  async disconnect(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.connected = false
  }

  async callApi<T = unknown>(action: string, params?: Record<string, unknown>): Promise<T> {
    // 平台 API。send_group_msg / send_private_msg 是默认发送约定
    throw new Error(`未实现 ${action}`)
  }
}
```

必须实现的只有三个：`connect`、`disconnect`、`callApi`。

可选覆盖：

- `computeCapabilities(event)`：上报当前会话能力。不实现就是全能力
- `transmit(target, segments, opts)`：发送通道特殊时自己实现；默认走 `callApi("send_group_msg")`
- `platform`：平台标识，影响 `message_sent` 去重 key

收到平台消息时构造事件并发出：

```ts
this.emitEvent("message", {
  postType: "group_message",
  selfId: this.selfId,
  groupId: msg.group_id,
  userId: msg.user_id,
  message: convertSegments(msg.message),
  raw: msg,
})
```

`emitEvent` 会补齐 traceId、统一 ID 类型、计算能力、跑中间件，最后广播给插件。适配器不要自己调插件，也不要自己发 `message_sent`。

## 消息段

统一格式是 `{ type, data }`，`type` 取值：`text`、`at`、`image`、`face`、`video`、`reply`、`record`、`file`、`forward`、`dice`、`rps`、`poke`、`json`、`ark`、`embed`、`music`、`markdown`、`button`。内核不认识的类型会转成 `[未知消息]` 占位，所以新类型要先在 `eventPipeline.js` 的白名单里加。

发送时内核会按会话能力降级，比如会话没有 `video` 就把视频段换成文字链接，适配器拿到的总是能发的段。

## 自测

1. 复制 `sandbox` 适配器改个名字，先用它的网页模拟器跑通收发
2. 把 `config.json` 的 `bots` 指向你的适配器，`enable: true`
3. `npm start`，看启动日志里有没有「已加载适配器」
4. `van adapter info <名称>` 确认配置文件能被正确解析

## 安装与分发

市场安装写到 `src/adapter/<名称>/`，之后自动装 `package.json` 的依赖。清单格式见 [market.md](market.md)。
