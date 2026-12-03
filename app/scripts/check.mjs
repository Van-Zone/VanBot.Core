#!/usr/bin/env node
// 语法自检：对 src / bin / plugin 下的 JS 做 node --check，对 JSON 做 JSON.parse。
// 用法：node scripts/check.mjs
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, extname, relative, resolve } from "node:path"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))
const SCAN = ["src", "bin", "plugin", "scripts"]
const SKIP = new Set(["node_modules", "data", ".git"])

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) yield* walk(full)
    else yield full
  }
}

let js = 0
let json = 0
const failed = []

for (const top of SCAN) {
  const dir = join(ROOT, top)
  let entries
  try {
    entries = [...walk(dir)]
  } catch {
    continue
  }
  for (const file of entries) {
    const ext = extname(file)
    if (ext === ".js" || ext === ".mjs") {
      js++
      try {
        execFileSync(process.execPath, ["--check", file], { stdio: "pipe" })
      } catch (e) {
        failed.push(`${relative(ROOT, file)}\n${String(e.stderr || e.message).split("\n").slice(0, 4).join("\n")}`)
      }
    } else if (ext === ".json") {
      json++
      try {
        JSON.parse(readFileSync(file, "utf8"))
      } catch (e) {
        failed.push(`${relative(ROOT, file)}\n${e.message}`)
      }
    }
  }
}

console.log(`检查 JS ${js} 个、JSON ${json} 个`)
if (failed.length) {
  console.error(`\n${failed.length} 个文件有问题：\n`)
  for (const item of failed) console.error(item + "\n")
  process.exit(1)
}
console.log("全部通过")
