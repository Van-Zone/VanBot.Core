import http from "node:http"
import { randomUUID } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { basename, dirname, isAbsolute, join } from "node:path"
import { BaseAdapter } from "vanbot-core/adapter"
import { registerBot } from "vanbot-core/core/botRegistry.js"
import type { BotEvent } from "vanbot-core/core/models/event.js"
import type { Capabilities } from "vanbot-core/core/capabilities.js"
import { normalizeSegments, segmentsToText } from "vanbot-core/core/messageUtils.js"

const __dirname = dirname(fileURLToPath(import.meta.url))

// 允许从本地磁盘读取的媒体扩展名（插件常直接给本地路径）
const LOCAL_MEDIA_EXT = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif",
  "mp3", "wav", "ogg", "m4a", "aac", "flac", "amr", "silk",
  "mp4", "webm", "mov", "mkv", "m4v",
  // 文件消息：插件常直接给本地路径，这里按扩展名白名单放行
  "pdf", "txt", "md", "csv", "json", "xml", "log",
  "zip", "gz", "7z", "tar",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx",
  "epub", "rtf", "yaml", "yml",
])

export type SandboxScene = "group" | "private"
export type SandboxMediaKind = "image" | "audio" | "video" | "file"

// 网页上一段可渲染的内容（对应框架消息段，只保留页面需要的字段）
export interface SandboxSeg {
  type: "text" | "markdown" | "button" | "reply" | "image" | "video" | "audio" | "file" | "at"
  data: Record<string, any>
}

// 上传后返回给页面的媒体描述
export interface SandboxMediaInfo {
  id: string
  url: string
  name: string
  mime: string
  size: number
  kind: SandboxMediaKind
}

interface StoredMedia extends SandboxMediaInfo {
  buf: Buffer
  time: number
}

// sandbox 模拟环境中的一条消息（网页轮询拉取）
export interface SandboxMsg {
  seq: number
  // 平台风格的消息 ID（引用段用它指向被引用的消息）
  id: string
  scene: SandboxScene
  groupId: string
  userId: string
  role: "user" | "bot"
  name: string
  text: string
  segments: SandboxSeg[]
  time: number
  // 已被撤回：网页把它渲染成"XX 撤回了一条消息"的提示
  recalled?: boolean
  recallBy?: string
}

// 会话 key：群聊 group:<gid>，私聊 private:<uid>
function sessionKey(scene: SandboxScene, groupId: string, userId: string): string {
  return scene === "group" ? `group:${groupId}` : `private:${userId}`
}

// Sandbox 适配器：用户通过网页访问，在网页上模拟群聊/私聊场景，
// 消息走框架插件管线处理，机器人回复实时显示在网页。
// 除文本外还支持图片 / 语音 / 视频：页面把文件 POST 到 /api/upload，
// 服务端内存暂存并通过 /media/<id> 回放，消息段里只带 URL（带 Range 支持，视频可拖动进度）。
export class SandboxAdapter extends BaseAdapter {
  public readonly botId: string
  private readonly cfg: Record<string, any>
  private httpServer?: http.Server
  // 机器人自身 ID / 昵称（网页上显示）
  private readonly selfName: string
  // 消息历史（内存，重启即清空）
  private history: SandboxMsg[] = []
  private seq = 0
  // 页面 HTML（首次读取后缓存）
  private webHtml?: string
  // 上传的媒体（内存暂存，重启即清空）
  private readonly media = new Map<string, StoredMedia>()
  private mediaBytes = 0
  // 单文件 / 媒体总预算 / JSON 请求体上限
  private readonly maxUploadBytes: number
  private readonly maxMediaBytes: number
  private readonly maxJsonBytes: number

  constructor(config: Record<string, any>) {
    super()
    this.cfg = config
    this.botId = config.botId
    this.selfName = String(config.selfName ?? "Bot")
    // sandbox 机器人在场景中的协议 ID
    this.selfId = String(config.selfId ?? config.botId ?? "sandbox")
    this.maxUploadBytes = Math.max(1, Number(config.maxUploadMB ?? 30)) * 1024 * 1024
    this.maxMediaBytes = Math.max(1, Number(config.mediaBudgetMB ?? 200)) * 1024 * 1024
    this.maxJsonBytes = 8 * 1024 * 1024
    registerBot(this)
  }

