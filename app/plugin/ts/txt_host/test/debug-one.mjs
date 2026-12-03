// 单条消息调试：node test/debug-one.mjs <词库.txt> "禁言@小明 5"
// 打印命中的段、执行过的行号、变量快照、回复与异常
import path from "node:path"
import fs from "node:fs"
import { fileURLToPath } from "node:url"
import { loadLexiconFile, matchTrigger } from "../lib/parser.js"
import { handleMessage } from "../lib/vm.js"
import { LexiconStore } from "../lib/store.js"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const appRoot = path.resolve(HERE, "../../../..")
const lexPathArg = process.argv[2]
if (!lexPathArg) {
  console.error("用法: node test/debug-one.mjs <词库.txt> [消息]")
  process.exit(1)
}
const lex = loadLexiconFile(path.resolve(lexPathArg))
const store = new LexiconStore(path.join(appRoot, lex.name), lex.name)

const raw = process.argv[3] ?? "禁言@小明 5"
const segments = []
const atRe = /@(\S+?)(?=\s|$)/gu
let rest = raw
let m
const parts = []
let last = 0
for (const at of raw.matchAll(/@([^\s]+)/gu)) {
  if (at.index > last) parts.push({ type: "text", data: { text: raw.slice(last, at.index) } })
  parts.push({ type: "at", data: { qq: at[1] === "小明" ? "20002" : "20003", name: at[1] } })
  last = at.index + at[0].length
}
if (last < raw.length) parts.push({ type: "text", data: { text: raw.slice(last) } })
for (const p of parts.length ? parts : [{ type: "text", data: { text: raw } }]) segments.push(p)

const text = segments.map((s) => (s.type === "text" ? s.data.text : `@${s.data.name}`)).join("")
const replies = []
const ats = segments.filter((s) => s.type === "at")

const event = {
  postType: "group_message",
  botId: "test-bot",
  selfId: "3889000001",
  userId: "10001",
  groupId: "900001",
  message: segments,
  raw: { sender: { nickname: "主人" }, message_id: "msg-1" },
  capabilities: { text: true, image: true, canMuteMember: true, canKickMember: true },
}

const env = {
  lex,
  store,
  io: {
    async send(s) {
      replies.push(s)
    },
    async sendTo() {},
    async api(action, params) {
      // 权限类查询按角色返回：机器人是群主、主人是管理员（模拟真实群）
      if (action === "get_group_member_info") {
        const u = String(params?.user_id ?? "")
        const role = u === "3889000001" ? "owner" : u === "10001" ? "admin" : "member"
        return { role, data: { role } }
      }
      return { ok: true }
    },
    groups: () => ["900001"],
    members: async () => [
      { Uin: "3889000001", Nick: "群主", Role: "owner" },
      { Uin: "10001", Nick: "主人", Role: "admin" },
      { Uin: "20002", Nick: "小明", Role: "member" },
    ],
  },
  builtins: {
    QQ: "10001",
    昵称: "主人",
    群号: "900001",
    Account: "3889000001",
    Robot: "3889000001",
    MsgId: "msg-1",
    消息来源: "群聊消息",
    AtUin: ats[0]?.data.qq ?? "",
    AtName: ats[0]?.data.name ?? "",
    主人: "10001",
    群主QQ: "",
    引擎目录: store.root,
    AtUins: ats.map((a) => a.data.qq),
    AtNames: ats.map((a) => a.data.name),
  },
  masters: ["10001"],
  caps: event.capabilities,
  text,
  segments,
  event,
  args: [text],
  trace: true,
}
ats.forEach((a, i) => {
  env.builtins[`AtUin${i}`] = a.data.qq
  env.builtins[`AtName${i}`] = a.data.name
})

const hit = matchTrigger(lex, text)
console.log(`消息：「${text}」`)
console.log(`触发词命中：${hit ? `${hit.sec.name}（第 ${hit.sec.line} 行，括号=${JSON.stringify(hit.captures)}）` : "无"}`)

const report = await handleMessage(lex, env)
console.log("执行行号：", report.trace.join(" → "))
console.log("未实现命令：", report.missing.map((m) => `${m.name}×${m.count}`).join(" ") || "无")
console.log("错误：", report.errors.join("；") || "无")
console.log("找不到的段：", report.unmatched.join("、") || "无")
console.log("回复：", replies.length ? replies.map((r) => r.map((s) => (s.type === "text" ? s.data.text : `[${s.type}]`)).join("")).join(" ⏎ ") : "无")
