// 由 plugin/ts/txt_host/build.mjs 打包生成，改逻辑请改 txt_host/ 下的源码后重新打包。
// plugin/ts/txt_host/index.js
import fs4 from "node:fs";
import path3 from "node:path";
import { fileURLToPath } from "node:url";
import { definePlugin } from "../../src/core/pluginContext.js";
import { get_bot } from "../../src/core/botRegistry.js";

// plugin/ts/txt_host/lib/parser.js
import fs from "node:fs";
import path from "node:path";
var iconv = null;
try {
  iconv = (await import("iconv-lite")).default;
} catch {
  iconv = null;
}
var HEADER_TYPES = /* @__PURE__ */ new Set([
  "\u603B\u5904\u7406",
  "\u7FA4\u804A\u6D88\u606F",
  "\u79C1\u804A\u6D88\u606F",
  "\u79C1\u804A\u901A\u77E5",
  "\u7FA4\u901A\u77E5",
  "\u7CFB\u7EDF\u6D88\u606F",
  "\u5185\u90E8",
  "\u597D\u53CB\u6D88\u606F",
  "\u7FA4\u4E8B\u4EF6"
]);
var KEYWORD_NODES = {
  "\u8FD4\u56DE": "return",
  "\u4E2D\u65AD": "break",
  "\u7ED3\u675F": "return",
  "\u5982\u679C\u5C3E": "ifend"
};
function decodeBuffer(buf) {
  if (!buf || buf.length === 0) return "";
  if (buf.length >= 3 && buf[0] === 239 && buf[1] === 187 && buf[2] === 191) {
    return buf.subarray(3).toString("utf8");
  }
  const utf8 = buf.toString("utf8");
  if (!utf8.includes("\uFFFD")) return utf8;
  if (iconv) {
    try {
      return iconv.decode(buf, "gbk");
    } catch {
    }
  }
  return utf8;
}
function readLexiconText(file) {
  return decodeBuffer(fs.readFileSync(file));
}
function stripComment(line) {
  const s = line.replace(/\r$/, "");
  if (s.trim().startsWith("//")) return "";
  const i = s.indexOf("//");
  if (i > 0 && s[i - 1] !== ":" && (s[i - 1] === "$" || /\s/.test(s[i - 1]))) {
    return s.slice(0, i);
  }
  return s;
}
function splitAlternatives(line) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of line) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "|" && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}
var REGEX_META = /[\\^$.*+?()[\]{}]/;
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function buildTriggerPattern(alt) {
  if (!REGEX_META.test(alt)) {
    return { source: alt, re: new RegExp(`^${escapeRe(alt)}$`, "u"), exact: true };
  }
  try {
    return { source: alt, re: new RegExp(`^${alt}`, "u"), exact: false };
  } catch {
    return { source: alt, re: new RegExp(`^${escapeRe(alt)}`, "u"), exact: false };
  }
}
var ASSIGN_RE = /^([^\s:：%$[\]{}|]{1,3})[:：]([\s\S]*)$/u;
var RESERVED_NAMES = /* @__PURE__ */ new Set([
  "QQ",
  "\u6635\u79F0",
  "\u7FA4\u53F7",
  "\u7FA4\u540D",
  "\u8D26\u53F7",
  "Account",
  "Robot",
  "MsgId",
  "\u6D88\u606F\u6765\u6E90",
  "AtUin",
  "AtName",
  "\u4E3B\u4EBA",
  "\u7FA4\u4E3BQQ",
  "\u5F15\u64CE\u76EE\u5F55",
  "OpName",
  "Name",
  "Size",
  "MD5",
  "Id",
  "\u4E0A\u7EBF\u6A21\u5F0F",
  "\u4E0A\u7EBF\u6B21\u6570",
  "sxcs",
  "cjsj",
  "scxt",
  "sqdq",
  "\u65F6\u95F4\u6233\u79D2",
  "\u65F6\u95F4\u6233"
]);
function isTriggerLike(s) {
  if (!s) return false;
  if (s.startsWith("$")) return false;
  if (s.startsWith("\u5982\u679C")) return false;
  if (KEYWORD_NODES[s]) return false;
  if (ASSIGN_RE.test(s) && !RESERVED_NAMES.has(s.split(/[:：]/)[0])) return false;
  if (/^[=+\-*/<>]/.test(s)) return false;
  return true;
}
function classifyLine(raw, line) {
  const s = raw.trim();
  if (!s) return { t: "noop", line, raw };
  if (s.startsWith("//")) return { t: "noop", line, raw };
  if (s.length >= 2 && s.startsWith("$") && s.endsWith("$")) {
    const inner = s.slice(1, -1);
    const m = inner.match(/^([^\s$]+)\s*([\s\S]*)$/u);
    if (m) {
      const name = m[1];
      const rest = (m[2] ?? "").trim();
      return {
        t: "cmd",
        line,
        raw,
        name,
        args: rest ? rest.split(/\s+/) : [],
        rest
        // 原始参数串：$发送/$改 这类需要保留空格
      };
    }
    return { t: "noop", line, raw };
  }
  const ifm = s.match(/^如果[:：]([\s\S]*)$/u);
  if (ifm) return { t: "if", line, raw, expr: ifm[1] };
  const kw = KEYWORD_NODES[s];
  if (kw) return { t: kw, line, raw };
  const am = s.match(ASSIGN_RE);
  if (am && !RESERVED_NAMES.has(am[1])) return { t: "assign", line, raw, name: am[1], value: am[2] };
  return { t: "text", line, raw: s };
}
function parseLexicon(text, opts = {}) {
  const lines = text.split("\n");
  const lex = {
    name: opts.name ?? "\u672A\u547D\u540D\u8BCD\u5E93",
    file: opts.file ?? "",
    sections: [],
    triggers: [],
    internal: /* @__PURE__ */ new Map(),
    events: /* @__PURE__ */ new Map(),
    total: null,
    warnings: [],
    lineCount: lines.length
  };
  let cur = null;
  let pendingBreak = true;
  const newSection = (kind, type, name, line) => {
    const sec = { kind, type, name, line, body: [], nodes: null };
    lex.sections.push(sec);
    cur = sec;
    return sec;
  };
  for (let idx = 0; idx < lines.length; idx++) {
    const line = idx + 1;
    const raw = stripComment(lines[idx]);
    const s = raw.trim();
    if (!s) {
      pendingBreak = true;
      continue;
    }
    const hm = s.match(/^\[([^\]\n]{1,12})\][ \t]*([\s\S]*)$/u);
    if (hm && HEADER_TYPES.has(hm[1])) {
      const type = hm[1];
      const subject = (hm[2] ?? "").trim();
      if (type === "\u603B\u5904\u7406") {
        newSection("total", type, subject || type, line);
        lex.total = cur;
      } else if (type === "\u5185\u90E8") {
        if (!subject) lex.warnings.push(`\u7B2C ${line} \u884C\uFF1A[\u5185\u90E8] \u6BB5\u6CA1\u6709\u540D\u5B57`);
        newSection("internal", type, subject, line);
      } else {
        newSection("event", type, subject || type, line);
      }
      pendingBreak = false;
      continue;
    }
    if (pendingBreak && isTriggerLike(s)) {
      const sec = newSection("trigger", "\u89E6\u53D1\u8BCD", s, line);
      sec.alternatives = splitAlternatives(s);
      pendingBreak = false;
      continue;
    }
    if (!cur) {
      cur = newSection("text", "\u6587\u672C", "\uFF08\u6587\u4EF6\u5934\uFF09", line);
    }
    cur.body.push(classifyLine(raw, line));
    pendingBreak = false;
  }
  for (const sec of lex.sections) {
    buildSectionIndex(sec, lex);
  }
  return buildLexiconIndex(lex);
}
function buildSectionIndex(sec, lex) {
  const nodes = sec.body;
  const byLine = /* @__PURE__ */ new Map();
  nodes.forEach((n, i) => byLine.set(n.line, i));
  sec.byLine = byLine;
  const stack = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.t === "if") {
      stack.push(i);
    } else if (n.t === "ifend") {
      const open = stack.pop();
      if (open === void 0) {
        lex.warnings.push(`\u7B2C ${n.line} \u884C\uFF1A\u5982\u679C\u5C3E \u6CA1\u6709\u5BF9\u5E94\u7684 \u5982\u679C`);
        n.t = "noop";
        continue;
      }
      nodes[open].endIdx = i;
      n.t = "noop";
      n.owner = open;
    }
  }
  if (stack.length) {
    for (const open of stack) {
      nodes[open].endIdx = nodes.length;
      lex.warnings.push(`\u7B2C ${nodes[open].line} \u884C\uFF1A\u5982\u679C \u6CA1\u6709 \u5982\u679C\u5C3E\uFF0C\u6309\u6BB5\u5C3E\u5904\u7406`);
    }
  }
  if (sec.kind === "trigger") {
    sec.patterns = (sec.alternatives ?? [sec.name]).map(buildTriggerPattern);
    if (!sec.body.length) lex.warnings.push(`\u7B2C ${sec.line} \u884C\uFF1A\u89E6\u53D1\u8BCD\u6BB5\u300C${sec.name}\u300D\u6CA1\u6709\u5185\u5BB9`);
  }
}
function loadLexiconFile(file) {
  const text = readLexiconText(file);
  const name = path.basename(file).replace(/\.txt$/i, "");
  return parseLexicon(text, { name, file });
}
function findSectionByName(lex, name) {
  if (!name) return null;
  if (lex.internal.has(name)) return lex.internal.get(name);
  for (const sec of lex.sections) {
    if (sec.kind === "trigger" && sec.name === name) return sec;
    if (sec.kind === "event" && sec.name === name) return sec;
  }
  return null;
}
function matchTrigger(lex, text) {
  const s = String(text ?? "").trim();
  if (!s) return null;
  const variants = [s, `${s} `];
  for (const sec of lex.triggers) {
    for (const p of sec.patterns ?? []) {
      for (const v of variants) {
        const m = p.re.exec(v);
        if (m) return { sec, captures: m.slice(1), matched: m[0] };
      }
    }
  }
  return null;
}
function buildLexiconIndex(lex) {
  lex.triggers = [];
  lex.internal = /* @__PURE__ */ new Map();
  lex.events = /* @__PURE__ */ new Map();
  for (const sec of lex.sections) {
    if (sec.kind === "trigger") lex.triggers.push(sec);
    else if (sec.kind === "internal") lex.internal.set(sec.name, sec);
    else if (sec.kind === "event") lex.events.set(`${sec.type}|${sec.name}`, sec);
  }
  lex.triggers.sort((a, b) => a.line - b.line);
  return lex;
}

