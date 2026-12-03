// 快手直播适配器
// 原理：
// 1. GET  /live_api/liveroom/livedetail?principalId=xxx  → liveStream.id / author / websocketInfo
// 2. GET  /live_api/liveroom/websocketinfo?liveStreamId=xxx → token + websocketUrls[]
// 3. 连 wss，发 CS_ENTER_ROOM{token, liveStreamId, pageId}
// 4. SC_ENTER_ROOM_ACK 下发 heartbeatIntervalMs，之后按该间隔发 CS_HEARTBEAT
// 5. SC_FEED_PUSH 里解出 commentFeeds / giftFeeds / likeFeeds / shareFeeds / systemNoticeFeeds
// 注意：快手对同一 IP 有频率限制（页面会提示「请求过快」），接口本身仍可用；
//       发送弹幕需要登录 cookie，且为实验性能力。

import WebSocket from "ws"
import { BaseAdapter } from "../base.js"
import { registerBot } from "../../core/botRegistry.js"
import type { Capabilities } from "../../core/capabilities.js"
import type { BotEvent } from "../../core/models/event.js"
import { normalizeSegments } from "../../core/messageUtils.js"
import {
  CompressionType,
  PayloadType,
  decodeEnterRoomAck,
  decodeFeedPush,
  decodeSocketMessage,
  encodeEnterRoom,
  encodeHeartbeat,
  encodeSocketMessage,
  inflatePayload,
} from "./proto.js"
import {
  comboCommentToEvent,
  commentToEvent,
  giftToEvent,
  likeToEvent,
  shareToEvent,
  systemNoticeToEvent,
} from "./converter.js"
import type { ConvertContext } from "./converter.js"
import type { KuaishouLiveConfig, KuaishouRoomConfig, RoomLiveDetail, WebsocketInfoResp } from "./types.js"

export const KuaishouLiveAdapterMap = new Map<string, KuaishouLiveAdapter>()

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

const DEFAULT_HEARTBEAT = 20000
const DEFAULT_RECONNECT_DELAY = 5000
const DEFAULT_OFFLINE_RETRY = 60000
const DEFAULT_THROTTLE_RETRY = 300000

interface RoomRuntime {
  principalId: string
  name: string
  liveStreamId: string
  token: string
  urls: string[]
  pageId: string
  roomTitle: string
  entered: boolean
  reconnectCount: number
  ws?: WebSocket
  heartbeatTimer?: NodeJS.Timeout
  heartbeatInterval: number
  reconnectTimer?: NodeJS.Timeout
  offlineTimer?: NodeJS.Timeout
}

export class KuaishouLiveAdapter extends BaseAdapter {
  public readonly botId: string
  public platform = "kuaishou_live"

  private readonly cfg: KuaishouLiveConfig
  private readonly cookie: string
  private readonly rooms: KuaishouRoomConfig[]
  private readonly runtimes = new Map<string, RoomRuntime>()
  private stopped = false
  private urlCursor = 0

  constructor(config: Record<string, any>) {
    super()
    this.cfg = config as KuaishouLiveConfig
    this.botId = String(config.botId ?? "kuaishou_live")
    this.cookie = String(config.cookie ?? "").trim()
    this.rooms = normalizeRooms(this.cfg)
    this.selfId = String(config.selfId ?? readCookie(this.cookie, "userId") ?? "")

    KuaishouLiveAdapterMap.set(this.botId, this)
    registerBot(this)
  }

  public async connect(): Promise<void> {
    this.stopped = false
    if (!this.rooms.length) {
      throw new Error(`[${this.botId}] 缺少 principalId / rooms 配置`)
    }
    console.log(`[${this.botId}] 快手直播：准备监听 ${this.rooms.length} 个直播间`)
    // 每个房间独立建连，单个房间异常不影响其他房间
    await Promise.all(
      this.rooms.map((room) =>
        this.joinRoom(room).catch((e) => console.warn(`[${this.botId}] 直播间 ${room.principalId} 建连失败:`, (e as Error).message)),
      ),
    )
  }

  public async disconnect(): Promise<void> {
    this.stopped = true
    for (const rt of this.runtimes.values()) {
      this.clearRoomTimers(rt)
      if (rt.ws) {
        try {
          rt.ws.close()
        } catch {
          // 忽略关闭异常
        }
        rt.ws = undefined
      }
      rt.entered = false
    }
    this.connected = false
    console.log(`[${this.botId}] 快手直播连接已关闭`)
  }

  // ─── 房间建连 ─────────────────────────────────────────────────────

