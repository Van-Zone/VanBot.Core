// 词库解析器：手机框架「词库 .txt」→ 可执行段表 + 行节点
//
// 三条设计原则（从手机端词库文件的实际写法归纳而来）：
// 1) 行号 = 原文行号。$跳转 是绝对行号上的相对位移，作者写的时候就是按行数数的，
//    所以必须保持 1:1 行号映射（空行、注释都占一行）。实测 54 行 $跳转 -7$ 正好回到
//    47 行的 如果 判断，就是这个规则。
// 2) 段的切分靠「空行 + 像触发词的行」。同一段内的正文（普通文本行）不会因为单独一行
//    就变成新段，否则 不要戳我啦～ 这种会被误判成触发词。
// 3) 触发词本身就是正则。词库里确实有 (管群助手|群管菜单)、存款金币 ([0-9]+)、
//    查看他人金币@.* 这种写法；但纯文本触发词做整行精确匹配，否则「菜单」会抢走「菜单配置」。
import fs from "node:fs"
import path from "node:path"

// iconv-lite 是可选依赖：只有遇到非 UTF-8 词库时才用到，
// 拿不到就退化成 utf8 解码（并给出警告），不让整个插件因为缺包挂掉。
let iconv = null
try {
  iconv = (await import("iconv-lite")).default
} catch {
  iconv = null
}

// 段头类型白名单。注意「事件」「用户」「过程」「结果」这些不能进白名单：
// 词库正文里 [事件]群名\n 这种是普通输出文本，当成段头会把词库切坏。
export const HEADER_TYPES = new Set([
  "总处理",
  "群聊消息",
  "私聊消息",
  "私聊通知",
  "群通知",
  "系统消息",
  "内部",
  "好友消息",
  "群事件",
])

// 结构性关键字（整行就是一个控制节点）
const KEYWORD_NODES = {
  "返回": "return",
  "中断": "break",
  "结束": "return",
  "如果尾": "ifend",
}

// 解码：UTF-8 优先，非法序列回退 GBK（手机框架词库两种编码都常见）
export function decodeBuffer(buf) {
  if (!buf || buf.length === 0) return ""
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString("utf8")
  }
  const utf8 = buf.toString("utf8")
  if (!utf8.includes("\uFFFD")) return utf8
  if (iconv) {
    try {
      return iconv.decode(buf, "gbk")
    } catch {
      /* 落到下面 */
    }
  }
  return utf8
}

export function readLexiconText(file) {
  return decodeBuffer(fs.readFileSync(file))
}

// 去掉行尾注释。
// 难点：URL 里的 http:// 不能算注释，所以要求 // 前面不是冒号，
// 并且前面是 $ 或空白（词库里的注释都写成 `$循环 5 %量%$//循环函数`、`// 整行注释`）。
function stripComment(line) {
  const s = line.replace(/\r$/, "")
  if (s.trim().startsWith("//")) return ""
  const i = s.indexOf("//")
  if (i > 0 && s[i - 1] !== ":" && (s[i - 1] === "$" || /\s/.test(s[i - 1]))) {
    return s.slice(0, i)
  }
  return s
}

// 拆分「一行多个触发词」：只在括号外的 | 处切，
// 因为 (开|关)(入群申请|入群欢迎) 里的 | 是正则选择。
export function splitAlternatives(line) {
  const out = []
  let depth = 0
  let cur = ""
  for (const ch of line) {
    if (ch === "(") depth++
    else if (ch === ")") depth = Math.max(0, depth - 1)
    if (ch === "|" && depth === 0) {
      out.push(cur)
      cur = ""
      continue
    }
    cur += ch
  }
  out.push(cur)
  return out.map((s) => s.trim()).filter(Boolean)
}

const REGEX_META = /[\\^$.*+?()[\]{}]/

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

// 单条触发词 → RegExp
// 纯文本：整行精确匹配「^文本$」
// 正则：前缀匹配「^表达式」，作者想锚定尾部会自己写 $（如 查看他人金币@.*）
export function buildTriggerPattern(alt) {
  if (!REGEX_META.test(alt)) {
    return { source: alt, re: new RegExp(`^${escapeRe(alt)}$`, "u"), exact: true }
  }
  try {
    return { source: alt, re: new RegExp(`^${alt}`, "u"), exact: false }
  } catch {
    // 正则写坏了不要让整个词库加载失败，退化成字面量
    return { source: alt, re: new RegExp(`^${escapeRe(alt)}`, "u"), exact: false }
  }
}

