// 离线模拟器：不连 QQ、不启框架，直接把词库跑一遍
// 用法：node plugin/ts/txt_host/test/simulate.mjs [词库.txt]
// 覆盖：开关机 / 菜单 / 签到 / 银行 / 违禁词 / 黑名单 / 禁言 / 打劫 / 今日老婆 / 装备
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { loadLexiconFile } from "../lib/parser.js"
import { handleMessage } from "../lib/vm.js"
import { LexiconStore } from "../lib/store.js"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const appRoot = path.resolve(HERE, "../../../..")
const lexFile = process.argv[2] ? path.resolve(process.argv[2]) : ""
if (!lexFile) {
  console.error("用法: node test/simulate.mjs <词库.txt>")
  process.exit(1)
}

const GROUP = "900001"
const MASTER = "10001"
const BOT = "3889000001"
const MEMBERS = [
  { Uin: BOT, Nick: "群主", Role: "owner" },
  { Uin: MASTER, Nick: "主人", Role: "admin" },
  { Uin: "20002", Nick: "小明", Role: "member" },
  { Uin: "20003", Nick: "小红", Role: "member" },
]

if (!fs.existsSync(lexFile)) {
  console.error(`找不到词库：${lexFile}`)
  process.exit(1)
}

const lex = loadLexiconFile(lexFile)
const store = new LexiconStore(path.join(appRoot, lex.name), lex.name)

console.log("=".repeat(72))
console.log(`词库：${lex.name}（${lex.lineCount} 行，${lex.sections.length} 段）`)
console.log(`  触发词段 ${lex.triggers.length}｜事件段 ${lex.events.size}｜内部段 ${lex.internal.size}｜总处理 ${lex.total ? "有" : "无"}`)
if (lex.warnings.length) {
  const uniq = [...new Set(lex.warnings.map((w) => (w.split("：")[1] ?? w).trim()))]
  console.log(`  解析提醒 ${lex.warnings.length} 条（去重后 ${uniq.length} 类）：${uniq.slice(0, 4).join("；")}`)
}
console.log("=".repeat(72))

const segText = (segs) =>
  segs
    .map((s) => {
      if (s.type === "text") return s.data.text
      if (s.type === "image") return `[图片 ${String(s.data.file).slice(0, 40)}]`
      if (s.type === "at") return s.data.qq === "all" ? "[@全体]" : `[@${s.data.qq}]`
      return `[${s.type}]`
    })
    .join("")

// 事件文本：和宿主 describeEvent 一致（at 段渲染成 @昵称）
function messageText(segs) {
  let t = ""
  for (const s of segs) {
    if (s.type === "text") t += s.data.text
    else if (s.type === "at") t += `@${s.data.name ?? s.data.qq}`
  }
  return t
}

const calls = []