  private getOrCreateRuntime(room: KuaishouRoomConfig): RoomRuntime {
    const existing = this.runtimes.get(room.principalId)
    if (existing) return existing
    const rt: RoomRuntime = {
      principalId: room.principalId,
      name: room.name ?? "",
      liveStreamId: "",
      token: "",
      urls: [],
      pageId: `${randomId()}_${Date.now()}`,
      roomTitle: "",
      entered: false,
      reconnectCount: 0,
      heartbeatInterval: Number(this.cfg.heartbeatInterval ?? DEFAULT_HEARTBEAT) || DEFAULT_HEARTBEAT,
    }
    this.runtimes.set(room.principalId, rt)
    return rt
  }

  private async joinRoom(room: KuaishouRoomConfig): Promise<void> {
    if (this.stopped) return
    const rt = this.getOrCreateRuntime(room)
    this.clearRoomTimers(rt)

    // 1. 房间详情：确认在播，拿 liveStreamId
    const detail = await this.getJson<{ data?: RoomLiveDetail }>(
      "/live_api/liveroom/livedetail",
      { principalId: rt.principalId, authToken: "" },
      rt.principalId,
    )
    const d = detail?.data
    const liveStreamId = String(d?.liveStream?.id ?? "")
    if (!liveStreamId) {
      const result = Number(d?.result ?? 0)
      // result=2 是 OPERATE_TOO_FAST（IP/设备被限流），不是没开播，退避要更长
      const delay = result === 2 ? this.throttleRetryDelay : this.offlineRetryDelay
      console.log(
        `[${this.botId}] 直播间 ${rt.principalId} ${describeResult(result)}，${Math.round(delay / 1000)}s 后重试`,
      )
      this.scheduleOfflineRetry(rt, delay)
      return
    }
    rt.reconnectCount = 0
    rt.liveStreamId = liveStreamId
    rt.roomTitle = String(d?.liveStream?.title ?? d?.author?.name ?? d?.author?.userName ?? "")

    // 2. WS 地址与 token
    const wi = await this.getJson<{ data?: WebsocketInfoResp }>(
      "/live_api/liveroom/websocketinfo",
      { liveStreamId },
      rt.principalId,
    )
    const token = String(wi?.data?.token ?? d?.websocketInfo?.token ?? "")
    const urls = (wi?.data?.websocketUrls ?? d?.websocketInfo?.websocketUrls ?? []).filter(Boolean)
    if (!token || !urls.length) {
      console.warn(`[${this.botId}] 直播间 ${rt.principalId} 没拿到 token/websocketUrls，稍后重试`)
      this.scheduleOfflineRetry(rt)
      return
    }
    rt.token = token
    rt.urls = urls
    console.log(
      `[${this.botId}] 直播间 ${rt.principalId}${rt.roomTitle ? `（${rt.roomTitle}）` : ""} 开播中，liveStreamId=${liveStreamId}，节点 ${urls.length} 个`,
    )

    // 3. 连 WS
    this.openWs(rt)
  }

  private openWs(rt: RoomRuntime): void {
    if (this.stopped) return
    const raw = rt.urls[this.urlCursor++ % rt.urls.length]
    const url = /^wss?:\/\//i.test(raw) ? raw : `wss://${raw}`

    const ws = new WebSocket(url, {
      headers: {
        "User-Agent": DEFAULT_UA,
        Origin: "https://live.kuaishou.com",
        Referer: `https://live.kuaishou.com/u/${rt.principalId}`,
        ...(this.cookie ? { Cookie: this.cookie } : {}),
      },
      handshakeTimeout: 12000,
    })
    rt.ws = ws
    rt.entered = false

    ws.on("open", () => {
      // 首包必须在 50s 内发出，这里立即发
      const payload = encodeEnterRoom({
        token: rt.token,
        liveStreamId: rt.liveStreamId,
        pageId: rt.pageId,
        reconnectCount: rt.reconnectCount,
      })
      ws.send(encodeSocketMessage(PayloadType.CS_ENTER_ROOM, payload, CompressionType.NONE))
      this.startHeartbeat(rt)
    })

    ws.on("message", (data) => {
      const buf = Array.isArray(data)
        ? Buffer.concat(data as Buffer[])
        : Buffer.isBuffer(data)
          ? data
          : Buffer.from(new Uint8Array(data as ArrayBuffer))
      this.handleFrame(rt, buf)
    })

    ws.on("close", (code, reason) => {
      if (this.stopped) return
      rt.entered = false
      console.warn(`[${this.botId}] 直播间 ${rt.principalId} WS 断开 code=${code} ${reason?.toString() ?? ""}，准备重连`)
      this.scheduleReconnect(rt)
    })

    ws.on("error", (err) => {
      console.warn(`[${this.botId}] 直播间 ${rt.principalId} WS 异常:`, err.message)
    })
  }

