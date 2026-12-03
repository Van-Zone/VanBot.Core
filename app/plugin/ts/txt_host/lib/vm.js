// 词库虚拟机：执行解析后的段，内置 61 个 $命令 里的常用部分
//
// 和手机框架保持一致的几个关键语义（从手机端词库的实际行为归纳）：
// - 普通文本行 = 往输出缓冲里追加，不发；段结束/遇到 $发送$ 才发；
// - 情 只是一个普通变量，$回调 回复模式$ 用模板把它包起来发送；
// - ±img=URL± / ±at=QQ± 是发送层的标记（$图片 会产出前者）；
// - $中断 = 中止整个事件处理（连输出一起丢掉），$返回 = 只结束当前段；
// - $跳转 N 按「原文行号」算，$调用 可带前导毫秒数（$调用 3000 结果$ = 等 3 秒再调）。
import { findSectionByName, matchTrigger } from "./parser.js"
import os from "node:os"
import fs from "node:fs"

const MAX_STEPS = 4000
const MAX_DEPTH = 12
const MAX_SLEEP_TOTAL = 30_000

export function createWorld(lex, env) {
  return {
    lex,
    env,
    store: env.store,
    vars: new Map(),
    out: "",
    aborted: false,
    discard: false,
    steps: 0,
    depth: 0,
    sleepTotal: 0,
    dispatched: false,
    captures: env.captures ?? [],
    args: env.args ?? [env.text ?? ""],
    missing: new Map(),
    unmatched: [],
    errors: [],
    currentSection: null,
    trace: env.trace ? [] : null,
  }
}

// ── 文本渲染 ───────────────────────────────────────────────

// 一次渲染 = 先执行内联 $命令$，再替换 %变量%，然后算方括号、展开数组下标
export async function render(w, s) {
  if (s === null || s === undefined) return ""
  let out = String(s)
  if (out.includes("$")) out = await renderInline(w, out)
  out = substVars(w, out)
  // 方括号算式：[%戳%/86400]、[%金%+888]、[4.4/1024/1024]
  // 只有整段都是数字和运算符时才计算，所以 [傻逼 傻b]、[] 这类文本不受影响
  if (out.includes("[")) out = expandArith(out)
  // 数组下标写法：C[%i%][uin]、A[sourceText]（今日老婆、进群申请、翻译都在用）
  if (out.includes("[") && w.vars.size) out = expandIndex(w, out)
  return out.includes("%") ? substVars(w, out) : out
}

// 方括号算术（词库作者大量使用 [%a%+%b%] 这种写法）
export function expandArith(s) {
  return String(s).replace(/\[([^[\]\n]{1,48})\]/gu, (all, inner) => {
    const t = inner.trim()
    if (!t || !/^[-+*/%().\d\s]+$/.test(t)) return all
    const n = evalExpr(t)
    if (Number.isNaN(n)) return all
    const r = Math.round(n * 1e6) / 1e6
    return String(r)
  })
}

// 变量里的 JSON 用 名字[下标][字段] 取值的写法
function expandIndex(w, s) {
  let out = s
  for (let round = 0; round < 3; round++) {
    const next = out.replace(
      /(?<![%\w])([A-Za-z\u4e00-\u9fa5_]{1,4})\[([^[\]\n]{0,24})\](?:\[([^[\]\n]{1,24})\])?/gu,
      (all, name, idx, field) => {
        if (!w.vars.has(name)) return all
        let data
        try {
          data = JSON.parse(w.vars.get(name))
        } catch {
          return all
        }
        const i = Number(idx)
        let cur = Array.isArray(data) ? (Number.isInteger(i) ? data[i] : undefined) : data?.[idx]
        if (field !== undefined) {
          if (cur === undefined || cur === null) return ""
          cur = typeof cur === "object" ? cur[field] : undefined
        }
        if (cur === undefined || cur === null) return ""
        return typeof cur === "object" ? JSON.stringify(cur) : String(cur)
      },
    )
    if (next === out) break
    out = next
  }
  return out
}

async function renderInline(w, s) {
  let out = ""
  let i = 0
  while (i < s.length) {
    const a = s.indexOf("$", i)
    if (a < 0) {
      out += s.slice(i)
      break
    }
    const b = s.indexOf("$", a + 1)
    if (b < 0) {
      out += s.slice(i)
      break
    }
    out += s.slice(i, a)
    out += await evalInline(w, s.slice(a + 1, b))
    i = b + 1
  }
  return out
}

function parseCommand(inner) {
  const t = String(inner ?? "").trim()
  if (!t) return null
  const m = t.match(/^([^\s$]+)\s*([\s\S]*)$/u)
  if (!m) return null
  const rest = (m[2] ?? "").trim()
  return { name: m[1], rest, args: rest ? rest.split(/\s+/) : [] }
}