// plugin/ts/txt_host/lib/vm.js
import os from "node:os";
import fs2 from "node:fs";
var MAX_STEPS = 4e3;
var MAX_DEPTH = 12;
var MAX_SLEEP_TOTAL = 3e4;
function createWorld(lex, env) {
  return {
    lex,
    env,
    store: env.store,
    vars: /* @__PURE__ */ new Map(),
    out: "",
    aborted: false,
    discard: false,
    steps: 0,
    depth: 0,
    sleepTotal: 0,
    dispatched: false,
    captures: env.captures ?? [],
    args: env.args ?? [env.text ?? ""],
    missing: /* @__PURE__ */ new Map(),
    unmatched: [],
    errors: [],
    currentSection: null,
    trace: env.trace ? [] : null
  };
}
async function render(w, s) {
  if (s === null || s === void 0) return "";
  let out = String(s);
  if (out.includes("$")) out = await renderInline(w, out);
  out = substVars(w, out);
  if (out.includes("[")) out = expandArith(out);
  if (out.includes("[") && w.vars.size) out = expandIndex(w, out);
  return out.includes("%") ? substVars(w, out) : out;
}
function expandArith(s) {
  return String(s).replace(/\[([^[\]\n]{1,48})\]/gu, (all, inner) => {
    const t = inner.trim();
    if (!t || !/^[-+*/%().\d\s]+$/.test(t)) return all;
    const n = evalExpr(t);
    if (Number.isNaN(n)) return all;
    const r = Math.round(n * 1e6) / 1e6;
    return String(r);
  });
}
function expandIndex(w, s) {
  let out = s;
  for (let round = 0; round < 3; round++) {
    const next = out.replace(
      /(?<![%\w])([A-Za-z\u4e00-\u9fa5_]{1,4})\[([^[\]\n]{0,24})\](?:\[([^[\]\n]{1,24})\])?/gu,
      (all, name, idx, field) => {
        if (!w.vars.has(name)) return all;
        let data;
        try {
          data = JSON.parse(w.vars.get(name));
        } catch {
          return all;
        }
        const i = Number(idx);
        let cur = Array.isArray(data) ? Number.isInteger(i) ? data[i] : void 0 : data?.[idx];
        if (field !== void 0) {
          if (cur === void 0 || cur === null) return "";
          cur = typeof cur === "object" ? cur[field] : void 0;
        }
        if (cur === void 0 || cur === null) return "";
        return typeof cur === "object" ? JSON.stringify(cur) : String(cur);
      }
    );
    if (next === out) break;
    out = next;
  }
  return out;
}
async function renderInline(w, s) {
  let out = "";
  let i = 0;
  while (i < s.length) {
    const a = s.indexOf("$", i);
    if (a < 0) {
      out += s.slice(i);
      break;
    }
    const b = s.indexOf("$", a + 1);
    if (b < 0) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, a);
    out += await evalInline(w, s.slice(a + 1, b));
    i = b + 1;
  }
  return out;
}
function parseCommand(inner) {
  const t = String(inner ?? "").trim();
  if (!t) return null;
  const m = t.match(/^([^\s$]+)\s*([\s\S]*)$/u);
  if (!m) return null;
  const rest = (m[2] ?? "").trim();
  return { name: m[1], rest, args: rest ? rest.split(/\s+/) : [] };
}
async function evalInline(w, inner) {
  const node = parseCommand(inner);
  if (!node) return "";
  const r = await execCommand(w, node, { inline: true });
  return r === void 0 || r === null ? "" : String(r);
}
function substVars(w, s) {
  if (!s.includes("%")) return s;
  const t = s.includes("%%") ? s.replace(/%%/g, "%") : s;
  return t.replace(/%([^%\n]{1,24})%/g, (_, name) => resolveVar(w, name));
}
function pad(n) {
  return String(n).padStart(2, "0");
}
function resolveVar(w, name) {
  if (name === "\u65F6\u95F4\u6233\u79D2") return String(Math.floor(Date.now() / 1e3));
  if (name === "\u65F6\u95F4\u6233") return String(Date.now());
  if (name.startsWith("\u65F6\u95F4")) {
    const d = /* @__PURE__ */ new Date();
    const f = name.slice(2);
    if (f === "yyyy" || f === "YYYY") return String(d.getFullYear());
    if (f === "MM") return pad(d.getMonth() + 1);
    if (f === "dd") return pad(d.getDate());
    if (f === "HH") return pad(d.getHours());
    if (f === "mm") return pad(d.getMinutes());
    if (f === "ss") return pad(d.getSeconds());
    if (f === "\u5468") return "\u65E5\u4E00\u4E8C\u4E09\u56DB\u4E94\u516D"[d.getDay()];
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  const rm = name.match(/^随机数(\d+)-(\d+)$/u);
  if (rm) {
    const a = Number(rm[1]);
    const b2 = Number(rm[2]);
    const rnd = w.env.random ?? Math.random;
    return String(a + Math.floor(rnd() * (b2 - a + 1)));
  }
  const bm = name.match(/^括号(\d+)$/u);
  if (bm) return w.captures[Number(bm[1]) - 1] ?? "";
  const pm = name.match(/^参数-(\d+)$/u);
  if (pm) return w.args[Number(pm[1]) - 1] ?? "";
  if (w.vars.has(name)) return String(w.vars.get(name) ?? "");
  const b = w.env.builtins ?? {};
  if (b[name] !== void 0) return String(b[name] ?? "");
  return "";
}
function evalExpr(input) {
  const s = String(input).replace(/\s+/g, "");
  if (!s || !/^[-+*/%().\d]+$/.test(s)) return NaN;
  let i = 0;
  const peek = () => s[i];
  function primary() {
    if (peek() === "(") {
      i++;
      const v2 = expr();
      if (peek() === ")") i++;
      return v2;
    }
    if (peek() === "+" || peek() === "-") {
      const op = s[i++];
      const v2 = primary();
      return op === "-" ? -v2 : v2;
    }
    const start = i;
    while (i < s.length && /[\d.]/.test(s[i])) i++;
    const num = Number(s.slice(start, i));
    return Number.isNaN(num) ? NaN : num;
  }
  function term() {
    let v2 = primary();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = s[i++];
      const r = primary();
      v2 = op === "*" ? v2 * r : op === "/" ? v2 / r : v2 % r;
    }
    return v2;
  }
  function expr() {
    let v2 = term();
    while (peek() === "+" || peek() === "-") {
      const op = s[i++];
      const r = term();
      v2 = op === "+" ? v2 + r : v2 - r;
    }
    return v2;
  }
  const v = expr();
  return i === s.length ? v : NaN;
}
function val(v) {
  const s = String(v ?? "");
  const m = s.match(/^\[([\s\S]*)\]$/u);
  if (m) {
    const inner = m[1].trim();
    if (inner && /^[-+*/%().\d\s]+$/.test(inner)) {
      const n = evalExpr(inner);
      if (!Number.isNaN(n)) return String(n);
    }
  }
  return s;
}
function truthy(v) {
  const s = String(v ?? "").trim();
  if (!s) return false;
  if (s === "0") return false;
  if (/^(false|no|关|假|没有|无)$/i.test(s)) return false;
  return true;
}
function compareClause(w, clause) {
  const c = String(clause ?? "").trim();
  if (!c) return false;
  const m = c.match(/^(.*?)(==|!=|>=|<=|>|<)([\s\S]*)$/u);
  if (!m) return truthy(c);
  const l = m[1].trim();
  const op = m[2];
  const r = m[3].trim();
  const ln = Number(l);
  const rn = Number(r);
  const bothNum = l !== "" && r !== "" && !Number.isNaN(ln) && !Number.isNaN(rn);
  switch (op) {
    case "==":
      return bothNum ? ln === rn : l === r;
    case "!=":
      return bothNum ? ln !== rn : l !== r;
    case ">":
      return bothNum ? ln > rn : l > r;
    case "<":
      return bothNum ? ln < rn : l < r;
    case ">=":
      return bothNum ? ln >= rn : l >= r;
    case "<=":
      return bothNum ? ln <= rn : l <= r;
    default:
      return false;
  }
}
async function evalCond(w, expr) {
  const s = (await render(w, expr)).trim();
  if (!s) return false;
  for (const orPart of s.split("|")) {
    let all = true;
    for (const andPart of orPart.split("&")) {
      if (!compareClause(w, andPart)) {
        all = false;
        break;
      }
    }
    if (all) return true;
  }
  return false;
}
function toSegments(text) {
  const out = [];
  const s = String(text ?? "").replace(/\\n/g, "\n");
  const re = /±(img|at)=([^±\n]+)±/gu;
  let last = 0;
  let m;
  while (m = re.exec(s)) {
    const before = s.slice(last, m.index);
    if (before) out.push({ type: "text", data: { text: before } });
    if (m[1] === "img") out.push({ type: "image", data: { file: m[2].trim() } });
    else out.push({ type: "at", data: { qq: m[2].trim() } });
    last = m.index + m[0].length;
  }
  const tail = s.slice(last);
  if (tail) out.push({ type: "text", data: { text: tail } });
  return out.filter((x) => !(x.type === "text" && !String(x.data.text ?? "").trim()));
}
async function flush(w) {
  if (!w.out.trim()) {
    w.out = "";
    return;
  }
  const text = w.out;
  w.out = "";
  try {
    await w.env.io.send(toSegments(text), w);
  } catch (e) {
    w.errors.push(`\u53D1\u9001\u5931\u8D25\uFF1A${e?.message ?? e}`);
  }
}
async function runSection(w, sec, opts = {}) {
  if (!sec || w.aborted) return;
  if (w.depth >= MAX_DEPTH) {
    w.errors.push(`\u8C03\u7528\u5C42\u7EA7\u8D85\u8FC7 ${MAX_DEPTH}\uFF1A${sec.name}`);
    return;
  }
  w.depth++;
  const prev = w.currentSection;
  w.currentSection = sec;
  const body = sec.body ?? [];
  let i = 0;
  try {
    while (i < body.length) {
      if (w.aborted) break;
      if (++w.steps > MAX_STEPS) {
        w.errors.push(`\u6B65\u6570\u8D85\u8FC7 ${MAX_STEPS}\uFF08${sec.name} \u7B2C ${body[i]?.line} \u884C\uFF09\uFF0C\u5DF2\u4E2D\u6B62\uFF0C\u68C0\u67E5 $\u8DF3\u8F6C \u6B7B\u5FAA\u73AF`);
        w.aborted = true;
        break;
      }
      const node = body[i];
      if (w.trace) w.trace.push(node.line);
      if (node.t === "if") {
        const ok = await evalCond(w, node.expr);
        if (ok) i++;
        else if (node.endIdx === void 0 || node.endIdx >= body.length) break;
        else i = node.endIdx + 1;
        continue;
      }
      if (node.t === "return") break;
      if (node.t === "break") {
        w.aborted = true;
        break;
      }
      if (node.t === "noop") {
        i++;
        continue;
      }
      if (node.t === "text") {
        w.out += await render(w, node.raw);
        i++;
        continue;
      }
      if (node.t === "assign") {
        const v = await render(w, node.value);
        w.vars.set(node.name, val(v));
        i++;
        continue;
      }
      if (node.t === "cmd") {
        const r = await execCommand(w, node);
        if (r && typeof r === "object" && typeof r.jumpToLine === "number") {
          if (r.jumpToLine <= body[0].line) {
            i = 0;
          } else {
            const j = body.findIndex((n) => n.line >= r.jumpToLine);
            if (j < 0) break;
            i = j;
          }
          continue;
        }
        if (typeof r === "string" && r !== "") w.out += r;
        i++;
        continue;
      }
      i++;
    }
  } finally {
    w.depth--;
    w.currentSection = prev;
  }
}
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function safeApi(w, action, params) {
  try {
    return await w.env.io.api(action, params);
  } catch (e) {
    w.errors.push(`API ${action} \u5931\u8D25\uFF1A${e?.message ?? e}`);
    return null;
  }
}
var COMMANDS = {
  // 存储
  \u8BFB: (w, n, a) => w.store.read(a[0], a[1], a.slice(2).join(" ")),
  \u5199: (w, n, a) => {
    w.store.write(a[0], a[1], a.slice(2).join(" "));
    return "";
  },
  // 存在 A B：B 是否在 A 里（A 可以是 JSON 数组/列表字符串/单个值）
  // 依据：$存在 %管% %AtUin%$（是否管理员）、$存在 %AtUin% %Account%$（是不是自己）
  \u5B58\u5728: (w, n, a) => {
    const hay = String(a[0] ?? "");
    const needle = String(a[1] ?? "");
    if (!needle) return "false";
    if (hay === needle) return "true";
    try {
      const data = JSON.parse(hay);
      if (Array.isArray(data)) return data.map((x) => String(typeof x === "object" ? x.Uin ?? x.uin ?? x.id ?? "" : x)).includes(needle) ? "true" : "false";
      if (data && typeof data === "object") return Object.prototype.hasOwnProperty.call(data, needle) ? "true" : "false";
    } catch {
    }
    return hay.split(/[\s,，|、]+/).includes(needle) ? "true" : "false";
  },
  \u5220\u9664: (w, n, a) => {
    if (a.length <= 1) return w.store.delFile(a[0]) ? "1" : "0";
    return w.store.del(a[0], a[1]) ? "1" : "0";
  },
  // 键列表 = 列表型数据库（.db 一行一项）：添加 / 删除 / 数量 / 清空 / 列表 / 列表存在[精确] / 存在
  \u952E\u5217\u8868: (w, n, a) => {
    const file = a[0];
    const mode = String(a[1] ?? "");
    if (!file) return "";
    if (mode === "\u6570\u91CF") return String(w.store.listCount(file));
    if (mode === "\u6E05\u7A7A") {
      w.store.listClear(file);
      return "";
    }
    if (mode === "\u5217\u8868") {
      const arg = a.slice(2).join(" ");
      if (!arg) return "";
      const items = w.store.list(file);
      if (/\[(序|键|值|名)\]/u.test(arg)) {
        return items.map(
          (k, i) => arg.replace(/\[序\]/gu, String(i + 1)).replace(/\[键\]/gu, k).replace(/\[值\]/gu, k).replace(/\[名\]/gu, k)
        ).join("\n");
      }
      if (/^[^\s[\]{}]{1,12}$/u.test(arg)) w.vars.set(arg, JSON.stringify(items));
      return "";
    }
    if (/^(添加|加入|增加|拉|拉黑)$/u.test(mode)) {
      w.store.listAdd(file, a.slice(2).join(" "));
      return "";
    }
    if (/^(删除|移除|删|取消拉黑|解除)$/u.test(mode)) {
      w.store.listDel(file, a.slice(2).join(" "));
      return "";
    }
    if (mode.startsWith("\u5217\u8868\u5B58\u5728")) {
      const exact = mode.includes("\u7CBE\u786E");
      return w.store.listHas(file, a.slice(2).join(" "), exact) ? "1" : "0";
    }
    if (mode === "\u5B58\u5728") return w.store.listHas(file, a.slice(2).join(" "), true) ? "1" : "0";
    return "";
  },
  // 流程
  \u8C03\u7528: async (w, n, a) => {
    let delay = 0;
    let name = a[0];
    let extra = a.slice(1);
    if (/^\d+$/.test(String(a[0] ?? ""))) {
      delay = Number(a[0]);
      name = a[1];
      extra = a.slice(2);
    }
    if (delay > 0) {
      const use = Math.min(delay, MAX_SLEEP_TOTAL - w.sleepTotal);
      if (use > 0) {
        w.sleepTotal += use;
        await sleep(use);
      }
    }
    await callSection(w, name, extra);
    return "";
  },
  \u56DE\u8C03: async (w, n, a) => {
    let name = a[0];
    let extra = a.slice(1);
    if (/^\d+$/.test(String(a[0] ?? ""))) {
      name = a[1];
      extra = a.slice(2);
    }
    await callSection(w, name, extra);
    return "";
  },
  \u4E2D\u65AD: (w) => {
    w.aborted = true;
    return "";
  },
  \u8DF3\u8F6C: (w, n, a) => {
    const step = Number(a[0] ?? 0);
    if (!Number.isFinite(step) || step === 0) return "";
    return { jumpToLine: n.line + step };
  },
  \u5FAA\u73AF: (w, n, a) => {
    const from = Number(a[0] ?? 1);
    const to = Number(a[1] ?? 0);
    w.vars.set("\u5FAA\u73AF\u7D22", String(Number.isFinite(from) ? from : 1));
    w.vars.set("\u5FAA\u73AF\u7EC8", String(Number.isFinite(to) ? to : 0));
    return "";
  },
  \u4F11\u7720: async (w, n, a) => {
    const ms = Math.min(Number(a[0] ?? 0) || 0, MAX_SLEEP_TOTAL - w.sleepTotal);
    if (ms > 0) {
      w.sleepTotal += ms;
      await sleep(ms);
    }
    return "";
  },
  // 输出
  \u56FE\u7247: (w, n, a) => `\xB1img=${a.join(" ")}\xB1`,
  \u827E\u7279: (w, n, a) => `\xB1at=${a[0]}\xB1`,
  \u53D1\u9001: async (w, n) => {
    if (!n.rest) {
      await flush(w);
      return "";
    }
    const line = await render(w, n.rest);
    const parts = line.split(/\s+/);
    const scene = parts[0] === "\u79C1\u804A" ? "private" : "group";
    const kind = parts[1] ?? "msg";
    const target = parts[2];
    const payload = parts.slice(3).join(" ");
    const segs = kind === "img" || kind === "image" ? [{ type: "image", data: { file: payload } }] : [{ type: "text", data: { text: payload } }];
    await w.env.io.sendTo(scene, target, segs, w);
    return "";
  },
  \u8D5E: async (w, n, a) => {
    await safeApi(w, "send_like", { user_id: String(a[0] ?? ""), times: Number(a[1] ?? 1) });
    return "";
  },
  \u7981: async (w, n, a) => {
    if (!w.env.caps?.canMuteMember) return "";
    await safeApi(w, "set_group_ban", {
      group_id: String(a[0] ?? ""),
      user_id: String(a[1] ?? ""),
      duration: Number(a[2] ?? 60)
    });
    return "";
  },
  \u8E22: async (w, n, a) => {
    if (!w.env.caps?.canKickMember) return "";
    await safeApi(w, "set_group_kick", { group_id: String(a[0] ?? ""), user_id: String(a[1] ?? "") });
    return "";
  },
  // 撤回：$撤回 消息id$ 或 $撤回 群聊 群号 消息id$
  \u64A4\u56DE: async (w, n, a) => {
    const msgId = String(a.length >= 3 ? a[2] : a[0] ?? "");
    if (!msgId) return "";
    await safeApi(w, "delete_msg", { message_id: msgId });
    return "";
  },
  // 全体禁言：$全体禁言 开 群号$ / $全体禁言 关 群号$
  \u5168\u4F53\u7981\u8A00: async (w, n, a) => {
    const flag = String(a[0] ?? "");
    const group = String(a[1] ?? a[0] ?? "");
    const enable = /^(开|开启|1|true|on)$/i.test(flag) || flag === "";
    await safeApi(w, "set_group_whole_ban", { group_id: group, enable });
    return "";
  },
  // 群通知：处理加群请求/邀请（$群通知 %MsgId% 拒绝 理由$）
  \u7FA4\u901A\u77E5: async (w, n, a) => {
    const flag = String(a[0] ?? "");
    const action = String(a[1] ?? "");
    const reason = a.slice(2).join(" ");
    const approve = /^(同意|通过|accept|agree)$/i.test(action);
    await safeApi(w, "set_group_add_request", { flag, sub_type: "add", approve, reason });
    return "";
  },
  \u6539: async (w, n, a) => {
    await safeApi(w, "set_group_card", {
      group_id: String(a[0] ?? ""),
      user_id: String(a[1] ?? ""),
      card: a.slice(2).join(" ")
    });
    return "";
  },
  // 权限
  \u4E3B\u4EBA: (w, n, a) => (w.env.masters ?? []).includes(String(a[0] ?? "")) ? "1" : "0",
  \u7BA1\u7406\u5458: async (w, n, a) => {
    const r = await safeApi(w, "get_group_member_info", {
      group_id: String(a[0] ?? ""),
      user_id: String(a[1] ?? ""),
      no_cache: true
    });
    const role = r?.role ?? r?.data?.role ?? "";
    return role === "admin" || role === "owner" ? "1" : "0";
  },
  // 文本处理
  \u66FF\u6362: (w, n, a) => {
    const src = String(a[0] ?? "");
    const find = String(a[1] ?? "");
    const rep = a.slice(2).join(" ");
    if (!find) return src;
    let out = src.split(find).join(rep);
    if (find === "\\n" || find === "n") out = src.split("\n").join(rep);
    return out;
  },
  \u5C0F\u5199: (w, n, a) => String(a[0] ?? "").toLowerCase(),
  \u5927\u5199: (w, n, a) => String(a[0] ?? "").toUpperCase(),
  \u5B57\u7B26\u957F\u5EA6: (w, n, a) => String(String(a[0] ?? "").length),
  \u53D6\u53D8\u91CF: (w, n, a) => w.vars.has(a[0]) ? String(w.vars.get(a[0])) : "",
  // JSON：添加/删除 会直接改变量，长度/包含 返回值
  JSON: (w, n, a) => {
    const sub = String(a[0] ?? "");
    const ref = String(a[1] ?? "");
    const readArr = () => {
      let d;
      try {
        d = JSON.parse(w.vars.get(ref) ?? "[]");
      } catch {
        d = [];
      }
      return Array.isArray(d) ? d : [];
    };
    if (sub === "\u6DFB\u52A0") {
      const arr = readArr();
      const raw2 = a.slice(2).join(" ");
      let item = raw2;
      try {
        item = JSON.parse(raw2);
      } catch {
      }
      arr.push(item);
      w.vars.set(ref, JSON.stringify(arr));
      return "";
    }
    if (sub === "\u5220\u9664") {
      const arr = readArr();
      const idx = Number(a[2]);
      if (Number.isInteger(idx) && idx >= 0) arr.splice(idx, 1);
      w.vars.set(ref, JSON.stringify(arr));
      return "";
    }
    const raw = w.vars.has(ref) ? w.vars.get(ref) : ref;
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      data = raw;
    }
    if (sub === "\u957F\u5EA6") {
      if (Array.isArray(data)) return String(data.length);
      if (data && typeof data === "object") return String(Object.keys(data).length);
      return String(String(data ?? "").length);
    }
    if (sub === "\u5305\u542B") {
      const want = String(a[2] ?? "");
      if (Array.isArray(data)) return data.map(String).includes(want) ? "1" : "0";
      if (data && typeof data === "object") return Object.prototype.hasOwnProperty.call(data, want) ? "1" : "0";
      return String(data ?? "").includes(want) ? "1" : "0";
    }
    return "";
  },
  // 时间
  \u65F6\u95F4\u6233\u79D2: () => String(Math.floor(Date.now() / 1e3)),
  // 网络
  \u8BBF\u95EE: async (w, n, a) => {
    const url = a.join(" ");
    if (!/^https?:\/\//i.test(url)) return "";
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8e3);
      const r = await fetch(url, { signal: ctrl.signal });
      clearTimeout(t);
      const text = await r.text();
      return text.slice(0, 2e3);
    } catch (e) {
      w.errors.push(`$\u8BBF\u95EE \u5931\u8D25\uFF1A${url} ${e?.message ?? e}`);
      return "";
    }
  },
  // ── 下面这批是第二波补的：群列表 / 成员 / 消息统计 / 杂项 ──
  \u56FE: (w, n, a) => `\xB1img=${a.join(" ")}\xB1`,
  \u827E\u7279\u5168\u4F53\u6210\u5458: () => "\xB1at=all\xB1",
  \u968F\u673A\u6570: (w, n, a) => {
    const lo = Number(a[0] ?? 0);
    const hi = Number(a[1] ?? 0);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return "0";
    const min = Math.min(lo, hi);
    const max = Math.max(lo, hi);
    const rnd = w.env.random ?? Math.random;
    return String(min + Math.floor(rnd() * (max - min + 1)));
  },
  // 当前消息里有几个 @ / 有没有 @
  GetMsgSize: (w, n, a) => {
    const ref = String(a[0] ?? "");
    const field = String(a[1] ?? "");
    if (ref === "AtUin" || ref === "AtName") return String((w.env.builtins?.AtUins ?? []).length);
    if (ref === "Url" || field === "Url") return String(urlsOf(w).length);
    const arr = asArray(w, ref);
    return String(arr.length);
  },
  HasMsg: (w, n, a) => {
    const ref = String(a[0] ?? "");
    if (ref === "AtUin" || ref === "AtName") return (w.env.builtins?.AtUins ?? []).length > 0 ? "true" : "false";
    return asArray(w, ref).length > 0 ? "true" : "false";
  },
  GetMsg: (w, n, a) => {
    const ref = String(a[0] ?? "");
    if (/^\d+$/.test(ref)) {
      const i2 = Number(ref);
      const field2 = String(a[1] ?? "");
      if (field2 === "Url") return urlsOf(w)[i2] ?? "";
      return "";
    }
    const arr = asArray(w, ref);
    const i = Number(a[1] ?? 0);
    const field = String(a[2] ?? "");
    const item = arr[i];
    if (item === void 0 || item === null) return "";
    if (!field) return typeof item === "object" ? JSON.stringify(item) : String(item);
    const v = typeof item === "object" ? item[field] : void 0;
    return v === void 0 || v === null ? "" : String(v);
  },
  \u5B58\u5728\u6D88\u606F: (w, n, a) => {
    const kind = String(a[0] ?? "");
    const segs = w.env.segments ?? [];
    const has = (t) => segs.some((s) => String(s?.type) === t);
    if (kind === "Img" || kind === "\u56FE\u7247") return has("image") ? "true" : "false";
    if (kind === "Video") return has("video") ? "true" : "false";
    if (kind === "File") return has("file") ? "true" : "false";
    if (kind === "Record") return has("record") ? "true" : "false";
    return "false";
  },
  \u6D88\u606F\u6570\u91CF: (w, n, a) => {
    const ref = String(a[0] ?? "");
    const field = String(a[1] ?? "");
    if (ref === "Url" || field === "Url") return String(urlsOf(w).length);
    return String(asArray(w, ref).length);
  },
  \u83B7\u53D6\u6D88\u606F: (w, n, a) => {
    const ref = String(a[0] ?? "");
    if (/^\d+$/.test(ref)) {
      const i2 = Number(ref);
      const field2 = String(a[1] ?? "");
      if (field2 === "Url") return urlsOf(w)[i2] ?? "";
      return "";
    }
    const arr = asArray(w, ref);
    const i = Number(a[1] ?? 0);
    const item = arr[i];
    if (item === void 0 || item === null) return "";
    const field = String(a[2] ?? "");
    if (!field) return typeof item === "object" ? JSON.stringify(item) : String(item);
    const v = typeof item === "object" ? item[field] : void 0;
    return v === void 0 || v === null ? "" : String(v);
  },
  // 群列表：$GroupListGet A$ → A 是 [{GroupId}]
  GroupListGet: (w, n, a) => {
    const varName = String(a[0] ?? "");
    const list = (w.env.io.groups?.() ?? []).map((id) => ({ GroupId: String(id) }));
    if (varName) w.vars.set(varName, JSON.stringify(list));
    return "";
  },
  // 成员列表：$GroupMemberListGet 群号 Refresh A$
  GroupMemberListGet: async (w, n, a) => {
    const group = String(a[0] ?? "");
    const varName = String(a[a.length - 1] ?? "");
    const list = await membersOf(w, group);
    if (varName && varName !== group) w.vars.set(varName, JSON.stringify(list));
    return "";
  },
  \u7FA4\u804A\u7BA1\u7406\u5458\u5217\u8868: async (w, n, a) => {
    const group = String(a[0] ?? "");
    const varName = String(a[1] ?? "");
    const list = (await membersOf(w, group)).filter((m) => m.Role === "admin" || m.Role === "owner");
    if (varName) w.vars.set(varName, JSON.stringify(list.map((m) => m.Uin)));
    return "";
  },
  \u7FA4\u804A\u6210\u5458\u6635\u79F0: async (w, n, a) => {
    const group = String(a[0] ?? "");
    const qq = String(a[1] ?? "");
    const hit = (await membersOf(w, group)).find((m) => String(m.Uin) === qq);
    return hit ? String(hit.Nick ?? qq) : qq;
  },
  \u7FA4\u804A\u7981\u8A00\u5217\u8868: () => "",
  \u7FA4\u804A\u6253\u5361: () => "",
  \u6807\u7B7E\u8DF3\u8F6C: () => "",
  \u8BCD\u5E93\u91CD\u8F7D: async (w) => {
    await w.env.io.reload?.();
    return "";
  },
  GroupModifyAdmin: async (w, n, a) => {
    const group = String(a[0] ?? "");
    const act = String(a[1] ?? "");
    const qq = String(a[2] ?? "");
    await safeApi(w, "set_group_admin", { group_id: group, user_id: qq, enable: /add|设|增/i.test(act) });
    return "";
  },
  \u6539\u4E13\u5C5E: async (w, n, a) => {
    await safeApi(w, "set_group_card", { group_id: String(a[0] ?? ""), user_id: String(a[1] ?? ""), card: a.slice(2).join(" ") });
    return "";
  },
  \u89E3\u6563\u7FA4\u804A: async (w, n, a) => {
    await safeApi(w, "set_group_leave", { group_id: String(a[0] ?? ""), is_dismiss: true });
    return "";
  },
  \u4FEE\u6539\u7528\u6237\u6635\u79F0: () => "",
  \u4FEE\u6539\u7528\u6237\u5934\u50CF: () => "",
  \u7FA4\u804A\u89C6\u9891: () => "",
  \u7FA4\u804A\u7981\u8A00: () => "",
  // SEC 会话：手机框架用它取机器信息，这里把其中几个变量填上，免得运行状态全是空白
  SEC\u4F1A\u8BDD: (w) => {
    w.vars.set("sxcs", "1");
    w.vars.set("cjsj", (/* @__PURE__ */ new Date()).toISOString().slice(0, 19).replace("T", " "));
    w.vars.set("scxt", os.type());
    w.vars.set("sqdq", os.hostname());
    return "";
  },
  // 引擎自身属性（运行状态段用）
  prop: (w, n, a) => {
    const key = String(a[0] ?? "");
    const mem = process.memoryUsage();
    const mb = (v) => (v / 1024 / 1024).toFixed(1);
    if (key === "\u5185\u5B58\u5229\u7528") return (mem.heapUsed / mem.heapTotal * 100).toFixed(1);
    if (key === "\u5185\u5B58\u53EF\u7528") return String(mem.heapTotal - mem.heapUsed);
    if (key === "\u5185\u5B58\u603B\u5171") return String(mem.heapTotal);
    if (key === "\u50A8\u5B58\u53EF\u7528" || key === "\u50A8\u5B58\u603B\u5171") {
      try {
        const st = fs2.statfsSync(w.env.engineDir ?? process.cwd());
        const gb = st.bsize * st.bavail / 1024 ** 3;
        const total = st.bsize * st.blocks / 1024 ** 3;
        return (key === "\u50A8\u5B58\u53EF\u7528" ? gb : total).toFixed(1);
      } catch {
        return "";
      }
    }
    if (key === "\u7F51\u7EDC\u7C7B\u578B") return "\u5C40\u57DF\u7F51";
    if (key === "\u5904\u7406\u5668\u5229\u7528") return os.loadavg()[0].toFixed(1);
    if (key === "\u5904\u7406\u5668\u6E29\u5EA6") return "";
    if (key === "\u5904\u7406\u5668\u67B6\u6784") return os.arch();
    if (key === "\u5904\u7406\u5668\u6838\u5FC3") return String(os.cpus().length);
    if (key === "\u5904\u7406\u5668\u7EBF\u7A0B") return String(os.cpus().length);
    return "";
  },
  // 正则取括号：$取括号 文本 ^([^.]+)$
  \u53D6\u62EC\u53F7: (w, n, a) => {
    const src = String(a[0] ?? "");
    const re = a.slice(1).join(" ");
    try {
      const m = new RegExp(re).exec(src);
      return m ? String(m[1] ?? m[0] ?? "") : "";
    } catch {
      return "";
    }
  },
  // 取中间：$取中间 文本 [ ]$
  \u53D6\u4E2D\u95F4: (w, n, a) => {
    const src = String(a[0] ?? "");
    const left = String(a[1] ?? "");
    const right = String(a[2] ?? "");
    const i = src.indexOf(left);
    if (i < 0) return "";
    const j = src.indexOf(right, i + left.length);
    if (j < 0) return src.slice(i + left.length);
    return src.slice(i + left.length, j);
  }
};
function asArray(w, ref) {
  const name = String(ref ?? "");
  const raw = w.vars.has(name) ? w.vars.get(name) : name;
  try {
    const d = JSON.parse(raw);
    return Array.isArray(d) ? d : [];
  } catch {
    return [];
  }
}
function urlsOf(w) {
  const text = String(w.env.text ?? "");
  return text.match(/https?:\/\/[^\s，,、"'）)】]+/gu) ?? [];
}
async function membersOf(w, group) {
  const cache = w.env.io.members;
  if (typeof cache !== "function") return [];
  try {
    const list = await cache(group);
    return Array.isArray(list) ? list : [];
  } catch (e) {
    w.errors.push(`$\u6210\u5458\u5217\u8868 \u5931\u8D25\uFF1A${e?.message ?? e}`);
    return [];
  }
}
async function callSection(w, name, extra) {
  if (!name) return;
  let target = findSectionByName(w.lex, name);
  if (!target) {
    const hit = matchTrigger(w.lex, name);
    if (hit) {
      target = hit.sec;
      if (hit.captures.length) w.captures = hit.captures;
    }
  }
  if (!target) {
    w.unmatched.push(String(name));
    return;
  }
  if (target.kind === "trigger" || target.kind === "event") w.dispatched = true;
  const prevArgs = w.args;
  if (extra && extra.length) w.args = extra;
  try {
    await runSection(w, target);
  } finally {
    w.args = prevArgs;
  }
}
async function execCommand(w, node, opts = {}) {
  const name = node.name;
  const fn = COMMANDS[name];
  if (!fn) {
    w.missing.set(name, (w.missing.get(name) ?? 0) + 1);
    return "";
  }
  const args = [];
  for (const raw of node.args ?? []) args.push(await render(w, raw));
  const rendered = args.map(val);
  try {
    return await fn(w, node, rendered, opts);
  } catch (e) {
    w.errors.push(`$${name} \u6267\u884C\u5931\u8D25\uFF1A${e?.message ?? e}`);
    return "";
  }
}
function report(w) {
  return {
    dispatched: w.dispatched,
    aborted: w.aborted,
    errors: w.errors,
    unmatched: w.unmatched.slice(0, 20),
    missing: [...w.missing.entries()].map(([name, count]) => ({ name, count })),
    steps: w.steps,
    trace: w.trace,
    section: w.currentSection?.name ?? ""
  };
}
async function handleMessage(lex, env) {
  const w = createWorld(lex, env);
  if (lex.total) {
    await runSection(w, lex.total);
    if (w.dispatched) {
      await flush(w);
      return report(w);
    }
    if (w.aborted) {
      await flush(w);
      return report(w);
    }
  }
  if (!w.aborted) {
    const hit = matchTrigger(lex, env.text);
    if (hit) {
      w.captures = hit.captures;
      await runSection(w, hit.sec);
      w.dispatched = true;
    }
  }
  await flush(w);
  return report(w);
}
async function handleEventSection(lex, env, type, subject) {
  const sec = lex.events.get(`${type}|${subject}`);
  if (!sec) return null;
  const w = createWorld(lex, env);
  w.dispatched = true;
  await runSection(w, sec);
  if (!w.discard) await flush(w);
  return report(w);
}

// plugin/ts/txt_host/lib/store.js
import fs3 from "node:fs";
import path2 from "node:path";
function enc(v) {
  return String(v ?? "").replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\r/g, "").replace(/\n/g, "\\n");
}
function dec(v) {
  return String(v ?? "").replace(/\\(\\|t|n)/g, (_, c) => c === "t" ? "	" : c === "n" ? "\n" : "\\");
}
var LexiconStore = class {
  // root：这个词库的最大目录（app/<词库名>），所有读写都被限制在它里面
  constructor(root) {
    this.root = path2.resolve(root);
    fs3.mkdirSync(this.root, { recursive: true });
    this.cache = /* @__PURE__ */ new Map();
  }
  // 路径越界检查：任何解析后跑出 root 的路径都直接拒绝
  // 词库里 %引擎目录%/xxx 会传绝对路径进来，落在 root 内的放行
  resolve(file) {
    const raw = String(file ?? "").replace(/^[\\/]+/, "");
    const p = path2.isAbsolute(raw) ? path2.normalize(raw) : path2.resolve(this.root, raw);
    const rootWithSep = this.root.endsWith(path2.sep) ? this.root : this.root + path2.sep;
    if (p !== this.root && !p.startsWith(rootWithSep)) {
      throw new Error(`\u8BCD\u5E93\u8DEF\u5F84\u8D8A\u754C\uFF1A${file}`);
    }
    return p;
  }
  load(file) {
    const p = this.resolve(file);
    let st = null;
    try {
      st = fs3.statSync(p);
    } catch {
      return { path: p, map: /* @__PURE__ */ new Map(), st: null };
    }
    const cached = this.cache.get(p);
    if (cached && cached.mtimeMs === st.mtimeMs) return { path: p, map: cached.map, st };
    const map = /* @__PURE__ */ new Map();
    let text = "";
    try {
      text = fs3.readFileSync(p, "utf8");
    } catch {
      text = "";
    }
    for (const line of text.split("\n")) {
      if (!line) continue;
      const tab = line.indexOf("	");
      if (tab >= 0) {
        map.set(dec(line.slice(0, tab)), dec(line.slice(tab + 1)));
      } else {
        const eq = line.indexOf("=");
        if (eq > 0) map.set(line.slice(0, eq), line.slice(eq + 1));
        else map.set(line, "");
      }
    }
    this.cache.set(p, { mtimeMs: st.mtimeMs, map });
    return { path: p, map, st };
  }
  read(file, key, def = "") {
    const { map } = this.load(file);
    const k = String(key ?? "");
    return map.has(k) ? map.get(k) : def;
  }
  write(file, key, value) {
    const { path: p, map } = this.load(file);
    map.set(String(key ?? ""), String(value ?? ""));
    fs3.mkdirSync(path2.dirname(p), { recursive: true });
    const body = [...map.entries()].map(([k, v]) => `${enc(k)}	${enc(v)}`).join("\n") + "\n";
    const tmp = p + ".tmp";
    fs3.writeFileSync(tmp, body, "utf8");
    fs3.renameSync(tmp, p);
    const st = fs3.statSync(p);
    this.cache.set(p, { mtimeMs: st.mtimeMs, map });
    return true;
  }
  keys(file) {
    return [...this.load(file).map.keys()];
  }
  has(file, key) {
    return this.load(file).map.has(String(key ?? ""));
  }
  del(file, key) {
    const { path: p, map } = this.load(file);
    if (!map.delete(String(key ?? ""))) return false;
    fs3.mkdirSync(path2.dirname(p), { recursive: true });
    fs3.writeFileSync(p, [...map.entries()].map(([k, v]) => `${enc(k)}	${enc(v)}`).join("\n") + "\n", "utf8");
    this.cache.delete(p);
    return true;
  }
  // 删除整个文件（词库里 $删除 %引擎目录%/xxx 只给一个参数时用）
  delFile(file) {
    const p = this.resolve(file);
    this.cache.delete(p);
    if (!fs3.existsSync(p)) return false;
    fs3.rmSync(p, { force: true });
    return true;
  }
  // ── 列表型数据库（$键列表 的 .db 文件）─────────────────────
  // 一行一项，保持顺序；和键值文件（键\t值）用同一套落盘位置。
  list(file) {
    const p = this.resolve(file);
    let text = "";
    try {
      text = fs3.readFileSync(p, "utf8");
    } catch {
      return [];
    }
    return text.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l !== "").map((l) => l.includes("	") ? dec(l.slice(0, l.indexOf("	"))) : dec(l));
  }
  listWrite(file, items) {
    const p = this.resolve(file);
    fs3.mkdirSync(path2.dirname(p), { recursive: true });
    const body = items.map((i) => enc(i)).join("\n");
    fs3.writeFileSync(p, body ? body + "\n" : "", "utf8");
    this.cache.delete(p);
    return true;
  }
  listAdd(file, item) {
    const items = this.list(file);
    const v = String(item ?? "");
    if (items.includes(v)) return false;
    items.push(v);
    this.listWrite(file, items);
    return true;
  }
  listDel(file, item) {
    const items = this.list(file);
    const v = String(item ?? "");
    const next = items.filter((i) => i !== v);
    if (next.length === items.length) return false;
    this.listWrite(file, next);
    return true;
  }
  listClear(file) {
    return this.listWrite(file, []);
  }
  listHas(file, item, exact = true) {
    const v = String(item ?? "");
    const items = this.list(file);
    return exact ? items.includes(v) : items.some((i) => i.includes(v));
  }
  listCount(file) {
    return this.list(file).length;
  }
};