  private handleFrame(rt: RoomRuntime, buf: Buffer): void {
    let sm
    try {
      sm = decodeSocketMessage(buf)
    } catch {
      return
    }
    if (!sm.payloadType) return

    const payload = inflatePayload(sm)
    if (!payload) return

    switch (sm.payloadType) {
      case PayloadType.SC_ENTER_ROOM_ACK: {
        rt.entered = true
        this.connected = true
        const ack = decodeEnterRoomAck(payload)
        if (ack.heartbeatIntervalMs > 0 && ack.heartbeatIntervalMs !== rt.heartbeatInterval) {
          rt.heartbeatInterval = ack.heartbeatIntervalMs
          this.startHeartbeat(rt)
        }
        console.log(`[${this.botId}] 已进入直播间 ${rt.principalId}，心跳 ${rt.heartbeatInterval}ms`)
        break
      }
      case PayloadType.SC_FEED_PUSH: {
        try {
          this.dispatchFeedPush(rt, decodeFeedPush(payload))
        } catch (e) {
          console.warn(`[${this.botId}] 解析弹幕推送失败:`, (e as Error).message)
        }
        break
      }
      case PayloadType.SC_ERROR: {
        console.warn(`[${this.botId}] 服务端错误帧，长度 ${payload.length}`)
        break
      }
      default:
        // 心跳 ACK / 观众列表 / 红包等暂不处理
        break
    }
  }

  private dispatchFeedPush(rt: RoomRuntime, push: ReturnType<typeof decodeFeedPush>): void {
    const ctx: ConvertContext = {
      botId: this.botId,
      selfId: this.selfId,
      roomId: rt.principalId,
      liveStreamId: rt.liveStreamId,
      roomTitle: rt.roomTitle,
    }

    for (const feed of push.commentFeeds) {
      if (!feed.content) continue
      // FEED_HIDDEN = 2，屏蔽词等不展示
      if (feed.showType === 2) continue
      this.emitEvent("group_message", commentToEvent(feed, ctx))
    }

    if (this.cfg.emitComboComment === true) {
      for (const feed of push.comboCommentFeeds) {
        this.emitEvent("notice", comboCommentToEvent(feed, ctx))
      }
    }

    if (this.cfg.emitGift !== false) {
      for (const feed of push.giftFeeds) {
        this.emitEvent("notice", giftToEvent(feed, ctx))
      }
    }

    if (this.cfg.emitLike === true) {
      for (const feed of push.likeFeeds) {
        this.emitEvent("notice", likeToEvent(feed, ctx))
      }
    }

    if (this.cfg.emitEnter === true) {
      for (const feed of push.shareFeeds) {
        this.emitEvent("notice", shareToEvent(feed, ctx))
      }
    }

    if (this.cfg.emitSystemNotice !== false) {
      for (const feed of push.systemNoticeFeeds) {
        if (!feed.content) continue
        this.emitEvent("notice", systemNoticeToEvent(feed, ctx))
      }
    }
  }

  // ─── 心跳 / 重连 ─────────────────────────────────────────────────

  private startHeartbeat(rt: RoomRuntime): void {
    this.stopHeartbeat(rt)
    const interval = Math.max(rt.heartbeatInterval, 5000)
    rt.heartbeatTimer = setInterval(() => {
      if (rt.ws?.readyState === WebSocket.OPEN) {
        try {
          rt.ws.send(
            encodeSocketMessage(PayloadType.CS_HEARTBEAT, encodeHeartbeat(Date.now()), CompressionType.NONE),
          )
        } catch {
          // 发送失败交给 close 事件重连
        }
      }
    }, interval)
  }

  private stopHeartbeat(rt: RoomRuntime): void {
    if (rt.heartbeatTimer) {
      clearInterval(rt.heartbeatTimer)
      rt.heartbeatTimer = undefined
    }
  }