async function evalInline(w, inner) {
  const node = parseCommand(inner)
  if (!node) return ""
  const r = await execCommand(w, node, { inline: true })
  return r === undefined || r === null ? "" : String(r)
}

function substVars(w, s) {
  if (!s.includes("%")) return s
  const t = s.includes("%%") ? s.replace(/%%/g, "%") : s
  return t.replace(/%([^%\n]{1,24})%/g, (_, name) => resolveVar(w, name))
}

function pad(n) {
  return String(n).padStart(2, "0")
}

function resolveVar(w, name) {
  // 时间类
  if (name === "时间戳秒") return String(Math.floor(Date.now() / 1000))
  if (name === "时间戳") return String(Date.now())
  if (name.startsWith("时间")) {
    const d = new Date()
    const f = name.slice(2)
    if (f === "yyyy" || f === "YYYY") return String(d.getFullYear())
    if (f === "MM") return pad(d.getMonth() + 1)
    if (f === "dd") return pad(d.getDate())
    if (f === "HH") return pad(d.getHours())
    if (f === "mm") return pad(d.getMinutes())
    if (f === "ss") return pad(d.getSeconds())
    if (f === "周") return "日一二三四五六"[d.getDay()]
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  }
  // 随机数 a-b
  const rm = name.match(/^随机数(\d+)-(\d+)$/u)
  if (rm) {
    const a = Number(rm[1])
    const b = Number(rm[2])
    const rnd = w.env.random ?? Math.random
    return String(a + Math.floor(rnd() * (b - a + 1)))
  }
  // 正则捕获组 / 调用参数
  const bm = name.match(/^括号(\d+)$/u)
  if (bm) return w.captures[Number(bm[1]) - 1] ?? ""
  const pm = name.match(/^参数-(\d+)$/u)
  if (pm) return w.args[Number(pm[1]) - 1] ?? ""

  if (w.vars.has(name)) return String(w.vars.get(name) ?? "")
  const b = w.env.builtins ?? {}
  if (b[name] !== undefined) return String(b[name] ?? "")
  return ""
}

// ── 表达式与条件 ───────────────────────────────────────────

// 只支持数字 + - * / % 和括号，不 eval 任何字符串
export function evalExpr(input) {
  const s = String(input).replace(/\s+/g, "")
  if (!s || !/^[-+*/%().\d]+$/.test(s)) return NaN
  let i = 0
  const peek = () => s[i]
  function primary() {
    if (peek() === "(") {
      i++
      const v = expr()
      if (peek() === ")") i++
      return v
    }
    if (peek() === "+" || peek() === "-") {
      const op = s[i++]
      const v = primary()
      return op === "-" ? -v : v
    }
    const start = i
    while (i < s.length && /[\d.]/.test(s[i])) i++
    const num = Number(s.slice(start, i))
    return Number.isNaN(num) ? NaN : num
  }
  function term() {
    let v = primary()
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = s[i++]
      const r = primary()
      v = op === "*" ? v * r : op === "/" ? v / r : v % r
    }
    return v
  }
  function expr() {
    let v = term()
    while (peek() === "+" || peek() === "-") {
      const op = s[i++]
      const r = term()
      v = op === "+" ? v + r : v - r
    }
    return v
  }
  const v = expr()
  return i === s.length ? v : NaN
}

// 参数值：形如 [%金%+888] 的做算术，其它原样
function val(v) {
  const s = String(v ?? "")
  const m = s.match(/^\[([\s\S]*)\]$/u)
  if (m) {
    const inner = m[1].trim()
    if (inner && /^[-+*/%().\d\s]+$/.test(inner)) {
      const n = evalExpr(inner)
      if (!Number.isNaN(n)) return String(n)
    }
  }
  return s
}

function truthy(v) {
  const s = String(v ?? "").trim()
  if (!s) return false
  if (s === "0") return false
  if (/^(false|no|关|假|没有|无)$/i.test(s)) return false
  return true
}

function compareClause(w, clause) {
  const c = String(clause ?? "").trim()
  if (!c) return false
  const m = c.match(/^(.*?)(==|!=|>=|<=|>|<)([\s\S]*)$/u)
  if (!m) return truthy(c)
  const l = m[1].trim()
  const op = m[2]
  const r = m[3].trim()
  const ln = Number(l)
  const rn = Number(r)
  const bothNum = l !== "" && r !== "" && !Number.isNaN(ln) && !Number.isNaN(rn)
  switch (op) {
    case "==":
      return bothNum ? ln === rn : l === r
    case "!=":
      return bothNum ? ln !== rn : l !== r
    case ">":
      return bothNum ? ln > rn : l > r
    case "<":
      return bothNum ? ln < rn : l < r
    case ">=":
      return bothNum ? ln >= rn : l >= r
    case "<=":
      return bothNum ? ln <= rn : l <= r
    default:
      return false
  }
}

