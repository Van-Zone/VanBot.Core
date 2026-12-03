# 第三方组件

本仓库除下列一份二维码生成代码外，不包含第三方库的源码，依赖通过 npm 安装。以下是直接依赖及其许可：

| 组件 | 用途 | 许可 |
| --- | --- | --- |
| [ws](https://github.com/websockets/ws) | 适配器的 WebSocket 连接 | MIT |
| [tsx](https://github.com/privatenumber/tsx) | 直接运行 TypeScript 源码，内置 esbuild | MIT |
| [iconv-lite](https://github.com/ashtuchkin/iconv-lite) | 词库插件的 GBK 文本解码 | MIT |

可选依赖：

| 组件 | 用途 | 许可 |
| --- | --- | --- |
| [mineflayer](https://github.com/PrismarineJS/mineflayer) | minecraft 适配器，未安装时该适配器跳过加载 | MIT |
| mineflayer-pathfinder、vec3 | 同上 | MIT |

桌面端使用 .NET Framework 4 自带的 WinForms 与 `System.Management`，不引入 NuGet 包。

## 随源码分发的代码

| 文件 | 来源 | 许可 |
| --- | --- | --- |
| `app/src/core/qr/qrcodegen.ts` | [QR Code generator library](https://www.nayuki.io/page/qr-code-generator-library)，Project Nayuki | MIT |

该文件保留了原始版权声明与许可全文。页面渲染的其余部分（`app/src/core/qr/render.ts`）为本项目自写。

`app/LICENSE` 是 GNU Affero General Public License v3.0 的完整文本。分发本项目的修改版时，按该许可提供对应源码。
