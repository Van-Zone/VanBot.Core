// 快手直播弹幕 protobuf 编解码（手写最小 wire-format，无第三方依赖）
// 协议来源：快手直播前端内嵌 KuaiShouPack + protodoc
// https://protodoc.io/qqxx6661/live-comment-control-stream/KuaiShouPack

import zlib from "node:zlib"

// ─── 通用 wire-format ────────────────────────────────────────────────
// 0 varint / 1 fixed64 / 2 length-delimited / 5 fixed32
export interface PbField {
  wire: number
  value: Buffer | bigint
}

export type PbMessage = Map<number, PbField[]>

function readVarint(buf: Buffer, offset: number): [bigint, number] {
  let result = 0n
  let shift = 0n
  let i = offset
  while (i < buf.length) {
    const b = buf[i]
    result |= BigInt(b & 0x7f) << shift
    i++
    if ((b & 0x80) === 0) return [result, i]
    shift += 7n
    if (shift > 70n) break
  }
  throw new Error("protobuf varint 越界")
}

export function decodePb(buf: Buffer): PbMessage {
  const out: PbMessage = new Map()
  let i = 0
  while (i < buf.length) {
    let tagVal: bigint
    ;[tagVal, i] = readVarint(buf, i)
    const field = Number(tagVal >> 3n)
    const wire = Number(tagVal & 7n)
    if (field === 0) break

    let value: Buffer | bigint
    if (wire === 0) {
      ;[value, i] = readVarint(buf, i)
    } else if (wire === 2) {
      let len: bigint
      ;[len, i] = readVarint(buf, i)
      const end = i + Number(len)
      if (end > buf.length) break
      value = buf.subarray(i, end)
      i = end
    } else if (wire === 5) {
      if (i + 4 > buf.length) break
      value = buf.subarray(i, i + 4)
      i += 4
    } else if (wire === 1) {
      if (i + 8 > buf.length) break
      value = buf.subarray(i, i + 8)
      i += 8
    } else {
      break
    }

    const arr = out.get(field)
    if (arr) arr.push({ wire, value })
    else out.set(field, [{ wire, value }])
  }
  return out
}

function first(m: PbMessage | undefined, field: number): PbField | undefined {
  return m?.get(field)?.[0]
}

export function pbString(m: PbMessage | undefined, field: number): string {
  const f = first(m, field)
  if (!f || !Buffer.isBuffer(f.value)) return ""
  return f.value.toString("utf8")
}

export function pbBytes(m: PbMessage | undefined, field: number): Buffer | undefined {
  const f = first(m, field)
  return f && Buffer.isBuffer(f.value) ? f.value : undefined
}

export function pbUint(m: PbMessage | undefined, field: number): number {
  const f = first(m, field)
  if (!f) return 0
  return Number(f.value)
}

export function pbBigUint(m: PbMessage | undefined, field: number): bigint {
  const f = first(m, field)
  if (!f) return 0n
  return typeof f.value === "bigint" ? f.value : BigInt(f.value.readUInt32LE(0) || 0)
}

export function pbMsg(m: PbMessage | undefined, field: number): PbMessage | undefined {
  const b = pbBytes(m, field)
  return b ? decodePb(b) : undefined
}

export function pbMsgs(m: PbMessage | undefined, field: number): PbMessage[] {
  const list = m?.get(field)
  if (!list) return []
  return list
    .filter((f) => Buffer.isBuffer(f.value))
    .map((f) => decodePb(f.value as Buffer))
}

// ─── 编码 ───────────────────────────────────────────────────────────
function writeVarint(value: number | bigint): Buffer {
  let v = BigInt(value)
  const bytes: number[] = []
  while (v >= 128n) {
    bytes.push(Number(v & 0x7fn) | 0x80)
    v >>= 7n
  }
  bytes.push(Number(v))
  return Buffer.from(bytes)
}

function tagBytes(field: number, wire: number): Buffer {
  return writeVarint((BigInt(field) << 3n) | BigInt(wire))
}

function encVarint(field: number, value: number | bigint): Buffer {
  return Buffer.concat([tagBytes(field, 0), writeVarint(value)])
}

