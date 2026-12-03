#!/usr/bin/env node
//
// VanBot.Core CLI
//
// 用法：
//   van run                        运行框架（等价 npm run dev）
//   van adapter list               列出已安装 / 社区可安装的适配器
//   van adapter install <名称|序号> 从社区安装适配器（自动装依赖）
//   van adapter remove <名称>       移除本地适配器目录
//   van adapter info <名称>         查看适配器详情
//   van plugin list                列出已安装 / 社区可安装的插件
//   van plugin install <名称|序号>  从社区安装插件
//   van plugin remove <名称>        移除本地插件
//   van plugin info <名称>          查看插件详情
//   van                             无参数：进入交互式主菜单
//   van -h / --help                 查看帮助
//   van -v / --version              查看版本
//
// 社区源配置（config.json 顶层，清单 URL，不含 .json 时自动补全）：
//   "adapterApi": "https://你的镜像/market/adapters.json"
//   "pluginApi":  "https://你的镜像/market/plugins.json"
// 适配器文件下载路径：{adapterApi}/{name}/{filename}
// 插件源码内嵌于清单，无需额外下载
//
import { createRequire } from "module"
import { spawn, execSync } from "child_process"
import { existsSync, readFileSync, mkdirSync, writeFileSync, rmSync, readdirSync } from "fs"
import { resolve, join, sep, dirname } from "path"
import { fileURLToPath } from "url"
import readline from "readline"
import { PLUGIN_DIR } from "../src/core/paths.js"

const require = createRequire(import.meta.url)
const __dirname = fileURLToPath(new URL(".", import.meta.url))

// 项目根目录：优先用当前工作目录（若为 VanBot.Core 项目），否则回退到 CLI 所在目录
function detectRoot() {
  const cwd = process.cwd()
  // 源码模式认 src/index.ts，发布模式认 src/index.js
  const isProject =
    existsSync(join(cwd, "package.json")) &&
    (existsSync(join(cwd, "src", "index.ts")) || existsSync(join(cwd, "src", "index.js")))
  if (isProject) return cwd
  return resolve(__dirname, "..")
}
const ROOT = detectRoot()
const CONFIG_PATH = join(ROOT, "config.json")
// 内核目录统一为 src/：开发态是 TS 源码，发布包是同一布局的编译产物。
// 适配器/插件内部以 ../src/core/*.js、../src/adapter/base.js 引用内核，
// 因此两种形态下适配器都装在 src/adapter，不能按形态另建目录。
const SRC_DIR = join(ROOT, "src")
const IS_RELEASE = existsSync(join(SRC_DIR, "index.js"))
const ADAPTER_DIR = join(SRC_DIR, "adapter")
const ADAPTER_LABEL = "src/adapter"
// 市场插件与网页控制台、桌面端共用 desktop/plugins/ts；路径由 core/paths.js 统一计算

//
// 名称 / 路径 / 依赖安全校验
// CLI 以纯 JS 运行，无法直接 import src/core/pathSafety.ts，故此处保持同一套规则。
// 目的：防止远端清单或用户输入中的 ../ 造成目录穿越/任意删除，防止依赖名注入 shell。
//
function isSafeName(name) {
  if (typeof name !== "string" || name.length === 0 || name.length > 64) return false
  if (name.includes("..")) return false
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)
}

function safeJoin(baseDir, rel) {
  if (typeof rel !== "string" || rel.length === 0 || rel.includes("\0")) return null
  const normalized = rel.replace(/\\/g, "/")
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return null
  const parts = normalized.split("/")
  if (parts.some((p) => p === "" || p === "." || p === "..")) return null
  const base = resolve(baseDir)
  const full = resolve(base, ...parts)
  if (full !== base && !full.startsWith(base + sep)) return null
  return full
}

function filterSafeDeps(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const dep of list) {
    const ok =
      typeof dep === "string" &&
      dep.length > 0 &&
      dep.length <= 214 &&
      !/\s/.test(dep) &&
      !dep.includes(":") &&
      /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(\/[A-Za-z0-9._-]+)?(@[A-Za-z0-9.^~<>=|*+-]+)?$/i.test(dep)
    if (ok) out.push(dep)
    else console.error(cRed(`  [安全] 忽略非法依赖声明: ${String(dep).slice(0, 80)}`))
  }
  return out
}

//
// 市场完整性 / 风险提示
//
const AUTO_YES = process.env.VANBOT_YES === "1"

