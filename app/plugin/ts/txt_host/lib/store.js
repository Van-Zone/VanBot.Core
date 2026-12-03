// 词库数据存储：$读 / $写 / $键列表 / $存在 / $删除 的落地实现
//
// 手机框架的词库是靠一堆 txt 做键值库的（群号/开关、金币、签到时间…）。
// 数据根 = app/<词库名>/，这就是词库认为的“最大目录”：词库写什么路径，就往根目录下拼什么，
// 一个字符都不改写。`数据/功能设置/x.txt` 落到 app/数据/数据/功能设置/x.txt，
// 因为对词库来说 `数据/功能设置` 只是根目录里的一个子目录。
// 唯一限制：解析后必须仍在根目录内。
import fs from "node:fs"
import path from "node:path"

// 值里的特殊字符转义成一行能放下的形式
function enc(v) {
  return String(v ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\t/g, "\\t")
    .replace(/\r/g, "")
    .replace(/\n/g, "\\n")
}

function dec(v) {
  return String(v ?? "").replace(/\\(\\|t|n)/g, (_, c) => (c === "t" ? "\t" : c === "n" ? "\n" : "\\"))
}

export class LexiconStore {
  // root：这个词库的最大目录（app/<词库名>），所有读写都被限制在它里面
  constructor(root) {
    this.root = path.resolve(root)
    fs.mkdirSync(this.root, { recursive: true })
    this.cache = new Map() // filePath -> { mtimeMs, map }
  }

  // 路径越界检查：任何解析后跑出 root 的路径都直接拒绝
  // 词库里 %引擎目录%/xxx 会传绝对路径进来，落在 root 内的放行
  resolve(file) {
    const raw = String(file ?? "").replace(/^[\\/]+/, "")
    const p = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(this.root, raw)
    const rootWithSep = this.root.endsWith(path.sep) ? this.root : this.root + path.sep
    if (p !== this.root && !p.startsWith(rootWithSep)) {
      throw new Error(`词库路径越界：${file}`)
    }
    return p
  }

  load(file) {
    const p = this.resolve(file)
    let st = null
    try {
      st = fs.statSync(p)
    } catch {
      return { path: p, map: new Map(), st: null }
    }
    const cached = this.cache.get(p)
    if (cached && cached.mtimeMs === st.mtimeMs) return { path: p, map: cached.map, st }

    const map = new Map()
    let text = ""
    try {
      text = fs.readFileSync(p, "utf8")
    } catch {
      text = ""
    }
    for (const line of text.split("\n")) {
      if (!line) continue
      const tab = line.indexOf("\t")
      if (tab >= 0) {
        map.set(dec(line.slice(0, tab)), dec(line.slice(tab + 1)))
      } else {
        // 兼容手写的 `键=值` 文件
        const eq = line.indexOf("=")
        if (eq > 0) map.set(line.slice(0, eq), line.slice(eq + 1))
        else map.set(line, "")
      }
    }
    this.cache.set(p, { mtimeMs: st.mtimeMs, map })
    return { path: p, map, st }
  }

  read(file, key, def = "") {
    const { map } = this.load(file)
    const k = String(key ?? "")
    return map.has(k) ? map.get(k) : def
  }

  write(file, key, value) {
    const { path: p, map } = this.load(file)
    map.set(String(key ?? ""), String(value ?? ""))
    fs.mkdirSync(path.dirname(p), { recursive: true })
    const body = [...map.entries()].map(([k, v]) => `${enc(k)}\t${enc(v)}`).join("\n") + "\n"
    const tmp = p + ".tmp"
    fs.writeFileSync(tmp, body, "utf8")
    fs.renameSync(tmp, p)
    const st = fs.statSync(p)
    this.cache.set(p, { mtimeMs: st.mtimeMs, map })
    return true
  }

  keys(file) {
    return [...this.load(file).map.keys()]
  }

  has(file, key) {
    return this.load(file).map.has(String(key ?? ""))
  }

  del(file, key) {
    const { path: p, map } = this.load(file)
    if (!map.delete(String(key ?? ""))) return false
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, [...map.entries()].map(([k, v]) => `${enc(k)}\t${enc(v)}`).join("\n") + "\n", "utf8")
    this.cache.delete(p)
    return true
  }

  // 删除整个文件（词库里 $删除 %引擎目录%/xxx 只给一个参数时用）
  delFile(file) {
    const p = this.resolve(file)
    this.cache.delete(p)
    if (!fs.existsSync(p)) return false
    fs.rmSync(p, { force: true })
    return true
  }

  // ── 列表型数据库（$键列表 的 .db 文件）─────────────────────
  // 一行一项，保持顺序；和键值文件（键\t值）用同一套落盘位置。
  list(file) {
    const p = this.resolve(file)
    let text = ""
    try {
      text = fs.readFileSync(p, "utf8")
    } catch {
      return []
    }
    return text
      .split("\n")
      .map((l) => l.replace(/\r$/, ""))
      .filter((l) => l !== "")
      .map((l) => (l.includes("\t") ? dec(l.slice(0, l.indexOf("\t"))) : dec(l)))
  }

  listWrite(file, items) {
    const p = this.resolve(file)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    const body = items.map((i) => enc(i)).join("\n")
    fs.writeFileSync(p, body ? body + "\n" : "", "utf8")
    this.cache.delete(p)
    return true
  }

  listAdd(file, item) {
    const items = this.list(file)
    const v = String(item ?? "")
    if (items.includes(v)) return false
    items.push(v)
    this.listWrite(file, items)
    return true
  }

  listDel(file, item) {
    const items = this.list(file)
    const v = String(item ?? "")
    const next = items.filter((i) => i !== v)
    if (next.length === items.length) return false
    this.listWrite(file, next)
    return true
  }

  listClear(file) {
    return this.listWrite(file, [])
  }

  listHas(file, item, exact = true) {
    const v = String(item ?? "")
    const items = this.list(file)
    return exact ? items.includes(v) : items.some((i) => i.includes(v))
  }

  listCount(file) {
    return this.list(file).length
  }
}
