# 桌面端

`desktop-shell/` 是 Windows 桌面端，C# 写的 WinForms 程序，调用 `app/` 里的框架：启动、停止、改配置、看日志、装适配器和插件。

## 编译

只需要 .NET Framework 4.x 自带的 `csc.exe`，不用装 Visual Studio：

```powershell
powershell -ExecutionPolicy Bypass -File desktop-shell\build.ps1
```

产物在 `dist/VanBotDesktop.exe`。`app.ico` 是程序图标，改图标直接换这个文件。

## 运行环境

编译目标是 CLR 4.0（`build.ps1` 调系统自带的 `v4.0.30319\csc.exe`），所以只能用 .NET Framework 4.0 就有的 API。

编译机一般装了 4.8，编译器会去引用 4.8 的 mscorlib，于是代码里写了 4.6 才有的 API 也能编过，但换到只带 4.5.1 的机器上运行就会报 `找不到方法: Int64 System.DateTimeOffset.ToUnixTimeMilliseconds()`。时间戳换算统一走 `desktop-shell/UnixTime.cs`，不要直接用 `DateTimeOffset.ToUnixTimeMilliseconds`、`FromUnixTimeSeconds` 这类 4.6 之后才加的成员。同类还有 `Array.Empty`、`Task.CompletedTask`、`Math.Clamp`、`HashCode.Combine`，都不要在桌面端用。

## 运行方式

桌面端启动框架时调用：

```
runtime\node.exe node_modules\tsx\dist\cli.mjs src\index.js
```

所以框架目录里要有 `config.json` 和 `node_modules`。程序优先用 `runtime\node.exe`，没有就退回系统 PATH 里的 `node`。停止时按进程树结束，避免残留子进程。

## 外部地址

程序不内置任何服务地址。所有远程功能集中在 `desktop-shell/Endpoints.cs`：

```csharp
public static class Endpoints
{
    public const string ManifestUrl = "";   // 图片/视频清单，留空用内置占位图
    public const string DesktopUrl = "";    // 自动更新包地址，留空提示未配置
    public const string AdapterApi = "";    // 适配器清单
    public const string PluginApi = "";     // 插件清单
}
```

留空的项对应功能整体关闭：不联网、不检查更新、市场页显示「未配置」。填上自己的地址就恢复，不用改其它代码。

## 适配器表单

桌面端不认识任何具体适配器，账号编辑页完全按 `src/adapter/<type>/config.schema.json` 渲染：分组、必填、范围、高级折叠都由清单决定。

`type: "action"` 的字段会渲染成按钮，点下去执行 `van exec <command> [args...]`，输出按 `fill` 回填到表单。扫码登录这类需要交互的流程就走这里，桌面端只负责把二维码或提示显示出来。

## 与网页控制台的关系

两者读写同一份 `config.json`，同时只会有一个在操作：

- 桌面端改配置前自动备份为 `config.json.bak-<时间戳>`，提示重启生效
- 网页控制台改了配置，桌面端在下次刷新时同步
- 日志只有一个来源：`app/data/logs/`

桌面端适合长期挂在桌面上的场景，网页控制台适合远程或临时调试。功能重合，按习惯用哪个都行。