  public async connect(): Promise<void> {
    const port = Number(this.cfg.port ?? 8800)
    const server = http.createServer((req, res) => this.handleHttp(req, res))
    server.on("error", (err) => {
      console.error(`[${this.botId}] 网页服务异常：${(err as Error).message}`)
      this.connected = false
    })
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        server.off("listening", onListening)
        server.off("error", onError)
      }
      const onListening = () => { cleanup(); resolve() }
      const onError = (err: Error) => {
        cleanup()
        reject(new Error(`端口 ${port} 无法监听（${err.message}）；请关闭占用该端口的旧实例，或修改 config.json 中该机器人的 port`))
      }
      server.once("listening", onListening)
      server.once("error", onError)
      server.listen(port)
    })
    this.httpServer = server
    this.connected = true
    console.log(`[${this.botId}] 模拟环境网页已启动: http://127.0.0.1:${port}`)
  }

  public async disconnect(): Promise<void> {
    this.connected = false
    if (this.httpServer) {
      await new Promise<void>((resolve) => this.httpServer?.close(() => resolve()))
      this.httpServer = undefined
    }
  }

  // 会话粒度能力：sandbox 模拟环境，群聊拥有全员管理能力，私聊没有
  computeCapabilities(event: BotEvent): Readonly<Capabilities> {
    const isGroup = !!event.groupId && String(event.groupId) !== "undefined" && String(event.groupId) !== "0"
    return {
      text: true, image: true, video: true, audio: true, file: true,
      markdown: true, button: true, at: true, reply: true, face: true,
      forward: true, json: true,
      canMuteMember: isGroup,
      canKickMember: isGroup,
    }
  }

  // 模拟 API：发送类写入页面消息流；其余返回基础 mock
  public async callApi<T = any>(action: string, params: Record<string, any> = {}): Promise<T> {
    if (action === "send_msg" || action === "send_group_msg" || action === "send_private_msg") {
      let scene: SandboxScene
      let gid = ""
      let uid = ""
      if (action === "send_group_msg" || params.group_id) {
        scene = "group"
        gid = String(params.group_id ?? "")
      } else if (action === "send_private_msg" || params.user_id) {
        scene = "private"
        uid = String(params.user_id ?? "")
      } else {
        throw new Error(`[${this.botId}] ${action} 缺少目标 group_id/user_id`)
      }
      const chain = normalizeSegments(params.message)
      const segments = await this.chainToDisplay(chain)
      const msg = this.pushMsg(scene, gid, uid, "bot", this.selfName, segmentsToText(chain), segments)
      this.stats.sent++
      return { message_id: msg.id } as T
    }
    if (action === "get_login_info") {
      return { user_id: Number(this.selfId) || 0, nickname: this.selfName } as T
    }
    // 撤回自己的消息：QQ 里 delete_msg 直接生效，不产生 notice 事件
    if (action === "delete_msg" || action === "delete_group_msg" || action === "delete_private_msg") {
      const id = String(params.message_id ?? params.id ?? "")
      const msg = this.findMsgById(id)
      if (!msg) throw new Error(`[${this.botId}] 撤回失败：找不到消息 ${id}`)
      this.markRecalled(msg, this.selfName)
      return { message_id: id, status: "ok" } as T
    }
    // 其余 API：sandbox 环境模拟成功
    return { status: "ok", data: {} } as T
  }

  // 追加一条消息到历史（网页轮询可见）
  private pushMsg(
    scene: SandboxScene,
    groupId: string,
    userId: string,
    role: "user" | "bot",
    name: string,
    text: string,
    segments: SandboxSeg[],
  ): SandboxMsg {
    const seq = ++this.seq
    const msg: SandboxMsg = {
      seq,
      id: `sb_${seq}`,
      scene,
      groupId,
      userId,
      role,
      name,
      text,
      segments,
      time: Math.floor(Date.now() / 1000),
    }
    this.history.push(msg)
    // 防止无限增长
    if (this.history.length > 5000) this.history = this.history.slice(-3000)
    return msg
  }

  // 撤回一条消息（保留历史里的原文，只打标记：引用它时能给出"已撤回"提示）
  private markRecalled(msg: SandboxMsg, by: string): SandboxMsg {
    msg.recalled = true
    msg.recallBy = by
    return msg
  }

  // 按平台消息 ID 找回被引用的那条消息
  private findMsgById(id: string): SandboxMsg | undefined {
    const key = String(id ?? "")
    if (!key) return undefined
    for (let i = this.history.length - 1; i >= 0; i--) {
      if (this.history[i].id === key) return this.history[i]
    }
    return undefined
  }

  // 引用卡片上显示的摘要：markdown 卡片取首行去标记，媒体用占位
  private quotePreview(msg: SandboxMsg): string {
    if (msg.recalled) return "[该消息已撤回]"
    for (const seg of msg.segments ?? []) {
      if (seg.type === "markdown") {
        const lines = String(seg.data?.content ?? "").split("\n")
        for (const raw of lines) {
          const text = raw
            .trim()
            .replace(/^[>#]+/, "")
            .replace(/^[-*+]\s+/, "")
            .replace(/\*\*/g, "")
            .replace(/`/g, "")
            .trim()
          if (text) return text.slice(0, 120)
        }
        return "[卡片消息]"
      }
      if (seg.type === "image") return `[图片] ${String(seg.data?.name ?? "")}`.trim()
      if (seg.type === "video") return `[视频] ${String(seg.data?.name ?? "")}`.trim()
      if (seg.type === "audio") return "[语音]"
      if (seg.type === "file") return `[文件] ${String(seg.data?.name ?? "")}`.trim()
      if (seg.type === "button") return `[按钮] ${String(seg.data?.text ?? "")}`.trim()
    }
    return String(msg.text ?? "").replace(/\[reply\]/g, "").trim().slice(0, 200)
  }

  // ---------- 消息段翻译 ----------

  // 框架消息链 → 网页可渲染的段（不支持的段降级成文本，绝不丢内容）
  private async chainToDisplay(chain: any[]): Promise<SandboxSeg[]> {
    const out: SandboxSeg[] = []
    for (const seg of chain) {
      const type = String(seg?.type ?? "")
      const d: Record<string, any> = seg?.data ?? {}
      if (type === "text") {
        const t = String(d.text ?? "")
        if (t) out.push({ type: "text", data: { text: t } })
      } else if (type === "markdown") {
        const content = String(d.content ?? d.text ?? "")
        const seg: SandboxSeg = { type: "markdown", data: { content: content.slice(0, 40000) } }
        // QQ 风格：markdown 段可以自带键盘按钮
        const buttons = this.normalizeButtons(d.buttons)
        if (buttons.length) seg.data.buttons = buttons
        if (content || buttons.length) out.push(seg)
      } else if (type === "button") {
        const one = this.normalizeButtons([d])
        if (one.length) out.push({ type: "button", data: one[0] })
      } else if (type === "reply") {
        // 引用段：框架里通常只带 id，页面要靠本地历史补出被引用消息的作者和内容
        const id = String(d.id ?? d.message_id ?? "")
        const quoted = this.findMsgById(id)
        out.push({
          type: "reply",
          data: {
            id,
            name: quoted?.name ?? String(d.name ?? d.nickname ?? ""),
            text: quoted ? this.quotePreview(quoted) : String(d.text ?? ""),
            role: quoted?.role ?? "",
            seq: quoted?.seq ?? 0,
          },
        })
      } else if (type === "at") {
        out.push({ type: "at", data: { name: String(d.name ?? d.qq ?? d.id ?? "全体成员") } })
      } else if (type === "image" || type === "video" || type === "record" || type === "file") {
        const url = await this.resolveMediaUrl(d, type)
        if (url) {
          // 插件常常只给路径/文件，没给名字和大小：从媒介仓库里补回来
          const stored = this.media.get(url.startsWith("/media/") ? url.slice("/media/".length) : "")
          out.push({
            type: type === "record" ? "audio" : type,
            data: {
              url,
              name: String(d.name ?? d.file_name ?? "") || stored?.name || "",
              mime: String(d.mime ?? "") || stored?.mime || "",
              size: Number(d.size) || stored?.size || 0,
            },
          })
        } else {
          // 取不到可访问的 URL：文件给一个可读占位，其余沿用框架的 [image]/[voice] 写法
          const name = String(d.name ?? d.file_name ?? "")
          out.push({
            type: "text",
            data: { text: type === "file" ? `[文件] ${name || "无法读取"}` : segmentsToText([seg]) },
          })
        }
      } else {
        const t = segmentsToText([seg])
        if (t) out.push({ type: "text", data: { text: t } })
      }
    }
    return out
  }

  // 把各种来源的媒体引用归一成页面能直接用的 URL
  private async resolveMediaUrl(d: Record<string, any>, type: string): Promise<string> {
    const raw = String(d.url ?? d.file ?? d.file_url ?? d.src ?? "").trim()
    if (!raw) return ""
    if (/^\/media\//i.test(raw)) return raw
    if (/^https?:\/\//i.test(raw)) return raw
    if (/^data:(image|audio|video)\//i.test(raw)) return raw
    if (/^base64:\/\//i.test(raw)) {
      const mime = String(d.mime ?? this.guessMime(type, raw))
      return `data:${mime};base64,` + raw.slice(9)
    }
    // 插件常见的本地文件引用：读进内存后转成 /media/<id>，网页才能显示
    return this.localMediaUrl(raw, type, d)
  }

  private async localMediaUrl(raw: string, type: string, d: Record<string, any>): Promise<string> {
    // 本地路径支持图片 / 语音 / 视频 / 文件（文件靠扩展名白名单兜住）
    if (type !== "image" && type !== "video" && type !== "record" && type !== "file") return ""
    let filePath = ""
    try {
      if (/^file:\/\//i.test(raw)) filePath = fileURLToPath(raw)
      else if (isAbsolute(raw)) filePath = raw
      else if (/^(\.\/|\.\.\/)/.test(raw) || !raw.includes(":")) filePath = join(process.cwd(), raw)
      if (!filePath) return ""
      // 只认白名单里的扩展名，避免把磁盘上任意文件读出来
      const ext = (filePath.toLowerCase().split(".").pop() ?? "").replace(/[^a-z0-9]/g, "")
      if (!LOCAL_MEDIA_EXT.has(ext)) return ""
      const st = await stat(filePath)
      if (!st.isFile() || st.size > this.maxUploadBytes) return ""
      const buf = await readFile(filePath)
      if (!buf.length) return ""
      const name = String(d.name ?? d.file_name ?? "") || basename(filePath)
      const mime = String(d.mime ?? "") || this.guessMime(type, filePath)
      const info = this.saveMedia(buf, mime, name)
      return info.url
    } catch {
      return ""
    }
  }

  // 按钮统一成 { text, callback?, url?, row? }，url 只放行 http(s)
  private normalizeButtons(raw: any): Array<Record<string, any>> {
    const list = Array.isArray(raw) ? raw.slice(0, 30) : []
    const out: Array<Record<string, any>> = []
    for (const b of list) {
      if (!b) continue
      const item: Record<string, any> = {}
      const text = String(b.text ?? b.label ?? "").trim()
      if (text) item.text = text.slice(0, 120)
      const cb = b.callback ?? b.data ?? b.value
      if (typeof cb === "string" && cb) item.callback = cb.slice(0, 400)
      const url = String(b.url ?? b.link ?? "")
      if (/^https?:\/\//i.test(url)) item.url = url.slice(0, 2000)
      const row = Number(b.row ?? b.rowIndex ?? 0)
      if (Number.isFinite(row) && row > 0) item.row = Math.min(20, Math.floor(row))
      if (item.text || item.callback || item.url) out.push(item)
    }
    return out
  }

  private guessMime(type: string, nameOrUrl: string): string {
    const ext = String(nameOrUrl).toLowerCase().split("?")[0].split(".").pop() ?? ""
    if (type === "image") {
      if (ext === "png") return "image/png"
      if (ext === "gif") return "image/gif"
      if (ext === "webp") return "image/webp"
      if (ext === "avif") return "image/avif"
      if (ext === "bmp") return "image/bmp"
      if (ext === "svg") return "image/svg+xml"
      return "image/jpeg"
    }
    if (type === "record") {
      if (ext === "wav") return "audio/wav"
      if (ext === "ogg") return "audio/ogg"
      if (ext === "m4a") return "audio/mp4"
      if (ext === "flac") return "audio/flac"
      return "audio/mpeg"
    }
    if (type === "file") {
      const mimes: Record<string, string> = {
        pdf: "application/pdf",
        txt: "text/plain; charset=utf-8",
        md: "text/markdown; charset=utf-8",
        csv: "text/csv; charset=utf-8",
        json: "application/json",
        xml: "application/xml",
        log: "text/plain; charset=utf-8",
        zip: "application/zip",
        gz: "application/gzip",
        "7z": "application/x-7z-compressed",
        tar: "application/x-tar",
        doc: "application/msword",
        docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        xls: "application/vnd.ms-excel",
        xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ppt: "application/vnd.ms-powerpoint",
        pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        epub: "application/epub+zip",
      }
      if (mimes[ext]) return mimes[ext]
      return "application/octet-stream"
    }
    if (ext === "webm") return "video/webm"
    if (ext === "mov") return "video/quicktime"
    if (ext === "mkv") return "video/x-matroska"
    return "video/mp4"
  }

  // 网页提交的段 → 内部可渲染段（类型与 URL 白名单校验）
  private normalizeClientSegs(raw: any, text: string): SandboxSeg[] {
    const out: SandboxSeg[] = []
    const list = Array.isArray(raw) ? raw.slice(0, 12) : []
    for (const s of list) {
      const type = String(s?.type ?? "")
      const d: Record<string, any> = s?.data ?? {}
      if (type === "text") {
        const t = String(d.text ?? "")
        if (t) out.push({ type: "text", data: { text: t.slice(0, 20000) } })
        continue
      }
      if (type === "reply") {
        // 引用段：只带被引用消息的 id（页面自己补 name/text 供展示）
        const id = String(d.id ?? "").slice(0, 64)
        if (!id) continue
        out.push({
          type: "reply",
          data: {
            id,
            name: String(d.name ?? "").slice(0, 60),
            text: String(d.text ?? "").slice(0, 200),
          },
        })
        continue
      }
      if (type !== "image" && type !== "video" && type !== "audio" && type !== "file") continue
      const url = String(d.url ?? "")
      if (!/^(\/media\/|https?:\/\/|data:(image|audio|video)\/|blob:)/i.test(url)) continue
      out.push({
        type,
        data: {
          url,
          name: String(d.name ?? "").slice(0, 200),
          mime: String(d.mime ?? "").slice(0, 100),
          size: Number(d.size ?? 0) || 0,
        },
      })
    }
    if (!out.length) {
      const t = String(text ?? "").trim()
      if (t) out.push({ type: "text", data: { text: t } })
    }
    return out
  }

  // 内部可渲染段 → 交给插件管线的框架消息段
  private toFrameworkChain(segs: SandboxSeg[]): any[] {
    const out: any[] = []
    for (const s of segs) {
      if (s.type === "text") {
        out.push({ type: "text", data: { text: String(s.data.text ?? "") } })
      } else if (s.type === "reply") {
        out.push({ type: "reply", data: { id: String(s.data.id ?? "") } })
      } else if (s.type === "image" || s.type === "video" || s.type === "file") {
        out.push({
          type: s.type,
          data: { file: s.data.url, url: s.data.url, name: s.data.name, mime: s.data.mime },
        })
      } else if (s.type === "audio") {
        // 框架里语音段叫 record
        out.push({
          type: "record",
          data: { file: s.data.url, url: s.data.url, name: s.data.name, mime: s.data.mime },
        })
      }
    }
    return out
  }

  // ---------- 媒体仓库 ----------
  private kindFor(mime: string, name: string): SandboxMediaKind {
    const m = mime.toLowerCase()
    if (m.startsWith("image/")) return "image"
    if (m.startsWith("audio/")) return "audio"
    if (m.startsWith("video/")) return "video"
    const ext = name.toLowerCase().split(".").pop() ?? ""
    if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"].includes(ext)) return "image"
    if (["mp3", "wav", "ogg", "m4a", "aac", "flac", "amr", "silk"].includes(ext)) return "audio"
    if (["mp4", "webm", "mov", "mkv", "m4v"].includes(ext)) return "video"
    return "file"
  }

  private saveMedia(buf: Buffer, mime: string, name: string): SandboxMediaInfo {
    const ext = (name.toLowerCase().split(".").pop() ?? "").replace(/[^a-z0-9]/g, "").slice(0, 5)
    const id = `${Date.now().toString(36)}${randomUUID().slice(0, 6)}${ext ? "." + ext : ""}`
    const kind = this.kindFor(mime, name)
    const info: SandboxMediaInfo = {
      id,
      url: `/media/${id}`,
      name: name || id,
      mime: mime || "application/octet-stream",
      size: buf.length,
      kind,
    }
    this.media.set(id, { ...info, buf, time: Date.now() })
    this.mediaBytes += buf.length
    this.evictMedia()
    return info
  }

  // 超出预算时按时间淘汰最旧的媒体（页面里失效的图片会显示占位提示）
  private evictMedia(): void {
    if (this.mediaBytes <= this.maxMediaBytes) return
    const list = [...this.media.values()].sort((a, b) => a.time - b.time)
    for (const item of list) {
      if (this.mediaBytes <= this.maxMediaBytes) break
      this.media.delete(item.id)
      this.mediaBytes -= item.size
    }
  }

  private serveMedia(req: http.IncomingMessage, res: http.ServerResponse, id: string): void {
    const item = this.media.get(id)
    if (!item) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
      res.end("媒体不存在或已被清理")
      return
    }
    const total = item.buf.length
    // 文件消息：带文件名让浏览器直接下载（非 ASCII 文件名用 RFC5987 兜住）
    const disposition: Record<string, string> = {}
    if (item.kind === "file") {
      const ascii = item.name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_")
      disposition["Content-Disposition"] =
        `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(item.name)}`
    }
    const range = String(req.headers.range ?? "")
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (match) {
      const start = match[1] ? Number(match[1]) : 0
      const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1
      if (start >= total || end < start) {
        res.writeHead(416, { "Content-Range": `bytes */${total}` })
        res.end()
        return
      }
      const chunk = item.buf.subarray(start, end + 1)
      res.writeHead(206, {
        "Content-Type": item.mime,
        "Content-Length": String(chunk.length),
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=31536000",
        ...disposition,
      })
      res.end(chunk)
      return
    }
    res.writeHead(200, {
      "Content-Type": item.mime,
      "Content-Length": String(total),
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=31536000",
      ...disposition,
    })
    res.end(item.buf)
  }

  // ---------- HTTP ----------
  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = (req.url ?? "/").split("?")[0]
    try {
      if (req.method === "GET" && (url === "/" || url === "/index.html")) {
        if (!this.webHtml) {
          this.webHtml = await readFile(join(__dirname, "web.html"), "utf8")
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        res.end(this.webHtml)
        return
      }
      if (req.method === "GET" && url.startsWith("/media/")) {
        this.serveMedia(req, res, decodeURIComponent(url.slice("/media/".length)))
        return
      }
      if (req.method === "GET" && url === "/api/state") {
        const since = Number(new URL(req.url ?? "/", "http://x").searchParams.get("since") ?? 0)
        const fresh = this.history.filter((m) => m.seq > since)
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
        // recalls：被撤回的消息 ID 列表，页面轮询时据此把旧消息改成"已撤回"提示
        res.end(
          JSON.stringify({
            seq: this.seq,
            selfName: this.selfName,
            messages: fresh,
            recalls: this.history
              .filter((m) => m.recalled)
              .map((m) => ({ id: m.id, by: m.recallBy ?? "", seq: m.seq })),
          }),
        )
        return
      }
      if (req.method === "POST" && url === "/api/upload") {
        const buf = await this.readBodyBuffer(req, this.maxUploadBytes)
        if (!buf.length) {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" })
          res.end(JSON.stringify({ error: "文件为空" }))
          return
        }
        const mime = String(req.headers["content-type"] ?? "application/octet-stream").split(";")[0].trim()
        let name = "file"
        try {
          name = decodeURIComponent(String(req.headers["x-file-name"] ?? "file"))
        } catch {
          name = "file"
        }
        const info = this.saveMedia(buf, mime, name)
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
        res.end(JSON.stringify({ ok: true, media: info }))
        return
      }
      if (req.method === "POST" && url === "/api/send") {
        const body = await this.readBody(req, this.maxJsonBytes)
        const p = typeof body === "string" ? JSON.parse(body) : body
        const scene: SandboxScene = p.scene === "private" ? "private" : "group"
        const gid = String(p.groupId ?? "10001")
        const uid = String(p.userId ?? (scene === "group" ? `u_${Math.random().toString(36).slice(2, 8)}` : "10086"))
        const name = String(p.name ?? uid)
        const segments = this.normalizeClientSegs(p.segments, String(p.text ?? ""))
        if (!segments.length) {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" })
          res.end(JSON.stringify({ error: "消息为空" }))
          return
        }
        const chain = this.toFrameworkChain(segments)
        const msg = this.pushMsg(scene, gid, uid, "user", name, segmentsToText(chain), segments)
        // 构造框架事件，进入插件管线
        const event: BotEvent = {
          botId: this.botId,
          selfId: this.selfId,
          userId: uid,
          groupId: scene === "group" ? gid : undefined,
          message: chain,
          postType: scene === "group" ? "group_message" : "private_message",
          raw: { time: Math.floor(Date.now() / 1000), message_id: msg.id },
        }
        this.emitEvent(event.postType, event)
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
        res.end(JSON.stringify({ ok: true, seq: this.seq, id: msg.id }))
        return
      }
      // 撤回：页面点"撤回"时按 QQ 的 recall 通知形状抛给插件管线
      // postType=notice + notice_type=group_recall / friend_recall
      if (req.method === "POST" && url === "/api/recall") {
        const body = await this.readBody(req, this.maxJsonBytes)
        const p = typeof body === "string" ? JSON.parse(body) : body
        const scene: SandboxScene = p.scene === "private" ? "private" : "group"
        const gid = String(p.groupId ?? "10001")
        const uid = String(p.userId ?? (scene === "group" ? "u_unknown" : "10086"))
        const id = String(p.messageId ?? "").trim()
        if (!id) {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" })
          res.end(JSON.stringify({ error: "缺少 messageId" }))
          return
        }
        const msg = this.findMsgById(id)
        if (!msg || msg.recalled) {
          res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" })
          res.end(JSON.stringify({ error: "消息不存在或已被撤回" }))
          return
        }
        this.markRecalled(msg, String(p.name ?? uid))
        const noticeType = scene === "group" ? "group_recall" : "friend_recall"
        const event: BotEvent = {
          botId: this.botId,
          selfId: this.selfId,
          // QQ 里 user_id 是这条消息的发送者，operator_id 是执行撤回的人
          userId: msg.userId || uid,
          groupId: scene === "group" ? gid : undefined,
          message: [],
          postType: "notice",
          raw: {
            notice_type: noticeType,
            group_id: scene === "group" ? gid : undefined,
            user_id: msg.userId || uid,
            operator_id: uid,
            message_id: msg.id,
            platform: "sandbox",
            time: Math.floor(Date.now() / 1000),
          },
        }
        this.emitEvent("notice", event)
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
        res.end(JSON.stringify({ ok: true, messageId: msg.id, noticeType }))
        return
      }
      // 按钮点击：按 QQ 官方「交互事件」的形状抛给插件管线
      // postType=notice + notice_type=interaction，callback 落在 raw.resolved.button_data
      if (req.method === "POST" && url === "/api/button") {
        const body = await this.readBody(req, this.maxJsonBytes)
        const p = typeof body === "string" ? JSON.parse(body) : body
        const scene: SandboxScene = p.scene === "private" ? "private" : "group"
        const gid = String(p.groupId ?? "10001")
        const uid = String(p.userId ?? (scene === "group" ? "u_unknown" : "10086"))
        const callback = String(p.callback ?? "").slice(0, 400)
        if (!callback) {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" })
          res.end(JSON.stringify({ error: "按钮没有回调数据" }))
          return
        }
        // 兼容模式：QQ 上按钮点击是交互事件，但有些插件只处理"消息"，
        // 这里允许网页把回调当成一条用户文本消息投递，方便对照测试
        if (String(p.mode ?? "notice") === "message") {
          const chainMsg = [{ type: "text", data: { text: callback } }]
          const msg = this.pushMsg(
            scene, gid, uid, "user", String(p.name ?? uid),
            segmentsToText(chainMsg), this.normalizeClientSegs(chainMsg, callback),
          )
          const msgEvent: BotEvent = {
            botId: this.botId,
            selfId: this.selfId,
            userId: uid,
            groupId: scene === "group" ? gid : undefined,
            message: chainMsg,
            postType: scene === "group" ? "group_message" : "private_message",
            raw: { time: Math.floor(Date.now() / 1000), message_id: msg.id, button_callback: callback },
          }
          console.log(`[${this.botId}] 按钮回调（按消息投递）: ${callback}`)
          this.emitEvent(msgEvent.postType, msgEvent)
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
          res.end(JSON.stringify({ ok: true, mode: "message", id: msg.id, callback }))
          return
        }
        const evtNo = ++this.seq
        const event: BotEvent = {
          botId: this.botId,
          selfId: this.selfId,
          userId: uid,
          groupId: scene === "group" ? gid : undefined,
          message: [{ type: "text", data: { text: callback } }],
          postType: "notice",
          raw: {
            notice_type: "interaction",
            sub_type: "button",
            interaction_id: `sb_int_${evtNo}`,
            // 被动回复窗口的 event_id（与 QQ 官方一致，取事件 id）
            event_id: `sb_evt_${evtNo}`,
            interaction_type: 11,
            chat_type: scene === "group" ? 1 : 2,
            platform: "sandbox",
            resolved: {
              button_id: String(p.buttonId ?? "").slice(0, 120),
              button_data: callback,
              button_text: String(p.buttonText ?? "").slice(0, 120),
              message_id: String(p.messageId ?? "").slice(0, 64),
            },
            time: Math.floor(Date.now() / 1000),
          },
        }
        this.emitEvent("notice", event)
        console.log(`[${this.botId}] 按钮回调（notice/interaction）: ${callback} ← ${uid}`)
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
        res.end(JSON.stringify({ ok: true, callback }))
        return
      }
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
      res.end("Not Found")
    } catch (err) {
      const status = (err as any)?.statusCode ?? 500
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
      res.end(JSON.stringify({ error: (err as Error).message }))
    }
  }

  private readBody(req: http.IncomingMessage, limit = this.maxJsonBytes): Promise<string> {
    return new Promise((resolve, reject) => {
      let body = ""
      let tooLarge = false
      req.on("data", (c) => {
        if (tooLarge) return
        body += c
        if (body.length > limit) {
          tooLarge = true
          const e = new Error("请求体超过大小限制") as Error & { statusCode?: number }
          e.statusCode = 413
          reject(e)
          req.destroy()
        }
      })
      req.on("end", () => {
        if (!tooLarge) resolve(body)
      })
      req.on("error", reject)
    })
  }

  private readBodyBuffer(req: http.IncomingMessage, limit: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      let done = false
      req.on("data", (c: Buffer) => {
        if (done) return
        size += c.length
        if (size > limit) {
          done = true
          const e = new Error(`文件超过 ${Math.round(limit / 1024 / 1024)}MB 限制`) as Error & { statusCode?: number }
          e.statusCode = 413
          reject(e)
          req.destroy()
          return
        }
        chunks.push(c)
      })
      req.on("end", () => {
        if (!done) resolve(Buffer.concat(chunks))
      })
      req.on("error", reject)
    })
  }

  public async destroy(): Promise<void> {
    await this.disconnect()
    this.media.clear()
    this.mediaBytes = 0
  }
}