// 可复现的随机数：模拟器里 $随机数 用它，同一个种子跑出同一个结果
function seededRandom(seed) {
  let s = (seed >>> 0) || 1
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

function makeEnv(segs, qq, nickname, seed = 20261202) {
  const replies = []
  const event = {
    postType: "group_message",
    botId: "test-bot",
    selfId: BOT,
    userId: qq,
    groupId: GROUP,
    message: segs,
    raw: { sender: { nickname, card: "" }, message_id: "msg-1" },
    capabilities: { text: true, image: true, canMuteMember: true, canKickMember: true, isGroupAdmin: true },
  }
  const text = messageText(segs)
  const io = {
    async send(s) {
      replies.push(s)
    },
    async sendTo(scene, target, s) {
      calls.push({ action: `sendTo:${scene}:${target}`, params: segText(s).slice(0, 60) })
    },
    async api(action, params) {
      calls.push({ action, params })
      if (action === "get_group_member_info") {
        const m = MEMBERS.find((x) => x.Uin === String(params.user_id))
        return { role: m?.Role ?? "member" }
      }
      if (action === "get_group_member_list") return MEMBERS
      return { ok: true }
    },
    groups: () => [GROUP],
    members: async () => MEMBERS,
  }
  const ats = segs.filter((s) => s.type === "at" && s.data.qq !== "all")
  const env = {
    lex,
    store,
    io,
    builtins: {
      QQ: qq,
      昵称: nickname,
      群号: GROUP,
      Account: BOT,
      Robot: BOT,
      MsgId: "msg-1",
      消息来源: "群聊消息",
      AtUin: ats[0]?.data.qq ?? "",
      AtName: ats[0]?.data.name ?? "",
      主人: MASTER,
      群主QQ: BOT,
      上线模式: "WebSocket",
      引擎目录: store.root,
      AtUins: ats.map((a) => a.data.qq),
      AtNames: ats.map((a) => a.data.name),
    },
    masters: [MASTER],
    random: seededRandom(seed),
    trace: true,
    caps: event.capabilities,
    text,
    segments: segs,
    event,
    args: [text],
  }
  ats.forEach((a, i) => {
    env.builtins[`AtUin${i}`] = a.data.qq
    env.builtins[`AtName${i}`] = a.data.name
  })
  return { env, replies }
}

const T = (text) => [{ type: "text", data: { text } }]
const AT = (qq, name) => ({ type: "at", data: { qq, name } })

const steps = [
  { label: "还没开机时发菜单", segs: T("菜单"), qq: MASTER, name: "主人" },
  { label: "开机", segs: T("开机"), qq: MASTER, name: "主人" },
  { label: "主菜单", segs: T("菜单"), qq: MASTER, name: "主人" },
  { label: "群管系统（正则触发）", segs: T("群管系统"), qq: MASTER, name: "主人" },
  { label: "小明签到", segs: T("签到"), qq: "20002", name: "小明" },
  { label: "小明重复签到", segs: T("签到"), qq: "20002", name: "小明" },
  { label: "主人签到", segs: T("签到"), qq: MASTER, name: "主人" },
  { label: "打劫@小明（双方需≥1000）", segs: [...T("打劫"), AT("20002", "小明")], qq: MASTER, name: "主人" },
  { label: "小明存款 500", segs: T("存款金币 500"), qq: "20002", name: "小明" },
  { label: "小明取款 100", segs: T("取款金币 100"), qq: "20002", name: "小明" },
  { label: "小明钱包", segs: T("钱包"), qq: "20002", name: "小明" },
  { label: "禁言@小明 5 分钟", segs: [...T("禁言"), AT("20002", "小明"), ...T(" 5")], qq: MASTER, name: "主人" },
  { label: "使用预设违禁词", segs: T("使用预设违禁词"), qq: MASTER, name: "主人" },
  { label: "查看违禁词", segs: T("查看违禁词"), qq: MASTER, name: "主人" },
  { label: "添加违禁词 测试词", segs: T("添加违禁词 测试词"), qq: MASTER, name: "主人" },
  { label: "拉黑名单@小红", segs: [...T("拉黑名单"), AT("20003", "小红")], qq: MASTER, name: "主人" },
  { label: "今日老婆", segs: T("今日老婆"), qq: "20002", name: "小明" },
  { label: "装备商城", segs: T("装备商城"), qq: "20002", name: "小明" },
  { label: "运行状态", segs: T("运行状态"), qq: MASTER, name: "主人" },
]

for (const s of steps) {
  const { env, replies } = makeEnv(s.segs, s.qq, s.name, s.seed)
  let report
  try {
    report = await handleMessage(lex, env)
  } catch (e) {
    console.log(`\n▶ ${s.label}  ✗ 抛异常：${e?.stack ?? e}`)
    continue
  }
  console.log(`\n▶ ${s.label}`)
  console.log(`  文本：${JSON.stringify(env.text)}`)
  if (!replies.length) {
    console.log("  （无回复）")
    if (report?.trace?.length) console.log(`  执行行号：${report.trace.join(" → ")}`)
  }
  for (const r of replies) console.log("  ← " + segText(r))
  if (report?.missing?.length) console.log(`  ! 未实现命令：${report.missing.map((m) => `$${m.name}×${m.count}`).join(" ")}`)
  if (report?.errors?.length) console.log(`  ! 错误：${report.errors.slice(0, 3).join("；")}`)
}

console.log("\n" + "=".repeat(72))
console.log("API 调用：")
for (const c of calls) console.log(`  ${c.action} ${JSON.stringify(c.params)}`)

console.log(`\n落盘的数据文件（app/${lex.name}/ 下）：`)
// 数据根是 app/<词库名>，直接把整棵树打出来就行
function walk(dir, depth = 0) {
  if (depth > 3 || !fs.existsSync(dir)) return
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    const st = fs.statSync(full)
    if (st.isDirectory()) {
      console.log("  ".repeat(depth + 1) + name + "/")
      walk(full, depth + 1)
    } else {
      const v = fs.readFileSync(full, "utf8").trim().replace(/\n/g, " | ")
      console.log("  ".repeat(depth + 1) + `${name}  =  ${v.slice(0, 90)}`)
    }
  }
}
walk(path.join(appRoot, lex.name))
console.log("=".repeat(72))
