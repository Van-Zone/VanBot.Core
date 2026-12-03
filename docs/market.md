# 市场清单

在线安装只依赖两个静态 JSON，放在任意能通过 HTTP 访问的地方，地址写进 `config.json` 的 `adapterApi` 和 `pluginApi`。留空就是关闭，框架不会去默认域名找东西。

## 适配器清单

`adapters.json`：

```json
{
  "adapters": [
    {
      "name": "onebot11",
      "version": "1.0.0",
      "description": "OneBot 11 协议适配器，支持反向 WS / 正向 WS / HTTP 上报",
      "author": "example",
      "files": ["client.ts", "converter.ts", "types.ts", "config.schema.json", "package.json"],
      "dependencies": ["ws"]
    }
  ]
}
```

也可以直接是一个数组。文件按 `{adapterApi 去掉 .json}/{name}/{file}` 下载，所以要保证这个路径能取到对应文件：

```
https://example.com/market/adapters/onebot11/client.ts
```

安装流程：下载全部文件到内存 → 扫描主文件风险 → 写入 `app/src/adapter/<name>/` → `npm install` 清单里的依赖 → 提示重启生效。

`files` 必须包含 `client.ts`（或 `client.js`）和 `package.json`，否则装上了也加载不了。

## 插件清单

`plugins.json`：

```json
{
  "plugins": [
    {
      "name": "greet",
      "version": "0.1.0",
      "description": "进群欢迎语",
      "files": ["greet.ts"],
      "dependencies": []
    }
  ]
}
```

文件路径规则相同，写到 `app/plugin/ts/`。主文件优先取 `<name>.ts`，没有就取 `files` 里第一个 `.ts`。插件如果需要多个文件，按相对路径一起列出来，安装时会保持目录结构。

## 风险扫描

安装前框架会扫一遍主文件源码，命中这些规则会提风险等级：

- 执行外部进程：`child_process`、`spawn`、`execSync`
- 动态执行：`eval`、`new Function`
- VM / 线程：`vm`、`worker_threads`
- 文件写入：`writeFile`、`unlink`、`rmSync`
- 网络访问：`http`、`https`、`fetch`、`axios`

低风险直接装，中高风险要求确认，确认后仍然以框架进程权限运行。扫描是提示，不是隔离。

## 自建镜像

把文件按 `<name>/<file>` 摆好，清单放同级，一个静态站点就够了。仓库里 `app/src/adapter/*` 和 `app/plugin/ts/*` 就是现成的目录结构，原样发布即可。