// CLI 侧的轻量静态扫描（WebUI 使用 src/core/securityScan.ts，规则保持一致）
function quickScan(source) {
  const lines = String(source).split(/\r?\n/)
  const findings = []
  const rules = [
    { re: /\b(child_process|execSync|spawnSync|spawn|execFile|fork)\b/, level: "danger", rule: "执行外部进程" },
    { re: /\b(eval|new\s+Function)\s*\(/, level: "danger", rule: "动态执行代码" },
    { re: /\b(vm|worker_threads)\b/, level: "danger", rule: "VM / 线程能力" },
    { re: /\b(fs|writeFileSync|writeFile|unlink|rmSync|rmdir)\b/, level: "warn", rule: "读写本地文件" },
    {
      re: /(?:from\s+|require\(\s*)["'](?:node:)?(?:http|https|net|dns|dgram|tls)["']|\b(fetch|axios|playwright)\b/,
      level: "warn",
      rule: "网络访问",
    },
  ]
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\/\/.*$/, "")
    for (const r of rules) {
      if (!r.re.test(line)) continue
      if (findings.some((f) => f.rule === r.rule && f.line === i + 1)) continue
      findings.push({ level: r.level, rule: r.rule, line: i + 1, code: lines[i].trim().slice(0, 160) })
    }
  }
  const danger = findings.filter((f) => f.level === "danger").length
  const warn = findings.filter((f) => f.level === "warn").length
  const risk = danger > 0 ? "高" : warn >= 2 ? "中" : "低"
  return {
    risk,
    findings,
    summary: findings.length ? `${risk}风险：${danger} 项危险、${warn} 项警告` : "未发现高风险调用",
  }
}

function printReport(kind, name, report) {
  const risk = report?.risk || "未知"
  const color = risk === "高" ? cRed : risk === "中" ? cYellow : cGreen
  console.log(`\n${cBold(`即将安装${kind}：${name}`)}  风险：${color(risk)}`)
  const findings = Array.isArray(report?.findings) ? report.findings.slice(0, 8) : []
  for (const f of findings) {
    const tag = f.level === "danger" ? cRed("[危险]") : f.level === "warn" ? cYellow("[警告]") : cDim("[提示]")
    console.log(`  ${tag} ${f.rule}${f.line ? ` (L${f.line})` : ""}${f.code ? `：${cDim(f.code)}` : ""}`)
  }
  if (findings.length === 0) console.log(cDim("  未发现明显高风险调用"))
  console.log(cDim("  插件/适配器代码将以当前用户权限运行，请确认来源可信。"))
}

async function confirmInstall(kind, name, report) {
  printReport(kind, name, report)
  if (AUTO_YES) return true
  const ans = await ask(`确认安装 ${name}？(y/N): `)
  return ans === "y" || ans === "Y"
}

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))

//
// 终端彩色输出（Windows 兼容）
//
const useColor = process.stdout.isTTY && process.platform !== "win32"
function color(code, s) {
  return useColor ? `\x1b[${code}m${s}\x1b[0m` : s
}
const cBold = (s) => color(1, s)
const cDim = (s) => color(2, s)
const cGreen = (s) => color(32, s)
const cCyan = (s) => color(36, s)
const cYellow = (s) => color(33, s)
const cRed = (s) => color(31, s)

//
// 读取 config.json 的社区源配置
//
function loadConfig() {
  if (!existsSync(CONFIG_PATH)) {
    // 发布包第一次在命令行里跑的时候还没有 config.json：按框架默认值落一份，别直接退出
    const def = {
      adapterApi: "",
      pluginApi: "",
      webui: { enable: true, host: "127.0.0.1", port: 8888 },
      hotReload: true,
      bots: [],
      plugins: {},
    }
    try {
      writeFileSync(CONFIG_PATH, JSON.stringify(def, null, 2) + "\n", "utf8")
      console.log(cYellow("未找到 config.json，已按默认值生成：") + ` ${CONFIG_PATH}`)
      return def
    } catch (e) {
      console.error(cRed("未找到 config.json 且无法生成：") + ` ${CONFIG_PATH}`)
      console.error(String((e && e.message) || e))
      process.exit(1)
    }
  }
  return JSON.parse(readFileSync(CONFIG_PATH, "utf8"))
}

function apiField(name) {
  const cfg = loadConfig()
  if (!cfg[name]) {
    console.error(
      cRed(`config.json 未配置 ${name}。`) +
        `\n  请在 config.json 顶层添加清单地址，例如: "${name}": "https://你的镜像/清单.json"`,
    )
    process.exit(1)
  }
  return cfg[name].replace(/\/+$/, "")
}

const adapterApi = () => apiField("adapterApi")

// 列表命令不强制要求市场源：没配置时只列本地
function optionalApiField(name) {
  const cfg = loadConfig()
  return String(cfg[name] ?? "").trim().replace(/\/+$/, "")
}
const pluginApi = () => apiField("pluginApi")

// 本机已安装的适配器（src/adapter 下的目录）
function installedAdapters() {
  if (!existsSync(ADAPTER_DIR)) return []
  return readdirSync(ADAPTER_DIR, { withFileTypes: true })
    .filter(
      (d) =>
        d.isDirectory() &&
        (existsSync(join(ADAPTER_DIR, d.name, "client.ts")) ||
          existsSync(join(ADAPTER_DIR, d.name, "client.js"))),
    )
    .map((d) => d.name)
}