async function evalCond(w, expr) {
  const s = (await render(w, expr)).trim()
  if (!s) return false
  // | 是或，& 是与（词库里没有更复杂的优先级需求）
  for (const orPart of s.split("|")) {
    let all = true
    for (const andPart of orPart.split("&")) {
      if (!compareClause(w, andPart)) {
        all = false
        break
      }
    }
    if (all) return true
  }
  return false
}

// ── 发送层标记 → 消息段 ────────────────────────────────────

// ±img=URL± → image 段；±at=QQ± → at 段；其余是文本
export function toSegments(text) {
  const out = []
  const s = String(text ?? "").replace(/\\n/g, "\n")
  const re = /±(img|at)=([^±\n]+)±/gu
  let last = 0
  let m
  while ((m = re.exec(s))) {
    const before = s.slice(last, m.index)
    if (before) out.push({ type: "text", data: { text: before } })
    if (m[1] === "img") out.push({ type: "image", data: { file: m[2].trim() } })
    else out.push({ type: "at", data: { qq: m[2].trim() } })
    last = m.index + m[0].length
  }
  const tail = s.slice(last)
  if (tail) out.push({ type: "text", data: { text: tail } })
  return out.filter((x) => !(x.type === "text" && !String(x.data.text ?? "").trim()))
}

async function flush(w) {
  if (!w.out.trim()) {
    w.out = ""
    return
  }
  const text = w.out
  w.out = ""
  try {
    await w.env.io.send(toSegments(text), w)
  } catch (e) {
    w.errors.push(`发送失败：${e?.message ?? e}`)
  }
}

// ── 段执行 ─────────────────────────────────────────────────

async function runSection(w, sec, opts = {}) {
  if (!sec || w.aborted) return
  if (w.depth >= MAX_DEPTH) {
    w.errors.push(`调用层级超过 ${MAX_DEPTH}：${sec.name}`)
    return
  }
  w.depth++
  const prev = w.currentSection
  w.currentSection = sec
  const body = sec.body ?? []
  let i = 0
  try {
    while (i < body.length) {
      if (w.aborted) break
      if (++w.steps > MAX_STEPS) {
        w.errors.push(`步数超过 ${MAX_STEPS}（${sec.name} 第 ${body[i]?.line} 行），已中止，检查 $跳转 死循环`)
        w.aborted = true
        break
      }
      const node = body[i]
      if (w.trace) w.trace.push(node.line)

      if (node.t === "if") {
        const ok = await evalCond(w, node.expr)
        if (ok) i++
        else if (node.endIdx === undefined || node.endIdx >= body.length) break
        else i = node.endIdx + 1
        continue
      }
      if (node.t === "return") break
      if (node.t === "break") {
        w.aborted = true
        break
      }
      if (node.t === "noop") {
        i++
        continue
      }
      if (node.t === "text") {
        w.out += await render(w, node.raw)
        i++
        continue
      }
      if (node.t === "assign") {
        const v = await render(w, node.value)
        w.vars.set(node.name, val(v))
        i++
        continue
      }
      if (node.t === "cmd") {
        const r = await execCommand(w, node)
        if (r && typeof r === "object" && typeof r.jumpToLine === "number") {
          if (r.jumpToLine <= body[0].line) {
            i = 0
          } else {
            const j = body.findIndex((n) => n.line >= r.jumpToLine)
            if (j < 0) break
            i = j
          }
          continue
        }
        // 独占一行的 $命令$ 如果返回了文本，也要落到输出里。
        // 依据：违禁词/黑名单列表段就是「本群一共有%L%个违禁词」+ 单独的
        // $键列表 … 列表 [序].[键]$ 两行拼出来的。
        if (typeof r === "string" && r !== "") w.out += r
        i++
        continue
      }
      i++
    }
  } finally {
    w.depth--
    w.currentSection = prev
  }
}

// ── 命令表 ─────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function safeApi(w, action, params) {
  try {
    return await w.env.io.api(action, params)
  } catch (e) {
    w.errors.push(`API ${action} 失败：${e?.message ?? e}`)
    return null
  }
}