function encString(field: number, value: string): Buffer {
  const b = Buffer.from(String(value ?? ""), "utf8")
  return Buffer.concat([tagBytes(field, 2), writeVarint(b.length), b])
}

function encBytes(field: number, b: Buffer): Buffer {
  return Buffer.concat([tagBytes(field, 2), writeVarint(b.length), b])
}

// PayloadType（只列用到的）
export const PayloadType = {
  CS_HEARTBEAT: 1,
  CS_PING: 4,
  SC_HEARTBEAT_ACK: 101,
  SC_ERROR: 103,
  CS_ENTER_ROOM: 200,
  SC_ENTER_ROOM_ACK: 300,
  SC_FEED_PUSH: 310,
  SC_RED_PACK_FEED: 330,
  SC_LIVE_WATCHING_LIST: 340,
} as const

export const CompressionType = {
  UNKNOWN: 0,
  NONE: 1,
  GZIP: 2,
  AES: 3,
} as const

export interface SocketMessage {
  payloadType: number
  compressionType: number
  payload: Buffer
}

// SocketMessage{payloadType=1, compressionType=2, payload=3}
export function encodeSocketMessage(
  payloadType: number,
  payload: Buffer,
  compressionType: number = CompressionType.NONE,
): Buffer {
  return Buffer.concat([
    encVarint(1, payloadType),
    encVarint(2, compressionType),
    encBytes(3, payload),
  ])
}

// CSWebEnterRoom{token=1, liveStreamId=2, reconnectCount=3, lastErrorCode=4, expTag=5, attach=6, pageId=7}
export function encodeEnterRoom(p: {
  token: string
  liveStreamId: string
  pageId: string
  reconnectCount?: number
  expTag?: string
}): Buffer {
  const parts = [
    encString(1, p.token),
    encString(2, p.liveStreamId),
    encVarint(3, p.reconnectCount ?? 0),
    encVarint(4, 0),
    encString(7, p.pageId),
  ]
  if (p.expTag) parts.push(encString(5, p.expTag))
  return Buffer.concat(parts)
}

// CSWebHeartbeat{timestamp=1}
export function encodeHeartbeat(timestamp: number = Date.now()): Buffer {
  return encVarint(1, timestamp)
}

// 解析 WebSocket 二进制帧
export function decodeSocketMessage(buf: Buffer): SocketMessage {
  const m = decodePb(buf)
  return {
    payloadType: pbUint(m, 1),
    compressionType: pbUint(m, 2),
    payload: pbBytes(m, 3) ?? Buffer.alloc(0),
  }
}

// payload 解压；AES 加密暂不支持（返回 null）
export function inflatePayload(sm: SocketMessage): Buffer | null {
  if (sm.compressionType === CompressionType.NONE || sm.compressionType === CompressionType.UNKNOWN) {
    return sm.payload
  }
  if (sm.compressionType === CompressionType.GZIP) {
    try {
      return zlib.gunzipSync(sm.payload)
    } catch {
      try {
        return zlib.inflateSync(sm.payload)
      } catch {
        return null
      }
    }
  }
  // AES 加密需要与服务端协商密钥，当前不处理
  return null
}

// ─── 下行结构解析 ──────────────────────────────────────────────────

export interface SimpleUserInfo {
  principalId: string
  userName: string
  headUrl: string
}

function decodeUser(m: PbMessage | undefined): SimpleUserInfo {
  return {
    principalId: pbString(m, 1),
    userName: pbString(m, 2),
    headUrl: pbString(m, 3),
  }
}

export interface WebCommentFeed {
  id: string
  user: SimpleUserInfo
  content: string
  color: string
  sortRank: number
  showType: number
  raw: PbMessage
}

export function decodeCommentFeed(m: PbMessage): WebCommentFeed {
  return {
    id: pbString(m, 1),
    user: decodeUser(pbMsg(m, 2)),
    content: pbString(m, 3),
    color: pbString(m, 6),
    sortRank: pbUint(m, 5),
    showType: pbUint(m, 7),
    raw: m,
  }
}

export interface WebGiftFeed {
  id: string
  user: SimpleUserInfo
  time: number
  giftId: number
  sortRank: number
  comboCount: number
  batchSize: number
  rank: number
  styleType: number
  starLevel: number
  mergeKey: string
  raw: PbMessage
}