// 本机已安装的插件（plugin 下的 *.ts，下划线开头视为禁用不加载）
function installedPlugins() {
  if (!existsSync(PLUGIN_DIR)) return []
  return readdirSync(PLUGIN_DIR)
    .filter((f) => f.endsWith(".ts") && !f.startsWith("_"))
    .map((f) => f.slice(0, -3))
}

// 从社区拉取清单
async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "VanBot.Core-CLI" },
    signal: AbortSignal.timeout(30000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return JSON.parse(await res.text())
}

// 清单 URL：直接使用配置的 adapterApi / pluginApi（协议：清单即该 URL）
function listUrl(api) {
  return api
}
// 下载基址：api 含 .json 时去掉后缀
function baseOf(api) {
  return api.endsWith(".json") ? api.slice(0, -5) : api
}

async function fetchAdapterList() {
  const base = optionalApiField("adapterApi")
  if (!base) throw new Error("未配置适配器源")
  const list = await fetchJson(listUrl(base))
  if (!Array.isArray(list)) throw new Error("社区返回的不是适配器清单")
  return list
}

async function fetchPluginList() {
  const base = optionalApiField("pluginApi")
  if (!base) throw new Error("未配置插件源")
  const list = await fetchJson(listUrl(base))
  if (!Array.isArray(list)) throw new Error("社区返回的不是插件清单")
  return list
}

//
// 运行框架
//
function cmdRun() {
  // 发布包只有 src/index.js，源码开发态才是 src/index.ts。
  // 不能固定跑 index.ts，否则 release 上 van run 会直接 ERR_MODULE_NOT_FOUND。
  const entryFile = existsSync(join(SRC_DIR, "index.ts")) ? "src/index.ts" : "src/index.js"
  const entryPath = join(ROOT, entryFile)
  if (!existsSync(entryPath)) {
    console.error(cRed(`找不到入口文件 ${entryFile}，请确认 src/ 目录完整。`))
    process.exit(1)
  }

  // 适配器/插件可能是 .ts 源码，发布包用 tsx 加载；没有 tsx 时退回纯 node（.js 内核仍可跑，.ts 适配器会被跳过）。
  let tsxCli = null
  try {
    tsxCli = require.resolve("tsx/cli")
  } catch {
    tsxCli = null
  }
  if (entryFile.endsWith(".ts") && !tsxCli) {
    console.error(cRed("当前是 TypeScript 源码入口，但未安装 tsx。"))
    console.error(cDim("请先执行: npm install"))
    process.exit(1)
  }

  console.log(cCyan("VanBot.Core 启动中..."))
  console.log(cDim(tsxCli ? `  使用 tsx 运行 ${entryFile}\n` : `  使用 node 运行 ${entryFile}（未安装 tsx，.ts 适配器会被跳过）\n`))
  const args = tsxCli ? [tsxCli, entryFile] : [entryFile]
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    stdio: "inherit",
  })
  child.on("exit", (code) => {
    process.exit(code ?? 0)
  })
}

//
// 适配器列表
//
async function cmdAdapterList() {
  const installed = new Set(installedAdapters())
  console.log(cBold("\nVanBot.Core 适配器列表\n"))
  let rows = []
  let err = ""
  try {
    rows = (await fetchAdapterList()).map((a, i) => {
      const has = installed.has(a.name)
      const mark = has ? cGreen("● 已安装") : cDim("○ 未安装")
      const deps = a.dependencies?.length ? cDim(" deps:" + a.dependencies.join(",")) : ""
      return `  ${String(i + 1).padEnd(3)} ${cCyan(a.name.padEnd(16))} ${mark}  ${cDim(a.description || "")}${deps}`
    })
  } catch (e) {
    err = cDim("  (社区源不可达: " + e.message + ")")
  }
  console.log(rows.length ? rows.join("\n") : cDim("  （社区清单为空或不可达）"))
  if (err) console.log(err)
  const localOnly = [...installed].filter((n) => !rows.some((r) => r.includes(` ${n.padEnd(16)} `)))
  if (localOnly.length) console.log("\n" + cDim("  本机已装但不在社区: " + localOnly.join(", ")))
  console.log(cDim("\n安装: van adapter install <名称|序号>   详情: van adapter info <名称>"))
  console.log(cDim("社区源: " + (optionalApiField("adapterApi") || "未配置")))
}