const COMMANDS = {
  // 存储
  读: (w, n, a) => w.store.read(a[0], a[1], a.slice(2).join(" ")),
  写: (w, n, a) => {
    w.store.write(a[0], a[1], a.slice(2).join(" "))
    return ""
  },
  // 存在 A B：B 是否在 A 里（A 可以是 JSON 数组/列表字符串/单个值）
  // 依据：$存在 %管% %AtUin%$（是否管理员）、$存在 %AtUin% %Account%$（是不是自己）
  存在: (w, n, a) => {
    const hay = String(a[0] ?? "")
    const needle = String(a[1] ?? "")
    if (!needle) return "false"
    if (hay === needle) return "true"
    try {
      const data = JSON.parse(hay)
      if (Array.isArray(data)) return data.map((x) => String(typeof x === "object" ? (x.Uin ?? x.uin ?? x.id ?? "") : x)).includes(needle) ? "true" : "false"
      if (data && typeof data === "object") return Object.prototype.hasOwnProperty.call(data, needle) ? "true" : "false"
    } catch {
      /* 不是 JSON */
    }
    return hay.split(/[\s,，|、]+/).includes(needle) ? "true" : "false"
  },
  删除: (w, n, a) => {
    // 两个参数 = 删键值；一个参数 = 删整个文件（%引擎目录%/xxx）
    if (a.length <= 1) return w.store.delFile(a[0]) ? "1" : "0"
    return w.store.del(a[0], a[1]) ? "1" : "0"
  },
  // 键列表 = 列表型数据库（.db 一行一项）：添加 / 删除 / 数量 / 清空 / 列表 / 列表存在[精确] / 存在
  键列表: (w, n, a) => {
    const file = a[0]
    const mode = String(a[1] ?? "")
    if (!file) return ""
    if (mode === "数量") return String(w.store.listCount(file))
    if (mode === "清空") {
      w.store.listClear(file)
      return ""
    }
    if (mode === "列表") {
      const arg = a.slice(2).join(" ")
      if (!arg) return ""
      const items = w.store.list(file)
      // 词库里「列表」有两种用法：
      //   $键列表 file 列表 A$        → 把整份列表塞进变量 A（JSON）
      //   $键列表 file 列表 [序].[键]$ → 按模板逐条展开，[序] 是序号、[键] 是内容
      // 模板用法见「本群一共有%L%个违禁词」后面那两行。
      if (/\[(序|键|值|名)\]/u.test(arg)) {
        return items
          .map((k, i) =>
            arg
              .replace(/\[序\]/gu, String(i + 1))
              .replace(/\[键\]/gu, k)
              .replace(/\[值\]/gu, k)
              .replace(/\[名\]/gu, k),
          )
          .join("\n")
      }
      if (/^[^\s[\]{}]{1,12}$/u.test(arg)) w.vars.set(arg, JSON.stringify(items))
      return ""
    }
    // 添加/删除两家词库写法不一样：添加、加入、拉、拉黑 都是加；删除、移除、删、取消拉黑 都是减
    if (/^(添加|加入|增加|拉|拉黑)$/u.test(mode)) {
      w.store.listAdd(file, a.slice(2).join(" "))
      return ""
    }
    if (/^(删除|移除|删|取消拉黑|解除)$/u.test(mode)) {
      w.store.listDel(file, a.slice(2).join(" "))
      return ""
    }
    if (mode.startsWith("列表存在")) {
      const exact = mode.includes("精确")
      return w.store.listHas(file, a.slice(2).join(" "), exact) ? "1" : "0"
    }
    if (mode === "存在") return w.store.listHas(file, a.slice(2).join(" "), true) ? "1" : "0"
    return ""
  },

  // 流程
  调用: async (w, n, a) => {
    let delay = 0
    let name = a[0]
    let extra = a.slice(1)
    if (/^\d+$/.test(String(a[0] ?? ""))) {
      delay = Number(a[0])
      name = a[1]
      extra = a.slice(2)
    }
    if (delay > 0) {
      const use = Math.min(delay, MAX_SLEEP_TOTAL - w.sleepTotal)
      if (use > 0) {
        w.sleepTotal += use
        await sleep(use)
      }
    }
    await callSection(w, name, extra)
    return ""
  },
  回调: async (w, n, a) => {
    let name = a[0]
    let extra = a.slice(1)
    if (/^\d+$/.test(String(a[0] ?? ""))) {
      name = a[1]
      extra = a.slice(2)
    }
    await callSection(w, name, extra)
    return ""
  },
  中断: (w) => {
    // 只结束当前这条调用链（总处理 → 检测违禁词 → …），不丢已经产生的输出。
    // 依据：手机框架里 [总处理] 第一行就把命令段跑掉了，如果 中断 还能阻止派发或清空输出，
    // 那么「违禁词功能关闭」这个默认状态下所有指令都不会有回复，与它作为成品词库的事实矛盾。
    w.aborted = true
    return ""
  },
  跳转: (w, n, a) => {
    const step = Number(a[0] ?? 0)
    if (!Number.isFinite(step) || step === 0) return ""
    return { jumpToLine: n.line + step }
  },
  循环: (w, n, a) => {
    const from = Number(a[0] ?? 1)
    const to = Number(a[1] ?? 0)
    w.vars.set("循环索", String(Number.isFinite(from) ? from : 1))
    w.vars.set("循环终", String(Number.isFinite(to) ? to : 0))
    return ""
  },
  休眠: async (w, n, a) => {
    const ms = Math.min(Number(a[0] ?? 0) || 0, MAX_SLEEP_TOTAL - w.sleepTotal)
    if (ms > 0) {
      w.sleepTotal += ms
      await sleep(ms)
    }
    return ""
  },

  // 输出
  图片: (w, n, a) => `±img=${a.join(" ")}±`,
  艾特: (w, n, a) => `±at=${a[0]}±`,
  发送: async (w, n) => {
    if (!n.rest) {
      await flush(w)
      return ""
    }
    const line = await render(w, n.rest)
    const parts = line.split(/\s+/)
    const scene = parts[0] === "私聊" ? "private" : "group"
    const kind = parts[1] ?? "msg"
    const target = parts[2]
    const payload = parts.slice(3).join(" ")
    const segs =
      kind === "img" || kind === "image"
        ? [{ type: "image", data: { file: payload } }]
        : [{ type: "text", data: { text: payload } }]
    await w.env.io.sendTo(scene, target, segs, w)
    return ""
  },
  赞: async (w, n, a) => {
    await safeApi(w, "send_like", { user_id: String(a[0] ?? ""), times: Number(a[1] ?? 1) })
    return ""
  },
  禁: async (w, n, a) => {
    if (!w.env.caps?.canMuteMember) return ""
    await safeApi(w, "set_group_ban", {
      group_id: String(a[0] ?? ""),
      user_id: String(a[1] ?? ""),
      duration: Number(a[2] ?? 60),
    })
    return ""
  },
  踢: async (w, n, a) => {
    if (!w.env.caps?.canKickMember) return ""
    await safeApi(w, "set_group_kick", { group_id: String(a[0] ?? ""), user_id: String(a[1] ?? "") })
    return ""
  },
  // 撤回：$撤回 消息id$ 或 $撤回 群聊 群号 消息id$
  撤回: async (w, n, a) => {
    const msgId = String(a.length >= 3 ? a[2] : a[0] ?? "")
    if (!msgId) return ""
    await safeApi(w, "delete_msg", { message_id: msgId })
    return ""
  },
  // 全体禁言：$全体禁言 开 群号$ / $全体禁言 关 群号$
  全体禁言: async (w, n, a) => {
    const flag = String(a[0] ?? "")
    const group = String(a[1] ?? a[0] ?? "")
    const enable = /^(开|开启|1|true|on)$/i.test(flag) || flag === ""
    await safeApi(w, "set_group_whole_ban", { group_id: group, enable })
    return ""
  },
  // 群通知：处理加群请求/邀请（$群通知 %MsgId% 拒绝 理由$）
  群通知: async (w, n, a) => {
    const flag = String(a[0] ?? "")
    const action = String(a[1] ?? "")
    const reason = a.slice(2).join(" ")
    const approve = /^(同意|通过|accept|agree)$/i.test(action)
    await safeApi(w, "set_group_add_request", { flag, sub_type: "add", approve, reason })
    return ""
  },
  改: async (w, n, a) => {
    await safeApi(w, "set_group_card", {
      group_id: String(a[0] ?? ""),
      user_id: String(a[1] ?? ""),
      card: a.slice(2).join(" "),
    })
    return ""
  },

  // 权限
  主人: (w, n, a) => ((w.env.masters ?? []).includes(String(a[0] ?? "")) ? "1" : "0"),
  管理员: async (w, n, a) => {
    const r = await safeApi(w, "get_group_member_info", {
      group_id: String(a[0] ?? ""),
      user_id: String(a[1] ?? ""),
      no_cache: true,
    })
    const role = r?.role ?? r?.data?.role ?? ""
    return role === "admin" || role === "owner" ? "1" : "0"
  },

  // 文本处理
  替换: (w, n, a) => {
    const src = String(a[0] ?? "")
    const find = String(a[1] ?? "")
    const rep = a.slice(2).join(" ")
    if (!find) return src
    let out = src.split(find).join(rep)
    // 词库里写 \n 表示换行
    if (find === "\\n" || find === "n") out = src.split("\n").join(rep)
    return out
  },
  小写: (w, n, a) => String(a[0] ?? "").toLowerCase(),
  大写: (w, n, a) => String(a[0] ?? "").toUpperCase(),
  字符长度: (w, n, a) => String(String(a[0] ?? "").length),
  取变量: (w, n, a) => (w.vars.has(a[0]) ? String(w.vars.get(a[0])) : ""),

  // JSON：添加/删除 会直接改变量，长度/包含 返回值
  JSON: (w, n, a) => {
    const sub = String(a[0] ?? "")
    const ref = String(a[1] ?? "")
    const readArr = () => {
      let d
      try {
        d = JSON.parse(w.vars.get(ref) ?? "[]")
      } catch {
        d = []
      }
      return Array.isArray(d) ? d : []
    }
    if (sub === "添加") {
      const arr = readArr()
      const raw = a.slice(2).join(" ")
      let item = raw
      try {
        item = JSON.parse(raw)
      } catch {
        /* 不是 JSON 就按字符串存 */
      }
      arr.push(item)
      w.vars.set(ref, JSON.stringify(arr))
      return ""
    }
    if (sub === "删除") {
      const arr = readArr()
      const idx = Number(a[2])
      if (Number.isInteger(idx) && idx >= 0) arr.splice(idx, 1)
      w.vars.set(ref, JSON.stringify(arr))
      return ""
    }
    const raw = w.vars.has(ref) ? w.vars.get(ref) : ref
    let data
    try {
      data = JSON.parse(raw)
    } catch {
      data = raw
    }
    if (sub === "长度") {
      if (Array.isArray(data)) return String(data.length)
      if (data && typeof data === "object") return String(Object.keys(data).length)
      return String(String(data ?? "").length)
    }
    if (sub === "包含") {
      const want = String(a[2] ?? "")
      if (Array.isArray(data)) return data.map(String).includes(want) ? "1" : "0"
      if (data && typeof data === "object") return Object.prototype.hasOwnProperty.call(data, want) ? "1" : "0"
      return String(data ?? "").includes(want) ? "1" : "0"
    }
    return ""
  },

  // 时间
  时间戳秒: () => String(Math.floor(Date.now() / 1000)),

  // 网络
  访问: async (w, n, a) => {
    const url = a.join(" ")
    if (!/^https?:\/\//i.test(url)) return ""
    try {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), 8000)
      const r = await fetch(url, { signal: ctrl.signal })
      clearTimeout(t)
      const text = await r.text()
      return text.slice(0, 2000)
    } catch (e) {
      w.errors.push(`$访问 失败：${url} ${e?.message ?? e}`)
      return ""
    }
  },

  // ── 下面这批是第二波补的：群列表 / 成员 / 消息统计 / 杂项 ──
  图: (w, n, a) => `±img=${a.join(" ")}±`,
  艾特全体成员: () => "±at=all±",
  随机数: (w, n, a) => {
    const lo = Number(a[0] ?? 0)
    const hi = Number(a[1] ?? 0)
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return "0"
    const min = Math.min(lo, hi)
    const max = Math.max(lo, hi)
    const rnd = w.env.random ?? Math.random
    return String(min + Math.floor(rnd() * (max - min + 1)))
  },
  // 当前消息里有几个 @ / 有没有 @
  GetMsgSize: (w, n, a) => {
    const ref = String(a[0] ?? "")
    const field = String(a[1] ?? "")
    if (ref === "AtUin" || ref === "AtName") return String((w.env.builtins?.AtUins ?? []).length)
    if (ref === "Url" || field === "Url") return String(urlsOf(w).length)
    const arr = asArray(w, ref)
    return String(arr.length)
  },
  HasMsg: (w, n, a) => {
    const ref = String(a[0] ?? "")
    if (ref === "AtUin" || ref === "AtName") return (w.env.builtins?.AtUins ?? []).length > 0 ? "true" : "false"
    return asArray(w, ref).length > 0 ? "true" : "false"
  },
  GetMsg: (w, n, a) => {
    const ref = String(a[0] ?? "")
    if (/^\d+$/.test(ref)) {
      const i = Number(ref)
      const field = String(a[1] ?? "")
      if (field === "Url") return urlsOf(w)[i] ?? ""
      return ""
    }
    const arr = asArray(w, ref)
    const i = Number(a[1] ?? 0)
    const field = String(a[2] ?? "")
    const item = arr[i]
    if (item === undefined || item === null) return ""
    if (!field) return typeof item === "object" ? JSON.stringify(item) : String(item)
    const v = typeof item === "object" ? item[field] : undefined
    return v === undefined || v === null ? "" : String(v)
  },
  存在消息: (w, n, a) => {
    const kind = String(a[0] ?? "")
    const segs = w.env.segments ?? []
    const has = (t) => segs.some((s) => String(s?.type) === t)
    if (kind === "Img" || kind === "图片") return has("image") ? "true" : "false"
    if (kind === "Video") return has("video") ? "true" : "false"
    if (kind === "File") return has("file") ? "true" : "false"
    if (kind === "Record") return has("record") ? "true" : "false"
    return "false"
  },
  消息数量: (w, n, a) => {
    const ref = String(a[0] ?? "")
    const field = String(a[1] ?? "")
    if (ref === "Url" || field === "Url") return String(urlsOf(w).length)
    return String(asArray(w, ref).length)
  },
  获取消息: (w, n, a) => {
    const ref = String(a[0] ?? "")
    if (/^\d+$/.test(ref)) {
      const i = Number(ref)
      const field = String(a[1] ?? "")
      if (field === "Url") return urlsOf(w)[i] ?? ""
      return ""
    }
    const arr = asArray(w, ref)
    const i = Number(a[1] ?? 0)
    const item = arr[i]
    if (item === undefined || item === null) return ""
    const field = String(a[2] ?? "")
    if (!field) return typeof item === "object" ? JSON.stringify(item) : String(item)
    const v = typeof item === "object" ? item[field] : undefined
    return v === undefined || v === null ? "" : String(v)
  },
  // 群列表：$GroupListGet A$ → A 是 [{GroupId}]
  GroupListGet: (w, n, a) => {
    const varName = String(a[0] ?? "")
    const list = (w.env.io.groups?.() ?? []).map((id) => ({ GroupId: String(id) }))
    if (varName) w.vars.set(varName, JSON.stringify(list))
    return ""
  },
  // 成员列表：$GroupMemberListGet 群号 Refresh A$
  GroupMemberListGet: async (w, n, a) => {
    const group = String(a[0] ?? "")
    const varName = String(a[a.length - 1] ?? "")
    const list = await membersOf(w, group)
    if (varName && varName !== group) w.vars.set(varName, JSON.stringify(list))
    return ""
  },
  群聊管理员列表: async (w, n, a) => {
    const group = String(a[0] ?? "")
    const varName = String(a[1] ?? "")
    const list = (await membersOf(w, group)).filter((m) => m.Role === "admin" || m.Role === "owner")
    if (varName) w.vars.set(varName, JSON.stringify(list.map((m) => m.Uin)))
    return ""
  },
  群聊成员昵称: async (w, n, a) => {
    const group = String(a[0] ?? "")
    const qq = String(a[1] ?? "")
    const hit = (await membersOf(w, group)).find((m) => String(m.Uin) === qq)
    return hit ? String(hit.Nick ?? qq) : qq
  },
  群聊禁言列表: () => "",
  群聊打卡: () => "",
  标签跳转: () => "",
  词库重载: async (w) => {
    await w.env.io.reload?.()
    return ""
  },
  GroupModifyAdmin: async (w, n, a) => {
    const group = String(a[0] ?? "")
    const act = String(a[1] ?? "")
    const qq = String(a[2] ?? "")
    await safeApi(w, "set_group_admin", { group_id: group, user_id: qq, enable: /add|设|增/i.test(act) })
    return ""
  },
  改专属: async (w, n, a) => {
    await safeApi(w, "set_group_card", { group_id: String(a[0] ?? ""), user_id: String(a[1] ?? ""), card: a.slice(2).join(" ") })
    return ""
  },
  解散群聊: async (w, n, a) => {
    await safeApi(w, "set_group_leave", { group_id: String(a[0] ?? ""), is_dismiss: true })
    return ""
  },
  修改用户昵称: () => "",
  修改用户头像: () => "",
  群聊视频: () => "",
  群聊禁言: () => "",
  // SEC 会话：手机框架用它取机器信息，这里把其中几个变量填上，免得运行状态全是空白
  SEC会话: (w) => {
    w.vars.set("sxcs", "1")
    w.vars.set("cjsj", new Date().toISOString().slice(0, 19).replace("T", " "))
    w.vars.set("scxt", os.type())
    w.vars.set("sqdq", os.hostname())
    return ""
  },
  // 引擎自身属性（运行状态段用）
  prop: (w, n, a) => {
    const key = String(a[0] ?? "")
    const mem = process.memoryUsage()
    const mb = (v) => (v / 1024 / 1024).toFixed(1)
    if (key === "内存利用") return ((mem.heapUsed / mem.heapTotal) * 100).toFixed(1)
    if (key === "内存可用") return String(mem.heapTotal - mem.heapUsed)
    if (key === "内存总共") return String(mem.heapTotal)
    if (key === "储存可用" || key === "储存总共") {
      try {
        const st = fs.statfsSync(w.env.engineDir ?? process.cwd())
        const gb = (st.bsize * st.bavail) / 1024 ** 3
        const total = (st.bsize * st.blocks) / 1024 ** 3
        return (key === "储存可用" ? gb : total).toFixed(1)
      } catch {
        return ""
      }
    }
    if (key === "网络类型") return "局域网"
    if (key === "处理器利用") return os.loadavg()[0].toFixed(1)
    if (key === "处理器温度") return ""
    if (key === "处理器架构") return os.arch()
    if (key === "处理器核心") return String(os.cpus().length)
    if (key === "处理器线程") return String(os.cpus().length)
    return ""
  },
  // 正则取括号：$取括号 文本 ^([^.]+)$
  取括号: (w, n, a) => {
    const src = String(a[0] ?? "")
    const re = a.slice(1).join(" ")
    try {
      const m = new RegExp(re).exec(src)
      return m ? String(m[1] ?? m[0] ?? "") : ""
    } catch {
      return ""
    }
  },
  // 取中间：$取中间 文本 [ ]$
  取中间: (w, n, a) => {
    const src = String(a[0] ?? "")
    const left = String(a[1] ?? "")
    const right = String(a[2] ?? "")
    const i = src.indexOf(left)
    if (i < 0) return ""
    const j = src.indexOf(right, i + left.length)
    if (j < 0) return src.slice(i + left.length)
    return src.slice(i + left.length, j)
  },
}

