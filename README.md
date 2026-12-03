<div align="center">

![LOGO](http://bot.ziyi.asia/VanBot_logo.png)

</div>

# VanBot.Core

VanBot 是整套机器人方案的总称，本仓库是其中的框架内核。业务代码只面对统一的事件、消息段和会话能力，各平台的协议差异由适配器承担。

| 部分 | 位置 | 负责 |
| --- | --- | --- |
| VanBot.Core | `app/src/core/` | 事件流水线、能力体系、插件与适配器管理、网页控制台 |
| 适配器 | `app/src/adapter/<名称>/` | 一个平台一个目录，负责连接与协议转换 |
| 插件 | `app/plugin/ts/` | 业务逻辑，可热重载 |

适配器的源码在 [VanBot.Adapter](https://github.com/Van-Zone/VanBot.Adapter)，安装后落在 `app/src/adapter/<名称>/`。本仓库只自带 `sandbox`（网页模拟器，启动自检要用），其余按需装。

## 特性

- 一套事件与消息段模型。换平台不用改插件，平台差异由适配器抹平
- 适配器热插拔。目录放进去就能用，启动时自动扫描，不用改入口文件
- 插件不碰框架私有对象。定时器、监听、回复都走上下文，停用和热重载能干净收尾
- 能力体系。图片、语音、撤回这类差异用 `hasCapabilities` 判断，不写平台名
- 一份配置两个界面。网页控制台和桌面端读同一份 `config.json`，表单都由适配器的 `config.schema.json` 渲染
- 单实例锁、控制台鉴权、安装前源码扫描

## 支持的平台

以下前 11 个在 [VanBot.Adapter](https://github.com/Van-Zone/VanBot.Adapter)，装到 `app/src/adapter/<名称>/` 就能用；`sandbox` 随本仓库自带。

| 适配器 | 接入方式 |
| --- | --- |
| onebot11 | OneBot 11 协议，反向 WS / 正向 WS / HTTP 上报 |
| milky | Milky 协议，WS 双向 |
| satori | Satori 协议，WS / Webhook |
| qq | QQ 官方机器人开放平台 |
| telegram | Bot API 长轮询 |
| kook | KOOK 开放平台 |
| discord | Discord Bot Gateway |
| wechat | 微信公众号 / 服务号，回调收消息 + 客服消息接口发送 |
| minecraft | 服务器聊天，需自行安装 mineflayer |
| bilibili_live | 直播间弹幕 |
| kuaishou_live | 直播间弹幕 |
| sandbox | 自带网页模拟器，不连任何平台，用来调试插件 |

## 快速开始

需要 Node.js 18 或以上。

```bash
cd app
npm install
cp config.example.json config.json     # Windows: copy config.example.json config.json
npm start
```

启动后打开 `http://127.0.0.1:8888/`，第一次访问要设置控制台密码。示例配置只启用 sandbox，可以直接在它的模拟器里发消息试插件，不需要任何平台账号。

加账号时改 `config.json` 里的 `bots`，每项写 `botId`、`type` 和该适配器需要的字段。字段从哪来不用记，`src/adapter/<type>/config.schema.json` 就是表单定义，网页端和桌面端都按它渲染。

## 配置

```json
{
  "webui": { "enable": true, "host": "127.0.0.1", "port": 8888, "password": "" },
  "bots": [
    { "botId": "sandbox", "type": "sandbox", "enable": true }
  ]
}
```

- `config.json` 和 `data/` 存账号凭证，不进仓库
- `adapterApi`、`pluginApi` 是社区清单地址，留空就只列本机已装项
- 网页控制台默认只监听 `127.0.0.1`，改 `0.0.0.0` 之前先设密码

## 命令行

```bash
node bin/van.mjs                      # 交互式菜单
node bin/van.mjs run                  # 启动框架
node bin/van.mjs adapter list         # 已安装 / 可安装的适配器
node bin/van.mjs plugin list          # 已安装 / 可安装的插件
node bin/van.mjs adapter install <名称>
node bin/van.mjs plugin remove <名称>
```

## 开发

```bash
cd app
npm run check     # 扫 JS 语法和 JSON 解析
npm run smoke     # 用示例配置跑一次启动，看到「启动完成」即通过
```

源码由 tsx 直接运行，没有编译步骤，也没有 lint 脚本。新增代码跟着所在文件的风格写，不要顺手全文件重排。

- 适配器放 `app/src/adapter/<名称>/`，导出以 `Adapter` 结尾的类，继承 `BaseAdapter`，实现 `connect`、`disconnect`、`callApi`
- 插件放 `app/plugin/ts/<名称>.ts`，用 `definePlugin(meta, setup)`
- 细节见 `docs/architecture.md`、`docs/adapter.md`、`docs/plugin.md`

## 桌面端

`desktop-shell/` 是 Windows 桌面壳，C# 写的，用 .NET Framework 4，不引入 NuGet 包。

```powershell
powershell -ExecutionPolicy Bypass -File desktop-shell\build.ps1
```

产物在 `dist/VanBotDesktop.exe`。桌面端不认识具体适配器，账号表单按 `config.schema.json` 渲染；外部服务地址统一放 `desktop-shell/Endpoints.cs`，留空即关闭对应功能。

## 关于部分平台适配器

读取本机聊天客户端数据库、抓取登录凭证、逆向私有协议这一类适配器不随本仓库分发。它们依赖特定客户端版本、需要在本机抓凭证，分发和长期维护都不适合放在开源仓库。

框架本身不依赖它们。适配器接口对所有平台一视同仁，需要时按 `docs/adapter.md` 自己实现即可。

## 相关仓库

| 仓库 | 内容 |
| --- | --- |
| [VanBot](https://github.com/Van-Zone/VanBot) | 生态总览、市场清单、整体说明 |
| **VanBot.Core** | 本仓库，框架内核 |
| [VanBot.Adapter](https://github.com/Van-Zone/VanBot.Adapter) | 公开协议适配器 |
| [VanBot.Plugin](https://github.com/Van-Zone/VanBot.Plugin) | 官方插件 |
| [mc-host](https://github.com/Van-Zone/mc-host) | 萌尘（mc）DLL 插件宿主（独立工具，可选接入） |
| [xlz-host](https://github.com/Van-Zone/xlz-host) | 小栗子（xlz）C# 插件宿主（独立工具，可选接入） |
| [txt-lexicon](https://github.com/Van-Zone/txt-lexicon) | 手机 txt 词库引擎（独立工具，可选接入） |

## 社区

- 文档站：http://bot.ziyi.asia
- QQ 群：1019070322
- 问题反馈：https://github.com/Van-Zone/VanBot.Core/issues

## 许可

AGPL-3.0，见 [LICENSE](LICENSE)。第三方组件及其许可见 [NOTICE.md](NOTICE.md)。