//
// 适配器安装
//
async function cmdAdapterInstall(nameArg) {
  const installed = new Set(installedAdapters())
  let list
  try {
    list = await fetchAdapterList()
  } catch (e) {
    console.error(cRed(`社区源不可达: ${e.message}`))
    console.error(cDim(`  请检查 config.json 的 adapterApi 配置。`))
    process.exit(1)
  }
  const pick = (l) => (/^\d+$/.test(nameArg) ? l[parseInt(nameArg, 10) - 1] : l.find((a) => a.name === nameArg))
  const target = pick(list)
  if (!target) {
    console.error(cRed(`未找到适配器 "${nameArg}"，请先运行 van adapter list 查看`))
    process.exit(1)
  }
  if (installed.has(target.name)) {
    console.log(cYellow(`适配器 ${target.name} 已安装（${ADAPTER_LABEL}/${target.name}/）`))
    return
  }
  if (!isSafeName(target.name)) {
    console.error(cRed(`社区清单中的适配器名称非法: ${String(target.name).slice(0, 80)}`))
    process.exit(1)
  }
  const base = baseOf(adapterApi())
  const dest = safeJoin(ADAPTER_DIR, target.name)
  if (!dest) {
    console.error(cRed(`非法安装路径: ${String(target.name).slice(0, 80)}`))
    process.exit(1)
  }
  const files = Array.isArray(target.files) ? target.files : []
  if (files.length === 0) {
    console.error(cRed(`适配器 ${target.name} 的清单缺少 files`))
    process.exit(1)
  }
  console.log(cCyan(`正在从社区安装适配器 ${target.name} ...`))
  const downloaded = []
  for (const item of files) {
    const rel = typeof item === "string" ? item : ""
    const targetPath = safeJoin(dest, rel)
    if (!targetPath) {
      console.error(cRed(`  [安全] 拒绝非法文件路径: ${String(rel).slice(0, 120)}`))
      rmSync(dest, { recursive: true, force: true })
      process.exit(1)
    }
    const url = `${base}/${target.name}/${rel.split("/").map(encodeURIComponent).join("/")}`
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "VanBot.Core-CLI" },
        signal: AbortSignal.timeout(30000),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const text = await res.text()
      if (text.trimStart().startsWith("<!DOCTYPE") && !/\.html?$/i.test(rel)) throw new Error("社区源返回了 HTML 页面")
      downloaded.push({ rel, text })
      console.log(cGreen(`  [OK] ${rel}`))
    } catch (e) {
      console.error(cRed(`  [失败] ${rel}: ${e.message}`))
      rmSync(dest, { recursive: true, force: true })
      process.exit(1)
    }
  }
  const entry = downloaded.find((f) => f.rel === "client.ts") ?? downloaded[0]
  const report = quickScan(entry?.text ?? "")
  if (!(await confirmInstall("适配器", target.name, report))) {
    console.log(cDim("已取消安装"))
    return
  }
  mkdirSync(dest, { recursive: true })
  for (const f of downloaded) {
    const targetPath = safeJoin(dest, f.rel)
    if (!targetPath) continue
    mkdirSync(dirname(targetPath), { recursive: true })
    writeFileSync(targetPath, f.text, "utf8")
  }
  const ok = downloaded.length
  // 依赖优先取社区清单；社区未声明时回退读适配器自带 package.json
  let deps = filterSafeDeps(target.dependencies)
  if (!deps.length) {
    const localManifest = join(dest, "package.json")
    if (existsSync(localManifest)) {
      try {
        deps = filterSafeDeps(Object.keys(JSON.parse(readFileSync(localManifest, "utf8")).dependencies || {}))
      } catch {
        // 清单损坏时忽略，按无依赖处理
      }
    }
  }
  if (deps.length) {
    console.log(cCyan(`安装依赖: ${deps.join(", ")} ...`))
    try {
      execSync(`npm install ${deps.join(" ")} --no-audit --no-fund`, { cwd: ROOT, stdio: "inherit" })
      console.log(cGreen("依赖安装完成"))
    } catch (e) {
      console.error(cRed(`依赖安装失败: ${e.message}`))
    }
  }
  if (ok) {
    console.log(cGreen(`适配器 ${target.name} 已安装到 ${ADAPTER_LABEL}/${target.name}/`))
    console.log(cDim("   修改 config.json 添加对应 bot 配置后重启即可生效。"))
  } else {
    console.error(cRed(`适配器 ${target.name} 文件均下载失败，请检查网络或社区源`))
  }
}