// 赋值行：变量名:值。变量名限制 1~3 个字，避免把
// 「群聊数量:%量%个」这种带冒号的普通文本误判成赋值（那是 4 个字）。
const ASSIGN_RE = /^([^\s:：%$[\]{}|]{1,3})[:：]([\s\S]*)$/u

// 内置变量的名字不能当赋值目标。
// 典型坑：「QQ：(%Q%)\n昵称：$群聊成员昵称…」是输出文本，如果按赋值处理，
// 今日老婆那段就会把整行文本吞进变量里（实测过）。
const RESERVED_NAMES = new Set([
  "QQ", "昵称", "群号", "群名", "账号", "Account", "Robot", "MsgId", "消息来源",
  "AtUin", "AtName", "主人", "群主QQ", "引擎目录", "OpName", "Name", "Size", "MD5", "Id",
  "上线模式", "上线次数", "sxcs", "cjsj", "scxt", "sqdq", "时间戳秒", "时间戳",
])

// 判断一行是不是「像触发词」——只有空行之后还要满足这些条件才开新段
function isTriggerLike(s) {
  if (!s) return false
  if (s.startsWith("$")) return false
  if (s.startsWith("如果")) return false
  if (KEYWORD_NODES[s]) return false
  if (ASSIGN_RE.test(s) && !RESERVED_NAMES.has(s.split(/[:：]/)[0])) return false
  if (/^[=+\-*/<>]/.test(s)) return false
  return true
}

// 单行 → 节点
function classifyLine(raw, line) {
  const s = raw.trim()
  if (!s) return { t: "noop", line, raw }
  if (s.startsWith("//")) return { t: "noop", line, raw }

  // $命令 ...$（整行）
  if (s.length >= 2 && s.startsWith("$") && s.endsWith("$")) {
    const inner = s.slice(1, -1)
    const m = inner.match(/^([^\s$]+)\s*([\s\S]*)$/u)
    if (m) {
      const name = m[1]
      const rest = (m[2] ?? "").trim()
      return {
        t: "cmd",
        line,
        raw,
        name,
        args: rest ? rest.split(/\s+/) : [],
        rest, // 原始参数串：$发送/$改 这类需要保留空格
      }
    }
    return { t: "noop", line, raw }
  }

  // 如果:条件
  const ifm = s.match(/^如果[:：]([\s\S]*)$/u)
  if (ifm) return { t: "if", line, raw, expr: ifm[1] }

  const kw = KEYWORD_NODES[s]
  if (kw) return { t: kw, line, raw }

  // 赋值
  const am = s.match(ASSIGN_RE)
  if (am && !RESERVED_NAMES.has(am[1])) return { t: "assign", line, raw, name: am[1], value: am[2] }

  return { t: "text", line, raw: s }
}

// 解析整份词库
export function parseLexicon(text, opts = {}) {
  const lines = text.split("\n")
  const lex = {
    name: opts.name ?? "未命名词库",
    file: opts.file ?? "",
    sections: [],
    triggers: [],
    internal: new Map(),
    events: new Map(),
    total: null,
    warnings: [],
    lineCount: lines.length,
  }

  let cur = null
  let pendingBreak = true // 文件开头也当作断点，第一行可以直接是段头/触发词

  const newSection = (kind, type, name, line) => {
    const sec = { kind, type, name, line, body: [], nodes: null }
    lex.sections.push(sec)
    cur = sec
    return sec
  }

  for (let idx = 0; idx < lines.length; idx++) {
    const line = idx + 1
    const raw = stripComment(lines[idx])
    const s = raw.trim()

    if (!s) {
      pendingBreak = true
      continue
    }

    // 段头 [类型]主题
    const hm = s.match(/^\[([^\]\n]{1,12})\][ \t]*([\s\S]*)$/u)
    if (hm && HEADER_TYPES.has(hm[1])) {
      const type = hm[1]
      const subject = (hm[2] ?? "").trim()
      if (type === "总处理") {
        newSection("total", type, subject || type, line)
        lex.total = cur
      } else if (type === "内部") {
        if (!subject) lex.warnings.push(`第 ${line} 行：[内部] 段没有名字`)
        newSection("internal", type, subject, line)
      } else {
        newSection("event", type, subject || type, line)
      }
      pendingBreak = false
      continue
    }

    // 空行之后、像触发词的行 → 新触发词段
    if (pendingBreak && isTriggerLike(s)) {
      const sec = newSection("trigger", "触发词", s, line)
      sec.alternatives = splitAlternatives(s)
      pendingBreak = false
      continue
    }

    if (!cur) {
      // 文件开头的散落文本，挂到一个隐式段里，不丢内容
      cur = newSection("text", "文本", "（文件头）", line)
    }

    cur.body.push(classifyLine(raw, line))
    pendingBreak = false
  }

  // 收尾：建索引、配对 如果/如果尾
  for (const sec of lex.sections) {
    buildSectionIndex(sec, lex)
  }
  return buildLexiconIndex(lex)
}