// plugin/ts/txt_host/index.js
var HERE = path3.dirname(fileURLToPath(import.meta.url));
function findAppRoot() {
  let dir = HERE;
  for (let i = 0; i < 8; i++) {
    if (fs4.existsSync(path3.join(dir, "src", "index.js")) && fs4.existsSync(path3.join(dir, "plugin"))) return dir;
    const up = path3.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path3.resolve(HERE, "../../..");
}
function readJson(file, def) {
  try {
    return JSON.parse(fs4.readFileSync(file, "utf8"));
  } catch {
    return def;
  }
}
function writeJson(file, data) {
  fs4.mkdirSync(path3.dirname(file), { recursive: true });
  fs4.writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
}
function describeEvent(event) {
  const segs = Array.isArray(event.message) ? event.message : [];
  let text = "";
  const atUins = [];
  const atNames = [];
  let hasImage = false;
  let hasFile = false;
  for (const seg of segs) {
    const t = String(seg?.type ?? "");
    if (t === "text") text += String(seg.data?.text ?? "");
    else if (t === "at") {
      const qq = String(seg.data?.qq ?? seg.data?.user_id ?? seg.data?.id ?? "");
      const name = String(seg.data?.name ?? qq);
      if (qq && qq !== "all") {
        atUins.push(qq);
        atNames.push(name);
      }
      text += `@${name}`;
    } else if (t === "image") hasImage = true;
    else if (t === "file") hasFile = true;
  }
  const raw = event.raw ?? {};
  const sender = raw.sender ?? {};
  const nickname = String(sender.card || sender.nickname || sender.name || event.userId || "");
  return {
    rawText: text,
    atUin: atUins[0] ?? "",
    atName: atNames[0] ?? "",
    atUins,
    atNames,
    nickname,
    hasImage,
    hasFile,
    msgId: String(raw.message_id ?? raw.msg_id ?? raw.flag ?? ""),
    groupName: String(raw.group_name ?? ""),
    inviter: String(raw.operator_id ?? raw.user_id ?? "")
  };
}
function noticeSubject(event) {
  const raw = event.raw ?? {};
  const nt = String(raw.notice_type ?? raw.noticeType ?? "");
  const sub = String(raw.sub_type ?? raw.subType ?? "");
  if (nt === "poke") return ["\u7FA4\u804A\u6D88\u606F", "\u6233\u4E00\u6233"];
  if (nt === "like") return ["\u7CFB\u7EDF\u6D88\u606F", "\u6536\u5230\u70B9\u8D5E"];
  if (nt === "group_admin") return ["\u7FA4\u804A\u6D88\u606F", /de|unset|取消|撤/.test(sub) ? "\u7FA4\u7BA1\u5220\u9664" : "\u7FA4\u7BA1\u6DFB\u52A0"];
  if (nt === "group_increase") return ["\u7FA4\u804A\u6D88\u606F", sub === "invite" ? "\u88AB\u52A8\u8FDB\u7FA4" : "\u4E3B\u52A8\u8FDB\u7FA4"];
  if (nt === "group_decrease") return ["\u7FA4\u804A\u6D88\u606F", /kick|leave_self/.test(sub) ? "\u88AB\u52A8\u9000\u7FA4" : "\u4E3B\u52A8\u9000\u7FA4"];
  if (nt === "group_upload") return ["\u7FA4\u804A\u6D88\u606F", "\u65B0\u6587\u4EF6"];
  return null;
}
var index_default = definePlugin(
  {
    name: "txt_host",
    version: "0.2.0",
    description: "\u624B\u673A\u6846\u67B6\u8BCD\u5E93\u8FD0\u884C\u65F6\uFF08Secluded / CLousX6 \u98CE\u683C .txt\uFF09\uFF0C\u8BCD\u5E93\u653E plugin/txt \u5373\u63D2\u5373\u7528",
    requiresCapabilities: ["text"],
    permissions: ["user"]
  },
  (ctx) => {
    const state = {
      appRoot: "",
      lexDir: "",
      stores: /* @__PURE__ */ new Map(),
      // 词库名 → LexiconStore（根目录 = app/<词库名>/）
      lexicons: /* @__PURE__ */ new Map(),
      watcher: null,
      reloadTimer: null,
      lastTick: "",
      lastEvent: null,
      groups: /* @__PURE__ */ new Set(),
      memberCache: /* @__PURE__ */ new Map()
      // groupId → { at, list }
    };
    const lexRoot = (name) => path3.join(state.appRoot, String(name ?? "_"));
    const masterFileOf = (name) => path3.join(lexRoot(name), "_config", "masters.txt");
    const groupsFileOf = (name) => path3.join(lexRoot(name), "_state", "groups.json");
    function storeOf(lex) {
      const name = lex?.name ?? "_";
      let s = state.stores.get(name);
      if (!s) {
        s = new LexiconStore(lexRoot(name));
        state.stores.set(name, s);
      }
      return s;
    }
    const mastersOf = (name) => {
      const file = masterFileOf(name);
      let txt = "";
      try {
        txt = fs4.readFileSync(file, "utf8");
      } catch {
        try {
          fs4.mkdirSync(path3.dirname(file), { recursive: true });
          fs4.writeFileSync(file, "# \u6BCF\u884C\u4E00\u4E2A QQ \u53F7\uFF1B\u8FD9\u4E2A\u6587\u4EF6\u662F\u672C\u8BCD\u5E93\u7684\u4E3B\u4EBA\u540D\u5355\n", "utf8");
        } catch {
        }
        return [];
      }
      const list = [];
      for (const line of txt.split(/\r?\n/)) {
        const t = line.trim();
        if (t && !t.startsWith("#")) list.push(t);
      }
      return list;
    };
    function loadGroups() {
      for (const name of state.lexicons.keys()) {
        const data = readJson(groupsFileOf(name), null);
        if (Array.isArray(data) && data.length) {
          state.groups = new Set(data.map(String));
          return;
        }
      }
      state.groups = /* @__PURE__ */ new Set();
    }
    function saveGroups() {
      for (const name of state.lexicons.keys()) {
        try {
          writeJson(groupsFileOf(name), [...state.groups]);
        } catch {
        }
      }
    }
    function noteGroup(gid) {
      if (!gid) return;
      const id = String(gid);
      if (state.groups.has(id)) return;
      state.groups.add(id);
      saveGroups();
    }
    function loadAll() {
      fs4.mkdirSync(state.lexDir, { recursive: true });
      const files = fs4.readdirSync(state.lexDir).filter((f) => /\.txt$/i.test(f));
      let switches = {};
      try {
        const raw = JSON.parse(fs4.readFileSync(path3.join(state.appRoot, "config.json"), "utf8"));
        if (raw && raw.plugins && typeof raw.plugins === "object") switches = raw.plugins;
      } catch {
        switches = {};
      }
      const next = /* @__PURE__ */ new Map();
      const off = [];
      for (const f of files) {
        const full = path3.join(state.lexDir, f);
        const lexName = path3.basename(f, path3.extname(f));
        const sw = switches[lexName];
        if (sw && sw.enable === false) {
          off.push(lexName);
          continue;
        }
        try {
          const lex = loadLexiconFile(full);
          next.set(lex.name, lex);
        } catch (e) {
          console.warn(`[txt_host] \u8BCD\u5E93\u52A0\u8F7D\u5931\u8D25 ${f}: ${e?.message ?? e}`);
        }
      }
      state.lexicons = next;
      const brief = [...next.values()].map((l) => `${l.name}(${l.sections.length}\u6BB5/${l.lineCount}\u884C)`).join("\u3001");
      console.log(`[txt_host] \u5DF2\u52A0\u8F7D\u8BCD\u5E93 ${next.size} \u4E2A\uFF1A${brief || "\u65E0"}\uFF1B\u76EE\u5F55 ${state.lexDir}`);
      if (off.length) console.log(`[txt_host] \u5DF2\u6309\u914D\u7F6E\u505C\u7528 ${off.length} \u4E2A\u8BCD\u5E93\uFF1A${off.join("\u3001")}`);
      for (const lex of next.values()) {
        if (lex.warnings.length) {
          console.warn(`[txt_host] ${lex.name} \u89E3\u6790\u63D0\u9192 ${lex.warnings.length} \u6761\uFF1A${lex.warnings.slice(0, 3).join("\uFF1B")}`);
        }
      }
    }
    function scheduleReload() {
      if (state.reloadTimer) clearTimeout(state.reloadTimer);
      state.reloadTimer = setTimeout(() => {
        state.reloadTimer = null;
        try {
          loadAll();
        } catch (e) {
          console.warn(`[txt_host] \u70ED\u52A0\u8F7D\u5931\u8D25\uFF1A${e?.message ?? e}`);
        }
      }, 400);
    }
    async function membersOf2(event, groupId) {
      const gid = String(groupId ?? "");
      const hit = state.memberCache.get(gid);
      if (hit && Date.now() - hit.at < 6e4) return hit.list;
      const bot = get_bot(event?.botId);
      if (!bot || typeof bot.callApi !== "function") return [];
      const raw = await bot.callApi("get_group_member_list", { group_id: gid });
      const list = (Array.isArray(raw) ? raw : raw?.data ?? []).map((m) => ({
        Uin: String(m.user_id ?? m.uin ?? m.id ?? ""),
        Nick: String(m.card || m.nickname || m.name || ""),
        Role: String(m.role ?? "member")
      }));
      state.memberCache.set(gid, { at: Date.now(), list });
      return list;
    }
    function makeEnv(lex, event, info, extra = {}) {
      const bot = get_bot(event?.botId);
      const io = {
        async send(segs) {
          if (!event || !bot) return;
          await ctx.reply(event, segs);
        },
        async sendTo(scene, target, segs) {
          if (!bot) return;
          const t = scene === "group" ? { groupId: target } : { userId: target };
          await bot.sendMsg(t, segs, { capabilities: event?.capabilities });
        },
        async api(action, params) {
          if (!bot || typeof bot.callApi !== "function") throw new Error("\u5F53\u524D\u6CA1\u6709\u53EF\u7528\u7684\u673A\u5668\u4EBA\u8FDE\u63A5");
          return bot.callApi(action, params);
        },
        groups: () => [...state.groups],
        members: (gid) => membersOf2(event, gid),
        reload: async () => {
          loadAll();
        }
      };
      const builtins = {
        QQ: String(event?.userId ?? ""),
        \u6635\u79F0: info.nickname,
        \u7FA4\u53F7: String(event?.groupId ?? ""),
        \u7FA4\u540D: info.groupName,
        Account: String(event?.selfId ?? ""),
        Robot: String(event?.selfId ?? ""),
        MsgId: info.msgId,
        \u6D88\u606F\u6765\u6E90: event?.postType === "private_message" ? "\u79C1\u804A\u6D88\u606F" : "\u7FA4\u804A\u6D88\u606F",
        AtUin: info.atUin,
        AtName: info.atName,
        OpName: info.inviter,
        \u7FA4\u4E3BQQ: "",
        \u4E0A\u7EBF\u6A21\u5F0F: "WebSocket",
        // 引擎目录 = 这个词库自己的根：app/<词库名>，词库里的 %引擎目录%/xxx 都落在这下面
        \u5F15\u64CE\u76EE\u5F55: lexRoot(lex.name),
        ...extra.builtins ?? {}
      };
      info.atUins.forEach((q, i) => {
        builtins[`AtUin${i}`] = q;
        builtins[`AtName${i}`] = info.atNames[i] ?? q;
      });
      builtins.AtUins = info.atUins;
      builtins.AtNames = info.atNames;
      return {
        lex,
        store: storeOf(lex),
        io,
        builtins,
        masters: mastersOf(lex.name),
        caps: event?.capabilities ?? {},
        text: info.rawText,
        segments: Array.isArray(event?.message) ? event.message : [],
        event,
        args: [info.rawText]
      };
    }
    async function runLexicon(lex, event, info) {
      const env = makeEnv(lex, event, info);
      try {
        if (event.postType === "group_message") noteGroup(event.groupId);
        if (event.postType === "group_message" || event.postType === "private_message") {
          return await handleMessage(lex, env);
        }
        return null;
      } catch (e) {
        console.warn(`[txt_host] ${lex.name} \u6267\u884C\u5F02\u5E38\uFF1A${e?.stack ?? e}`);
        return null;
      }
    }
    return {
      onEnable: async () => {
        state.appRoot = findAppRoot();
        state.lexDir = path3.join(state.appRoot, "plugin", "txt");
        state.stores = /* @__PURE__ */ new Map();
        fs4.mkdirSync(state.lexDir, { recursive: true });
        loadAll();
        for (const lex of state.lexicons.values()) {
          fs4.mkdirSync(path3.join(lexRoot(lex.name), "_config"), { recursive: true });
          fs4.mkdirSync(path3.join(lexRoot(lex.name), "_state"), { recursive: true });
          mastersOf(lex.name);
        }
        loadGroups();
        try {
          state.watcher = fs4.watch(state.lexDir, { persistent: false }, () => scheduleReload());
        } catch {
          state.watcher = null;
        }
        for (const lex of state.lexicons.values()) {
          if (!lex.events.has("\u7CFB\u7EDF\u6D88\u606F|\u8BCD\u5E93\u521D\u59CB\u5316")) continue;
          const env = {
            lex,
            store: storeOf(lex),
            io: {
              send: async () => {
              },
              sendTo: async () => {
              },
              api: async () => null,
              groups: () => [],
              members: async () => []
            },
            builtins: { \u5F15\u64CE\u76EE\u5F55: lexRoot(lex.name) },
            masters: mastersOf(lex.name),
            caps: {},
            text: "",
            segments: [],
            event: null,
            args: [""]
          };
          handleEventSection(lex, env, "\u7CFB\u7EDF\u6D88\u606F", "\u8BCD\u5E93\u521D\u59CB\u5316").catch(() => {
          });
        }
        ctx.setInterval(() => {
          const d = /* @__PURE__ */ new Date();
          const key = `${d.getHours()}:${d.getMinutes()}`;
          if (key === state.lastTick) return;
          state.lastTick = key;
          const event = state.lastEvent;
          if (!event) return;
          for (const lex of state.lexicons.values()) {
            if (!lex.events.has("\u7CFB\u7EDF\u6D88\u606F|\u5B9A\u65F6\u4EFB\u52A1")) continue;
            const env = makeEnv(lex, event, describeEvent(event));
            env.io = { ...env.io, send: async () => {
            }, sendTo: async () => {
            } };
            handleEventSection(lex, env, "\u7CFB\u7EDF\u6D88\u606F", "\u5B9A\u65F6\u4EFB\u52A1").catch(
              (e) => console.warn(`[txt_host] \u5B9A\u65F6\u4EFB\u52A1\u5F02\u5E38\uFF1A${e?.message ?? e}`)
            );
          }
        }, 2e4);
        console.log(
          `[txt_host] \u8BCD\u5E93\u76EE\u5F55 ${state.lexDir}\uFF1B\u6570\u636E\u76EE\u5F55 ${state.stores.size} \u4E2A\uFF08app/<\u8BCD\u5E93\u540D>/\u2026\uFF09\uFF1B\u7FA4\u7F13\u5B58 ${state.groups.size} \u4E2A`
        );
      },
      onDisable: () => {
        if (state.watcher) {
          try {
            state.watcher.close();
          } catch {
          }
          state.watcher = null;
        }
        if (state.reloadTimer) clearTimeout(state.reloadTimer);
        state.reloadTimer = null;
        state.memberCache.clear();
        state.lexicons = /* @__PURE__ */ new Map();
        console.log("[txt_host] \u5DF2\u505C\u7528\uFF0C\u8BCD\u5E93\u5168\u90E8\u5378\u8F7D");
      },
      onEvent: async (event) => {
        if (!event || event.postType === "message_sent") return;
        if (!state.lexicons.size) return;
        state.lastEvent = event;
        const info = describeEvent(event);
        if (event.postType === "group_message" || event.postType === "private_message") {
          let subject = null;
          if (event.postType === "group_message") {
            if (info.hasImage) subject = "\u56FE\u7247";
            else if (info.hasFile) subject = "\u65B0\u6587\u4EF6";
          }
          if (subject) {
            for (const lex of state.lexicons.values()) {
              if (!lex.events.has(`\u7FA4\u804A\u6D88\u606F|${subject}`)) continue;
              try {
                await handleEventSection(lex, makeEnv(lex, event, info), "\u7FA4\u804A\u6D88\u606F", subject);
              } catch (e) {
                console.warn(`[txt_host] \u5B50\u7C7B\u578B\u4E8B\u4EF6\u5F02\u5E38\uFF1A${e?.message ?? e}`);
              }
            }
          }
          for (const lex of state.lexicons.values()) await runLexicon(lex, event, info);
          return;
        }
        const mapped = noticeSubject(event);
        if (!mapped) return;
        const notify = mapped[1] === "\u4E3B\u52A8\u8FDB\u7FA4" ? "\u522B\u4EBA\u8FDB\u7FA4\u4E3B\u52A8" : mapped[1] === "\u88AB\u52A8\u8FDB\u7FA4" ? "\u522B\u4EBA\u8FDB\u7FA4\u88AB\u52A8" : null;
        for (const lex of state.lexicons.values()) {
          const env = makeEnv(lex, event, info);
          try {
            if (notify && lex.events.has(`\u7FA4\u901A\u77E5|${notify}`)) {
              await handleEventSection(lex, env, "\u7FA4\u901A\u77E5", notify);
              continue;
            }
            await handleEventSection(lex, env, mapped[0], mapped[1]);
          } catch (e) {
            console.warn(`[txt_host] \u4E8B\u4EF6\u5904\u7406\u5F02\u5E38\uFF1A${e?.message ?? e}`);
          }
        }
      }
    };
  }
);
export {
  index_default as default
};