  private scheduleReconnect(rt: RoomRuntime): void {
    if (this.stopped) return
    this.stopHeartbeat(rt)
    const base = Number(this.cfg.reconnectDelay ?? DEFAULT_RECONNECT_DELAY) || DEFAULT_RECONNECT_DELAY
    const delay = Math.min(base * Math.pow(2, rt.reconnectCount), 30000)
    rt.reconnectCount++
    if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer)
    rt.reconnectTimer = setTimeout(() => {
      this.joinRoom({ principalId: rt.principalId, name: rt.name }).catch((e) =>
        console.warn(`[${this.botId}] 直播间 ${rt.principalId} 重连失败:`, (e as Error).message),
      )
    }, delay)
  }

  private scheduleOfflineRetry(rt: RoomRuntime, delay: number = this.offlineRetryDelay): void {
    if (this.stopped) return
    if (rt.offlineTimer) clearTimeout(rt.offlineTimer)
    rt.offlineTimer = setTimeout(() => {
      this.joinRoom({ principalId: rt.principalId, name: rt.name }).catch((e) =>
        console.warn(`[${this.botId}] 直播间 ${rt.principalId} 重试失败:`, (e as Error).message),
      )
    }, delay)
  }

  private clearRoomTimers(rt: RoomRuntime): void {
    this.stopHeartbeat(rt)
    if (rt.reconnectTimer) {
      clearTimeout(rt.reconnectTimer)
      rt.reconnectTimer = undefined
    }
    if (rt.offlineTimer) {
      clearTimeout(rt.offlineTimer)
      rt.offlineTimer = undefined
    }
  }

  private get offlineRetryDelay(): number {
    return Number(this.cfg.offlineRetryDelay ?? DEFAULT_OFFLINE_RETRY) || DEFAULT_OFFLINE_RETRY
  }

  private get throttleRetryDelay(): number {
    return Number(this.cfg.throttleRetryDelay ?? DEFAULT_THROTTLE_RETRY) || DEFAULT_THROTTLE_RETRY
  }

  // ─── HTTP ────────────────────────────────────────────────────────

  private apiHeaders(principalId: string): Record<string, string> {
    return {
      "User-Agent": DEFAULT_UA,
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh;q=0.9",
      Referer: `https://live.kuaishou.com/u/${principalId}`,
      Origin: "https://live.kuaishou.com",
      ...(this.cookie ? { Cookie: this.cookie } : {}),
    }
  }

  private async getJson<T>(path: string, params: Record<string, string>, principalId: string): Promise<T | undefined> {
    const qs = new URLSearchParams(params).toString()
    const res = await fetch(`https://live.kuaishou.com${path}?${qs}`, {
      headers: this.apiHeaders(principalId),
      signal: AbortSignal.timeout(12000),
    })
    if (!res.ok) {
      console.warn(`[${this.botId}] ${path} HTTP ${res.status}`)
      return undefined
    }
    try {
      return (await res.json()) as T
    } catch {
      return undefined
    }
  }

  // ─── 能力 / API ──────────────────────────────────────────────────

  // 直播间只支持文本（收弹幕 / 发弹幕），无富媒体与群管理
  computeCapabilities(_event: BotEvent): Readonly<Capabilities> {
    return {
      text: true,
      image: false,
      video: false,
      audio: false,
      file: false,
      markdown: false,
      button: false,
      at: false,
      reply: false,
      face: false,
      forward: false,
    }
  }

  public async callApi<T = any>(action: string, params: Record<string, any> = {}): Promise<T> {
    if (action === "send_group_msg" || action === "send_private_msg" || action === "send_msg" || action === "send_comment") {
      const roomId = String(params.group_id ?? params.user_id ?? params.room_id ?? this.rooms[0]?.principalId ?? "")
      const text = segmentsToText(normalizeSegments(params.message ?? params.text ?? ""))
      return (await this.sendComment(roomId, text)) as T
    }
    if (action === "get_room_info") {
      const rt = this.runtimes.get(String(params.room_id ?? this.rooms[0]?.principalId ?? ""))
      if (!rt) throw new Error(`[${this.botId}] 未知直播间: ${params.room_id ?? ""}`)
      return {
        room_id: rt.principalId,
        live_stream_id: rt.liveStreamId,
        title: rt.roomTitle,
        entered: rt.entered,
        heartbeat_interval_ms: rt.heartbeatInterval,
      } as T
    }
    throw new Error(`[${this.botId}] 快手直播不支持的 API 操作: ${action}`)
  }

  // 发送弹幕（需要登录 cookie）
  // 实验性：接口字段随前端版本变化，失败会抛出服务端原始返回
  private async sendComment(roomId: string, text: string): Promise<any> {
    if (!text) return { result: 0, message: "空消息" }
    if (!this.cookie) {
      throw new Error(`[${this.botId}] 未配置 cookie，无法发送弹幕（接收不受影响）`)
    }
    const rt = this.runtimes.get(roomId)
    if (!rt) throw new Error(`[${this.botId}] 未知直播间: ${roomId}`)
    if (!rt.liveStreamId) {
      await this.joinRoom({ principalId: rt.principalId, name: rt.name })
    }
    if (!rt.liveStreamId) throw new Error(`[${this.botId}] 直播间 ${roomId} 未开播，无法发送`)

    const res = await fetch("https://live.kuaishou.com/live_api/liveroom/sendComment", {
      method: "POST",
      headers: {
        ...this.apiHeaders(rt.principalId),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ liveStreamId: rt.liveStreamId, content: text }),
      signal: AbortSignal.timeout(12000),
    })
    const json = (await res.json().catch(() => ({}))) as any
    if (json?.result !== 1) {
      throw new Error(`[${this.botId}] 发送弹幕失败: ${JSON.stringify(json).slice(0, 300)}`)
    }
    return {
      message_id: String(json?.data?.commentId ?? json?.data?.id ?? ""),
      raw: json,
    }
  }

  public async destroy(): Promise<void> {
    // super.destroy() 内部会调用 disconnect()，这里不再重复调用
    KuaishouLiveAdapterMap.delete(this.botId)
    await super.destroy()
  }
}