// 段内索引：行号 → 位置、如果→如果尾 配对
function buildSectionIndex(sec, lex) {
  const nodes = sec.body
  const byLine = new Map()
  nodes.forEach((n, i) => byLine.set(n.line, i))
  sec.byLine = byLine

  const stack = []
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    if (n.t === "if") {
      stack.push(i)
    } else if (n.t === "ifend") {
      const open = stack.pop()
      if (open === undefined) {
        lex.warnings.push(`第 ${n.line} 行：如果尾 没有对应的 如果`)
        n.t = "noop"
        continue
      }
      nodes[open].endIdx = i
      n.t = "noop"
      n.owner = open
    }
  }
  if (stack.length) {
    for (const open of stack) {
      nodes[open].endIdx = nodes.length // 没闭合就当到段尾
      lex.warnings.push(`第 ${nodes[open].line} 行：如果 没有 如果尾，按段尾处理`)
    }
  }

  // 触发词段：编译正则
  if (sec.kind === "trigger") {
    sec.patterns = (sec.alternatives ?? [sec.name]).map(buildTriggerPattern)
    if (!sec.body.length) lex.warnings.push(`第 ${sec.line} 行：触发词段「${sec.name}」没有内容`)
  }
}

// 加载单个词库文件
export function loadLexiconFile(file) {
  const text = readLexiconText(file)
  const name = path.basename(file).replace(/\.txt$/i, "")
  return parseLexicon(text, { name, file })
}

// 段名查找（供 $调用/$回调 使用）
// 顺序：内部段 → 事件段主题 → 触发词段原名
export function findSectionByName(lex, name) {
  if (!name) return null
  if (lex.internal.has(name)) return lex.internal.get(name)
  for (const sec of lex.sections) {
    if (sec.kind === "trigger" && sec.name === name) return sec
    if (sec.kind === "event" && sec.name === name) return sec
  }
  return null
}

// 事件段查找：[群聊消息]图片 → ("群聊消息","图片")
export function findEventSection(lex, type, subject) {
  return lex.events.get(`${type}|${subject}`) ?? null
}

// 触发词匹配：返回 { sec, captures, matched }
export function matchTrigger(lex, text) {
  const s = String(text ?? "").trim()
  if (!s) return null
  // 有些词库把触发词写成 `(拉|删)(黑名单|小黑屋) ?@.*  ?`，靠行尾空格容忍
  // 「拉黑名单@某人 」「拉黑名单 @某人」两种写法，这里补一个尾空格一起试。
  const variants = [s, `${s} `]
  for (const sec of lex.triggers) {
    for (const p of sec.patterns ?? []) {
      for (const v of variants) {
        const m = p.re.exec(v)
        if (m) return { sec, captures: m.slice(1), matched: m[0] }
      }
    }
  }
  return null
}

// 建索引（parse 之后调用一次）
export function buildLexiconIndex(lex) {
  lex.triggers = []
  lex.internal = new Map()
  lex.events = new Map()
  for (const sec of lex.sections) {
    if (sec.kind === "trigger") lex.triggers.push(sec)
    else if (sec.kind === "internal") lex.internal.set(sec.name, sec)
    else if (sec.kind === "event") lex.events.set(`${sec.type}|${sec.name}`, sec)
  }
  // 触发词按词库书写顺序匹配（作者会靠顺序控制优先级）
  lex.triggers.sort((a, b) => a.line - b.line)
  return lex
}