//
// 移除本地适配器目录
//
async function cmdAdapterRemove(nameArg) {
  if (!isSafeName(nameArg)) {
    console.error(cRed(`非法适配器名称: ${String(nameArg).slice(0, 80)}`))
    process.exit(1)
  }
  const dest = safeJoin(ADAPTER_DIR, nameArg)
  if (!dest) {
    console.error(cRed(`非法安装路径: ${String(nameArg).slice(0, 80)}`))
    process.exit(1)
  }
  if (!existsSync(dest)) {
    console.error(cRed(`适配器 ${nameArg} 不存在（${dest}）`))
    process.exit(1)
  }
  const ans = await ask(`确认删除适配器 ${nameArg}（目录: ${dest}）？(y/N): `)
  if (ans !== "y" && ans !== "Y") {
    console.log(cDim("已取消删除"))
    return
  }
  rmSync(dest, { recursive: true, force: true })
  console.log(cGreen(`已移除适配器 ${nameArg}（目录: ${dest}）`))
  console.log(cDim("   若 config.json 中仍引用该 type，重启后对应 bot 会提示未安装。"))
}

//
// 适配器详情
//
async function cmdAdapterInfo(nameArg) {
  if (!isSafeName(nameArg)) {
    console.error(cRed(`非法适配器名称: ${String(nameArg).slice(0, 80)}`))
    process.exit(1)
  }
  const dest = safeJoin(ADAPTER_DIR, nameArg)
  if (!dest) {
    console.error(cRed(`非法安装路径: ${String(nameArg).slice(0, 80)}`))
    process.exit(1)
  }
  const installed = existsSync(dest)
  const files = installed
    ? readdirSync(dest, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name)
    : []
  console.log(cBold("\n适配器详情\n"))
  console.log(`  名称:       ${cCyan(nameArg)}`)
  console.log(`  状态:       ${installed ? cGreen("● 已安装") : cDim("○ 未安装")}`)
  console.log(`  本地路径:   ${dest}`)
  try {
    const item = (await fetchAdapterList()).find((a) => a.name === nameArg)
    if (item) {
      console.log(`  描述:       ${item.description ?? ""}`)
      console.log(`  版本:       ${item.version ?? "-"}`)
      console.log(`  依赖:       ${item.dependencies?.length ? item.dependencies.join(", ") : "无"}`)
      const remoteFiles = Array.isArray(item.files) ? item.files : []
      console.log(`  下载文件:   ${remoteFiles.length ? remoteFiles.join(", ") : "-"}`)
    }
  } catch (e) {
    console.log(`  描述:       ${cDim("（社区不可达: " + e.message + "）")}`)
  }
  // 本地已安装：读适配器自带 package.json，展示其声明依赖
  const localManifestPath = join(dest, "package.json")
  if (installed && existsSync(localManifestPath)) {
    try {
      const m = JSON.parse(readFileSync(localManifestPath, "utf8"))
      const names = Object.keys(m.dependencies || {})
      if (names.length) console.log(`  本地依赖:   ${names.join(", ")}`)
    } catch {
      // 清单损坏忽略
    }
  }
  if (files.length) console.log(`  本地文件:   ${files.join(", ")}`)
  console.log("")
  console.log(cDim(`  社区源: ${adapterApi()}`))
  console.log(cDim("  安装: van adapter install <名称|序号>"))
  console.log("")
}

//
// 插件列表
//
async function cmdPluginList() {
  const installed = new Set(installedPlugins())
  console.log(cBold("\nVanBot.Core 插件列表\n"))
  let rows = []
  let err = ""
  try {
    rows = (await fetchPluginList()).map((p, i) => {
      const has = installed.has(p.name)
      const mark = has ? cGreen("● 已安装") : cDim("○ 未安装")
      const extra = p.author ? `  ${cDim("by " + p.author)}` : ""
      return `  ${String(i + 1).padEnd(3)} ${cCyan(p.name.padEnd(16))} ${mark}  ${cDim(p.description || "")}${extra}`
    })
  } catch (e) {
    err = cDim("  (社区源不可达: " + e.message + ")")
  }
  console.log(rows.length ? rows.join("\n") : cDim("  （社区清单为空或不可达）"))
  if (err) console.log(err)
  const localOnly = [...installed].filter((n) => !rows.some((r) => r.includes(` ${n.padEnd(16)} `)))
  if (localOnly.length) console.log("\n" + cDim("  本机已装但不在社区: " + localOnly.join(", ")))
  console.log(cDim("\n安装: van plugin install <名称|序号>   详情: van plugin info <名称>"))
  console.log(cDim("社区源: " + (optionalApiField("pluginApi") || "未配置")))
}