export function decodeGiftFeed(m: PbMessage): WebGiftFeed {
  return {
    id: pbString(m, 1),
    user: decodeUser(pbMsg(m, 2)),
    time: Number(pbBigUint(m, 3)),
    giftId: pbUint(m, 4),
    sortRank: pbUint(m, 5),
    comboCount: pbUint(m, 8),
    batchSize: pbUint(m, 7),
    rank: pbUint(m, 9),
    styleType: pbUint(m, 14),
    starLevel: pbUint(m, 13),
    mergeKey: pbString(m, 6),
    raw: m,
  }
}

export interface WebLikeFeed {
  id: string
  user: SimpleUserInfo
  sortRank: number
  raw: PbMessage
}

export function decodeLikeFeed(m: PbMessage): WebLikeFeed {
  return {
    id: pbString(m, 1),
    user: decodeUser(pbMsg(m, 2)),
    sortRank: pbUint(m, 3),
    raw: m,
  }
}

export interface WebSystemNoticeFeed {
  id: string
  user: SimpleUserInfo
  time: number
  content: string
  displayType: number
  raw: PbMessage
}

export function decodeSystemNoticeFeed(m: PbMessage): WebSystemNoticeFeed {
  return {
    id: pbString(m, 1),
    user: decodeUser(pbMsg(m, 2)),
    time: Number(pbBigUint(m, 3)),
    content: pbString(m, 4),
    displayType: pbUint(m, 7),
    raw: m,
  }
}

export interface WebShareFeed {
  id: string
  user: SimpleUserInfo
  time: number
  thirdPartyPlatform: number
  raw: PbMessage
}

export function decodeShareFeed(m: PbMessage): WebShareFeed {
  return {
    id: pbString(m, 1),
    user: decodeUser(pbMsg(m, 2)),
    time: Number(pbBigUint(m, 3)),
    thirdPartyPlatform: pbUint(m, 4),
    raw: m,
  }
}

export interface WebComboCommentFeed {
  id: string
  content: string
  comboCount: number
  raw: PbMessage
}

export function decodeComboCommentFeed(m: PbMessage): WebComboCommentFeed {
  return {
    id: pbString(m, 1),
    content: pbString(m, 2),
    comboCount: pbUint(m, 3),
    raw: m,
  }
}

export interface SCWebFeedPush {
  displayWatchingCount: string
  displayLikeCount: string
  pendingLikeCount: number
  pushInterval: number
  commentFeeds: WebCommentFeed[]
  comboCommentFeeds: WebComboCommentFeed[]
  likeFeeds: WebLikeFeed[]
  giftFeeds: WebGiftFeed[]
  systemNoticeFeeds: WebSystemNoticeFeed[]
  shareFeeds: WebShareFeed[]
  raw: PbMessage
}

// SCWebFeedPush 字段编号
export function decodeFeedPush(buf: Buffer): SCWebFeedPush {
  const m = decodePb(buf)
  return {
    displayWatchingCount: pbString(m, 1),
    displayLikeCount: pbString(m, 2),
    pendingLikeCount: pbUint(m, 3),
    pushInterval: pbUint(m, 4),
    commentFeeds: pbMsgs(m, 5).map(decodeCommentFeed),
    comboCommentFeeds: pbMsgs(m, 7).map(decodeComboCommentFeed),
    likeFeeds: pbMsgs(m, 8).map(decodeLikeFeed),
    giftFeeds: pbMsgs(m, 9).map(decodeGiftFeed),
    systemNoticeFeeds: pbMsgs(m, 11).map(decodeSystemNoticeFeed),
    shareFeeds: pbMsgs(m, 12).map(decodeShareFeed),
    raw: m,
  }
}

export interface SCWebEnterRoomAck {
  minReconnectMs: number
  maxReconnectMs: number
  heartbeatIntervalMs: number
}

export function decodeEnterRoomAck(buf: Buffer): SCWebEnterRoomAck {
  const m = decodePb(buf)
  return {
    minReconnectMs: Number(pbBigUint(m, 1)),
    maxReconnectMs: Number(pbBigUint(m, 2)),
    heartbeatIntervalMs: Number(pbBigUint(m, 3)),
  }
}
