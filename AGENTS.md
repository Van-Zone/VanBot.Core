# AGENTS.md

给在本仓库里改代码的 AI 代理和第一次参与的人看。内容只写这个仓库真实的结构和约定，不要凭印象补。

## 目录

- `app/`：框架本体，所有 npm 命令都在这个目录里执行
- `app/src/core/`：内核。事件流水线、能力体系、发送降级、插件管理、WebUI、代理 API
- `app/src/adapter/<名称>/`：适配器，目录名就是 `config.json` 里的 `bots[].type`
- `app/plugin/ts/`：单文件插件，文件名就是插件名
- `app/plugin/dev/<名称>/`：开发期多文件插件，入口 `index.ts`
- `desktop-shell/`：C# 桌面端，编译产物写 `dist/`
- `docs/`：架构、适配器、插件、市场、桌面端说明

## 常用命令

```bash
cd app
npm install
npm start            # tsx 直接跑 src/index.js
npm run check        # JS 语法 + JSON 解析
npm run smoke        # 用示例配置启动一次，看到启动完成就退出
```

```powershell
powershell -ExecutionPolicy Bypass -File desktop-shell\build.ps1
```

源码由 tsx 直接运行，没有编译步骤，也没有 lint/format 脚本。新增代码跟着所在文件的风格写，不要顺手全文件重排。

## 改插件

- 用 `definePlugin(meta, setup)`，不要旧的 `definePlugin({ match, handler })`
- 定时器、监听走 `ctx.setTimeout`、`ctx.setInterval`、`ctx.on`，否则停用和热重载清不掉
- 发消息走 `ctx.reply(event, ...)`，不要自己拼平台格式
- 判断能力用 `ctx.hasCapabilities(caps, [...])`，不要判断平台字符串
- 用 `ctx.api` 前先在 `meta.apis` 声明，用户还要在 `config.json` 里授权
- 可能被刷的回复用 `ctx.throttle(key, ms)` 冷却

## 改适配器

- 新适配器建在 `app/src/adapter/<名称>/`，启动时自动扫描，不需要改入口文件
- 必须导出以 `Adapter` 结尾的类，继承 `BaseAdapter`，实现 `connect`、`disconnect`、`callApi`
- 平台依赖写进适配器自己的 `package.json`，不要加到框架依赖里
- 配置表单写在同目录的 `config.schema.json`，网页端和桌面端都读它，不要在代码里另写一套字段
- 收到消息用 `emitEvent`，不要自己 emit `message_sent`，也不要手改发送计数

## 改桌面端

- 程序不内置任何外部服务地址，统一放 `desktop-shell/Endpoints.cs`，留空即关闭对应功能
- 桌面端不认识具体适配器，账号表单按 `config.schema.json` 渲染
- 需要 .NET Framework 4 的 csc，不要引入 NuGet 包

## 不能提交的东西

- `config.json`、`data/`、`node_modules/`、日志、`*.bak-*`
- 任何账号凭证、Cookie、token、私钥
- 读取本机聊天客户端数据库、抓取登录凭证、绕过平台风控的适配器
- 与功能无关的模板文档、徽章、营销式 README

## 提交前

```bash
cd app
npm run check
npm run smoke
```

改了桌面端再跑一次 `build.ps1`。`check` 通过、`smoke` 能看到「启动完成」才算改完。
