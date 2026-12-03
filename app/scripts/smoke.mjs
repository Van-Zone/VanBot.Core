#!/usr/bin/env node
// 启动自检：用示例配置拉起框架，看到启动完成的日志就退出。
// 用法：node scripts/smoke.mjs
import { spawn } from "node:child_process"
import { copyFileSync, existsSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))
const CONFIG = join(ROOT, "config.json")
const EXAMPLE = join(ROOT, "config.example.json")
const DATA = join(ROOT, "data")
const createdConfig = !existsSync(CONFIG)
const createdData = !existsSync(DATA)

if (createdConfig) copyFileSync(EXAMPLE, CONFIG)

const tsx = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs")
const args = existsSync(tsx) ? [tsx, "src/index.js"] : ["src/index.js"]
const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] })

let output = ""
let done = false
let timer

function finish(ok, reason) {
  if (done) return
  done = true
  clearTimeout(timer)
  child.kill()
  setTimeout(() => {
    if (createdConfig) rmSync(CONFIG, { force: true })
    if (createdData) rmSync(DATA, { recursive: true, force: true })
    console.log(output.trim())
    console.log(ok ? "\n启动自检通过" : `\n启动自检失败：${reason}`)
    process.exit(ok ? 0 : 1)
  }, 800)
}

function collect(chunk) {
  output += chunk.toString()
  if (output.includes("启动完成")) finish(true, "")
}

child.stdout.on("data", collect)
child.stderr.on("data", collect)
child.on("exit", (code) => finish(false, `进程提前退出，code=${code}`))

timer = setTimeout(() => finish(false, "30 秒内没有看到启动完成的日志"), 30000)