//
// 插件安装（source 内嵌于清单，写入 desktop/plugins/ts/<name>.ts）
//
async function cmdPluginInstall(nameArg) {
  const installed = new Set(installedPlugins())
  let list
  try {
    list = await fetchPluginList()
  } catch (e) {
    console.error(cRed(`社区源不可达: ${e.message}`))
    console.error(cDim(`  请检查 config.json 的 pluginApi 配置。`))
    process.exit(1)
  }
  const pick = (l) => (/^\d+$/.test(nameArg) ? l[parseInt(nameArg, 10) - 1] : l.find((p) => p.name === nameArg))
  const target = pick(list)
  if (!target) {
    console.error(cRed(`未找到插件 "${nameArg}"，请先运行 van plugin list 查看`))
    process.exit(1)
  }
  if (installed.has(target.name)) {
    console.log(cYellow(`插件 ${target.name} 已安装（plugins/ts/${target.name}.ts）`))
    return
  }
  if (!isSafeName(target.name)) {
    console.error(cRed(`社区清单中的插件名称非法: ${String(target.name).slice(0, 80)}`))
    process.exit(1)
  }
  const files = Array.isArray(target.files) ? target.files : []
  if (files.length === 0) {
    console.error(cRed(`插件 ${target.name} 缺少 files`))
    process.exit(1)
  }
  const mainRel = files.find((f) => f === `${target.name}.ts`)
    ?? files.find((f) => typeof f === "string" && f.endsWith(".ts"))
    ?? files[0]
  const base = baseOf(pluginApi())
  const downloaded = []
  for (const rel of files) {
    const relPath = typeof rel === "string" ? rel : ""
    const targetPath = safeJoin(PLUGIN_DIR, relPath)
    if (!targetPath) {
      console.error(cRed(`插件文件路径非法: ${String(relPath).slice(0, 120)}`))
      process.exit(1)
    }
    try {
      const res = await fetch(`${base}/${target.name}/${relPath.split("/").map(encodeURIComponent).join("/")}`, {
        headers: { "User-Agent": "VanBot.Core-CLI" },
        signal: AbortSignal.timeout(30000),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const text = await res.text()
      if (text.trimStart().startsWith("<!DOCTYPE")) throw new Error("社区源返回了 HTML 页面")
      downloaded.push({ rel: relPath, text })
      console.log(cGreen(`  [OK] ${relPath}`))
    } catch (e) {
      console.error(cRed(`  [失败] ${relPath}: ${e.message}`))
      process.exit(1)
    }
  }
  const main = downloaded.find((f) => f.rel === mainRel) ?? downloaded[0]
  if (!(await confirmInstall("插件", target.name, quickScan(main.text)))) {
    console.log(cDim("已取消安装"))
    return
  }
  const extras = downloaded.filter((f) => f !== main)
  if (!existsSync(PLUGIN_DIR)) mkdirSync(PLUGIN_DIR, { recursive: true })
  const dest = safeJoin(PLUGIN_DIR, target.name + ".ts")
  if (!dest) {
    console.error(cRed(`非法安装路径: ${String(target.name).slice(0, 80)}`))
    process.exit(1)
  }
  writeFileSync(dest, main.text, "utf8")
  for (const extra of extras) {
    const targetPath = safeJoin(PLUGIN_DIR, extra.rel)
    if (!targetPath) continue
    mkdirSync(dirname(targetPath), { recursive: true })
    writeFileSync(targetPath, extra.text, "utf8")
  }
  console.log(cGreen(`插件 ${target.name} v${target.version || "-"} 已安装到 plugins/ts/${target.name}.ts`))
  console.log(cDim("   在 config.json 的 plugins 中添加启用配置后生效，例如:"))
  console.log(cDim(`   "plugins": { "${target.name}": { "enable": true } }`))
  console.log(cDim("   框架已开启热重载时，保存 config.json 后自动加载。"))
}

//
// 移除本地插件
//
async function cmdPluginRemove(nameArg) {
  if (!isSafeName(nameArg)) {
    console.error(cRed(`非法插件名称: ${String(nameArg).slice(0, 80)}`))
    process.exit(1)
  }
  const dest = safeJoin(PLUGIN_DIR, nameArg + ".ts")
  if (!dest) {
    console.error(cRed(`非法安装路径: ${String(nameArg).slice(0, 80)}`))
    process.exit(1)
  }
  if (!existsSync(dest)) {
    console.error(cRed(`插件 ${nameArg} 不存在（${dest}）`))
    process.exit(1)
  }
  const ans = await ask(`确认删除插件 ${nameArg}（文件: ${dest}）？(y/N): `)
  if (ans !== "y" && ans !== "Y") {
    console.log(cDim("已取消删除"))
    return
  }
  rmSync(dest, { force: true })
  console.log(cGreen(`已移除插件 ${nameArg}（文件: ${dest}）`))
  console.log(cDim("   若 config.json 的 plugins 中仍引用该插件名，重启后会自动跳过。"))
}

//
// 插件详情
//
async function cmdPluginInfo(nameArg) {
  if (!isSafeName(nameArg)) {
    console.error(cRed(`非法插件名称: ${String(nameArg).slice(0, 80)}`))
    process.exit(1)
  }
  const dest = safeJoin(PLUGIN_DIR, nameArg + ".ts")
  if (!dest) {
    console.error(cRed(`非法安装路径: ${String(nameArg).slice(0, 80)}`))
    process.exit(1)
  }
  const installed = existsSync(dest)
  console.log(cBold("\n插件详情\n"))
  console.log(`  名称:       ${cCyan(nameArg)}`)
  console.log(`  状态:       ${installed ? cGreen("● 已安装") : cDim("○ 未安装")}`)
  console.log(`  本地路径:   ${dest}`)
  try {
    const item = (await fetchPluginList()).find((p) => p.name === nameArg)
    if (item) {
      console.log(`  描述:       ${item.description ?? ""}`)
      console.log(`  版本:       ${item.version ?? "-"}`)
      if (item.author) console.log(`  作者:       ${item.author}`)
      if (item.license) console.log(`  协议:       ${item.license}`)
      if (item.tags?.length) console.log(`  标签:       ${item.tags.join(", ")}`)
      if (item.homepage) console.log(`  主页:       ${item.homepage}`)
      if (item.apis?.length) console.log(`  声明 API:   ${item.apis.join(", ")}`)
      if (item.files?.length) console.log(`  文件:       ${item.files.join(", ")}`)
    }
  } catch (e) {
    console.log(`  描述:       ${cDim("（社区不可达: " + e.message + "）")}`)
  }
  console.log("")
  console.log(cDim(`  社区源: ${pluginApi()}`))
  console.log(cDim("  安装: van plugin install <名称|序号>"))
  console.log("")
}

//
// 交互式主菜单
//
function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  return new Promise((resolve) => rl.question(question, (ans) => {
    rl.close()
    resolve(ans.trim())
  }))
}

async function cmdMenu() {
  console.log(cBold("\nVanBot.Core 控制台\n"))
  console.log("  1. " + cCyan("运行框架") + cDim("（van run）"))
  console.log("  2. " + cCyan("查看适配器列表") + cDim("（van adapter list）"))
  console.log("  3. " + cCyan("查看适配器详情") + cDim("（van adapter info <名称>）"))
  console.log("  4. " + cCyan("安装适配器") + cDim("（van adapter install <名称|序号>）"))
  console.log("  5. " + cCyan("移除适配器") + cDim("（van adapter remove <名称>）"))
  console.log("  6. " + cCyan("查看插件列表") + cDim("（van plugin list）"))
  console.log("  7. " + cCyan("安装插件") + cDim("（van plugin install <名称|序号>）"))
  console.log("  8. " + cCyan("移除插件") + cDim("（van plugin remove <名称>）"))
  console.log("  9. " + cCyan("查看帮助") + cDim("（van -h）"))
  console.log("  10. " + cCyan("查看版本") + cDim("（van -v）"))
  console.log("  11. " + cCyan("退出"))
  console.log("")
  const ans = await ask("请选择操作 (1-11): ")
  if (ans === "1") return cmdRun()
  if (ans === "2") { await cmdAdapterList(); return cmdMenu() }
  if (ans === "3") { await cmdAdapterInfo(await ask("请输入适配器名称: ")); return cmdMenu() }
  if (ans === "4") { await cmdAdapterInstall(await ask("请输入要安装的适配器名称或序号: ")); return cmdMenu() }
  if (ans === "5") { await cmdAdapterRemove(await ask("请输入要移除的适配器名称: ")); return cmdMenu() }
  if (ans === "6") { await cmdPluginList(); return cmdMenu() }
  if (ans === "7") { await cmdPluginInstall(await ask("请输入要安装的插件名称或序号: ")); return cmdMenu() }
  if (ans === "8") { await cmdPluginRemove(await ask("请输入要移除的插件名称: ")); return cmdMenu() }
  if (ans === "9") { showHelp(); return cmdMenu() }
  if (ans === "10") { console.log(pkg.version); return cmdMenu() }
  console.log("已退出")
}

function showHelp() {
  console.log(`
${cBold("VanBot.Core CLI")} ${pkg.version} —— 多平台机器人框架

${cBold("用法:")}
  ${cCyan("van run")}                  运行框架（等价 npm run dev）
  ${cCyan("van")}                      进入交互式主菜单（大目录）
  ${cCyan("van adapter list")}         列出已安装 / 社区可安装的适配器
  ${cCyan("van adapter info <名称>")}   查看适配器详情
  ${cCyan("van adapter install <名称|序号>")}   从社区安装适配器（自动装依赖）
  ${cCyan("van adapter remove <名称>")}         移除本地适配器目录
  ${cCyan("van plugin list")}          列出已安装 / 社区可安装的插件
  ${cCyan("van plugin info <名称>")}    查看插件详情
  ${cCyan("van plugin install <名称|序号>")}    从社区安装插件
  ${cCyan("van plugin remove <名称>")}          移除本地插件
  ${cCyan("van exec <脚本> [参数…]")}  执行适配器自带的脚本（动作按钮就是这么跑的）
  ${cCyan("van -h / --help")}          查看帮助
  ${cCyan("van -v / --version")}       查看版本

${cBold("社区源配置:")}
  在 config.json 顶层设置（清单 URL，不含 .json 时自动补全）:
  ${cCyan('"adapterApi": "https://你的镜像/market/adapters.json"')}
  ${cCyan('"pluginApi": "https://你的镜像/market/plugins.json"')}

${cBold("示例:")}
  van run                          # 启动机器人
  van adapter install minecraft    # 安装 Minecraft 适配器
  van plugin install <插件名>      # 安装插件
`)
}

/**
 * 通用动作入口：跑某个脚本（适配器可以把自己要执行的东西声明成按钮）。
 *   van exec <相对 app 根目录的脚本> [参数…]
 * 框架本身不认识任何具体适配器的逻辑，只负责按脚本路径调用。
 */
async function cmdExec(argv) {
  if (!argv.length) {
    console.error(cRed("用法: van exec <脚本路径> [参数…]"))
    process.exit(2)
  }
  const { pathToFileURL } = await import("node:url")
  const target = resolve(ROOT, argv[0])
  if (!existsSync(target)) {
    console.error(cRed("脚本不存在: " + target))
    process.exit(2)
  }
  // .ts 脚本得靠 tsx 加载：WebUI 点按钮时框架本来就用 tsx 启动，
  // 命令行直接 `node bin/van.mjs exec xxx.ts` 时这里自动补一次，Linux / Termux 一致。
  if (/\.(ts|tsx|mts)$/i.test(target) && !process.env.__VAN_TSX__) {
    let tsxCli = null
    try {
      tsxCli = require.resolve("tsx/cli")
    } catch {
      tsxCli = null
    }
    if (tsxCli) {
      const { spawnSync } = await import("node:child_process")
      const r = spawnSync(process.execPath, [tsxCli, process.argv[1], "exec", ...argv], {
        stdio: "inherit",
        cwd: ROOT,
        env: { ...process.env, __VAN_TSX__: "1" },
      })
      process.exit(typeof r.status === "number" ? r.status : 1)
    }
    console.error(cRed("这个脚本是 TypeScript，但没找到 tsx。请先 npm install"))
    process.exit(2)
  }
  const mod = await import(pathToFileURL(target).href)
  const fn = typeof mod.default === "function" ? mod.default : mod.main
  if (typeof fn !== "function") {
    console.error(cRed("脚本没有导出 default/main 函数: " + target))
    process.exit(2)
  }
  const code = await fn(argv.slice(1))
  if (typeof code === "number" && code !== 0) process.exit(code)
}
async function main() {
  const args = process.argv.slice(2)
  const first = args[0]

  if (first === "-h" || first === "--help" || first === "help") {
    showHelp()
    return
  }
  if (first === "-v" || first === "--version" || first === "version") {
    console.log(pkg.version)
    return
  }
  if (first === "run") {
    cmdRun()
    return
  }
  if (first === "exec") {
    return await cmdExec(args.slice(1))
  }
  if (first === "adapter") {
    const sub = args[1]
    if (sub === "list") return await cmdAdapterList()
    if (sub === "install") {
      if (!args[2]) { console.error(cRed("用法: van adapter install <名称|序号>")); process.exit(1) }
      return await cmdAdapterInstall(args[2])
    }
    if (sub === "remove") {
      if (!args[2]) { console.error(cRed("用法: van adapter remove <名称>")); process.exit(1) }
      return await cmdAdapterRemove(args[2])
    }
    if (sub === "info") {
      if (!args[2]) { console.error(cRed("用法: van adapter info <名称>")); process.exit(1) }
      return await cmdAdapterInfo(args[2])
    }
    console.error(cRed(`未知子命令: ${sub ?? ""}`))
    showHelp()
    return
  }
  if (first === "plugin") {
    const sub = args[1]
    if (sub === "list") return await cmdPluginList()
    if (sub === "install") {
      if (!args[2]) { console.error(cRed("用法: van plugin install <名称|序号>")); process.exit(1) }
      return await cmdPluginInstall(args[2])
    }
    if (sub === "remove") {
      if (!args[2]) { console.error(cRed("用法: van plugin remove <名称>")); process.exit(1) }
      return await cmdPluginRemove(args[2])
    }
    if (sub === "info") {
      if (!args[2]) { console.error(cRed("用法: van plugin info <名称>")); process.exit(1) }
      return await cmdPluginInfo(args[2])
    }
    console.error(cRed(`未知子命令: ${sub ?? ""}`))
    showHelp()
    return
  }
  if (first) {
    console.error(cRed(`未知命令: ${first}`))
    showHelp()
    return
  }
  await cmdMenu()
}

main().catch((e) => {
  console.error(cRed("CLI 错误:"), e)
  process.exit(1)
})