function asArray(w, ref) {
  const name = String(ref ?? "")
  const raw = w.vars.has(name) ? w.vars.get(name) : name
  try {
    const d = JSON.parse(raw)
    return Array.isArray(d) ? d : []
  } catch {
    return []
  }
}

function urlsOf(w) {
  const text = String(w.env.text ?? "")
  return text.match(/https?:\/\/[^\s，,、"'）)】]+/gu) ?? []
}

// 成员列表带 60 秒缓存，避免每条消息都打一次 API
async function membersOf(w, group) {
  const cache = w.env.io.members
  if (typeof cache !== "function") return []
  try {
    const list = await cache(group)
    return Array.isArray(list) ? list : []
  } catch (e) {
    w.errors.push(`$成员列表 失败：${e?.message ?? e}`)
    return []
  }
}

// 调一个段：先按段名精确找，找不到再把参数当消息文本做一次触发词匹配
// （手机框架里 $调用 菜单$ 这种按「词」调用的写法非常常见）
async function callSection(w, name, extra) {
  if (!name) return
  let target = findSectionByName(w.lex, name)
  if (!target) {
    const hit = matchTrigger(w.lex, name)
    if (hit) {
      target = hit.sec
      if (hit.captures.length) w.captures = hit.captures
    }
  }
  if (!target) {
    // 找不到不是错误：[总处理] 里那条 $调用 %参数-1%$ 对普通聊天本来就是空转
    w.unmatched.push(String(name))
    return
  }
  if (target.kind === "trigger" || target.kind === "event") w.dispatched = true
  const prevArgs = w.args
  if (extra && extra.length) w.args = extra
  try {
    await runSection(w, target)
  } finally {
    w.args = prevArgs
  }
}

async function execCommand(w, node, opts = {}) {
  const name = node.name
  const fn = COMMANDS[name]
  if (!fn) {
    // 未实现的命令只记账，不影响执行（兼容性报告靠这个）
    w.missing.set(name, (w.missing.get(name) ?? 0) + 1)
    return ""
  }
  // 参数先渲染再交给命令
  const args = []
  for (const raw of node.args ?? []) args.push(await render(w, raw))
  const rendered = args.map(val)
  try {
    return await fn(w, node, rendered, opts)
  } catch (e) {
    w.errors.push(`$${name} 执行失败：${e?.message ?? e}`)
    return ""
  }
}

// ── 对外入口 ───────────────────────────────────────────────

function report(w) {
  return {
    dispatched: w.dispatched,
    aborted: w.aborted,
    errors: w.errors,
    unmatched: w.unmatched.slice(0, 20),
    missing: [...w.missing.entries()].map(([name, count]) => ({ name, count })),
    steps: w.steps,
    trace: w.trace,
    section: w.currentSection?.name ?? "",
  }
}

// 普通消息：先跑 [总处理]，再派发触发词段
export async function handleMessage(lex, env) {
  const w = createWorld(lex, env)
  if (lex.total) {
    await runSection(w, lex.total)
    // 词库里的 [总处理] 会自己 $调用 %参数-1%$ 把命令段跑掉，
    // 所以它跑过之后就不再自动派发，避免同一条指令执行两遍（签到会双倍奖励）。
    if (w.dispatched) {
      await flush(w)
      return report(w)
    }
    if (w.aborted) {
      await flush(w)
      return report(w)
    }
  }
  if (!w.aborted) {
    const hit = matchTrigger(lex, env.text)
    if (hit) {
      w.captures = hit.captures
      await runSection(w, hit.sec)
      w.dispatched = true
    }
  }
  await flush(w)
  return report(w)
}

// 事件段：xxx 是 [群聊消息]图片 / [系统消息]定时任务 里的主题
export async function handleEventSection(lex, env, type, subject) {
  const sec = lex.events.get(`${type}|${subject}`)
  if (!sec) return null
  const w = createWorld(lex, env)
  w.dispatched = true
  await runSection(w, sec)
  if (!w.discard) await flush(w)
  return report(w)
}
