// 把 plugin/ts/txt_host/ 里的多文件源码打包成 plugin/ts/txt_host.js 单文件插件
//
// 为什么需要这一步：plugin/ts（市场目录）只加载扁平单文件，源码目录不参与扫描，
// 所以改完源码要重新打一次包。框架自己的开发目录打包器（devPlugins.js）只服务
// plugin/dev/<名字>/，这里用同样的规则自备一份。
//
// 用法：node app/plugin/ts/txt_host/build.mjs
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.resolve(HERE, "..", "txt_host.js")

const esbuild = await import("esbuild").catch(() => null)
if (!esbuild) {
  console.error("找不到 esbuild，无法打包（app/node_modules 里应该有）")
  process.exit(1)
}

const result = await esbuild.build({
  entryPoints: [path.join(HERE, "index.js")],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  target: "es2022",
  logLevel: "silent",
  sourcemap: false,
  // npm 包（iconv-lite）不打包，运行时从 app/node_modules 解析
  packages: "external",
  // 内核模块必须 external：插件和框架要共用同一份 pluginContext / eventBus
  external: ["../../../src/*", "../../src/*", "../src/*"],
})

let code = result.outputFiles?.[0]?.text ?? ""
if (!code) {
  console.error("esbuild 没有返回打包结果")
  process.exit(1)
}

// 源码在 plugin/ts/txt_host/ 里写的是 ../../../src/...，
// 打包产物落在 plugin/ts/ 浅一层，相对路径要跟着少一级
code = code.split("../../../src/").join("../../src/")

// 产物是扁平单文件，容易被当成源码直接改，开头标明来源
const BANNER = "// 由 plugin/ts/txt_host/build.mjs 打包生成，改逻辑请改 txt_host/ 下的源码后重新打包。\n"
fs.writeFileSync(OUT, BANNER + code, "utf8")
console.log(`已生成 ${OUT}（${(code.length / 1024).toFixed(1)} KB）`)