export function getKuaishouLiveAdapterById(botId: string): KuaishouLiveAdapter | undefined {
  return KuaishouLiveAdapterMap.get(botId)
}

// ─── 工具 ──────────────────────────────────────────────────────────

function randomId(): string {
  return Math.random().toString(36).slice(2, 12)
}

function segmentsToText(segments: Array<{ type: string; data: Record<string, any> }>): string {
  let text = ""
  for (const seg of segments) {
    if (seg.type === "text") text += String(seg.data?.text ?? "")
    else if (seg.type === "at") text += `@${seg.data?.name ?? ""} `
    else if (seg.type === "face") text += `[表情]`
  }
  return text.trim()
}

function readCookie(cookie: string, name: string): string {
  for (const part of String(cookie ?? "").split(";")) {
    const idx = part.indexOf("=")
    if (idx === -1) continue
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim()
  }
  return ""
}

// 支持：principalId / rooms: "a,b" / rooms: ["a"] / rooms: [{principalId,name}]
// 也支持直接粘贴直播间链接 https://live.kuaishou.com/u/xxx
function normalizeRooms(cfg: KuaishouLiveConfig): KuaishouRoomConfig[] {
  const out: KuaishouRoomConfig[] = []
  const seen = new Set<string>()
  const push = (input: unknown, name?: string) => {
    const id = normalizePrincipal(input)
    if (!id || seen.has(id)) return
    seen.add(id)
    out.push({ principalId: id, name })
  }

  push(cfg.principalId)
  const rooms = cfg.rooms
  if (typeof rooms === "string") {
    for (const part of rooms.split(/[\s,，;；]+/)) push(part)
  } else if (Array.isArray(rooms)) {
    for (const item of rooms) {
      if (typeof item === "string") push(item)
      else if (item && typeof item === "object") push((item as KuaishouRoomConfig).principalId, (item as KuaishouRoomConfig).name)
    }
  }
  return out
}

// livedetail 的 result 枚举（来自快手直播前端）
function describeResult(result: number): string {
  switch (result) {
    case 1:
      return "成功"
    case 2:
      return "请求过快（OPERATE_TOO_FAST），当前 IP/设备被限流，建议配置登录 cookie 或降低频率"
    case 15:
      return "请求 URI 被限流"
    case 109:
      return "未登录（USER_NOT_LOGIN）"
    case 671:
      return "主播未开播（LIVE_AUTHOR_NOT_ON_LIVE）"
    case 69101:
      return "主播已被封禁（BE_BANNED）"
    case 67601:
      return "私密直播间（SECRET_ROOM）"
    case 60200:
      return "需要登录（NEED_LOGIN）"
    case 400002:
      return "需要验证码（NEED_CAPTCHA）"
    default:
      return `未开播或不可用（result=${result || "unknown"}）`
  }
}

function normalizePrincipal(input: unknown): string {
  let s = String(input ?? "").trim()
  if (!s) return ""
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s)
      const seg = u.pathname.split("/").filter(Boolean)
      const idx = seg.indexOf("u")
      s = idx >= 0 && seg[idx + 1] ? seg[idx + 1] : seg[seg.length - 1] ?? ""
    } catch {
      return ""
    }
  }
  return s.replace(/^@/, "").trim()
}
