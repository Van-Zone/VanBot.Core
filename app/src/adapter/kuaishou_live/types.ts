// 快手直播适配器类型定义
import type { WebCommentFeed, WebGiftFeed, WebLikeFeed, WebShareFeed, WebSystemNoticeFeed } from "./proto.js"

export interface KuaishouRoomConfig {
  // 直播间主播的 principalId（快手号或数字 ID）
  principalId: string
  // 可选备注名，仅用于日志
  name?: string
}

export interface KuaishouLiveConfig {
  botId: string
  principalId?: string
  rooms?: string | string[] | KuaishouRoomConfig[]
  cookie?: string
  selfId?: string
  pageId?: string
  heartbeatInterval?: number
  reconnectDelay?: number
  offlineRetryDelay?: number
  throttleRetryDelay?: number
  emitGift?: boolean
  emitLike?: boolean
  emitEnter?: boolean
  emitSystemNotice?: boolean
  emitComboComment?: boolean
  ignoreSelf?: boolean
}

export interface RoomRunState {
  principalId: string
  name: string
  liveStreamId: string
  token: string
  pageId: string
  roomTitle: string
  entered: boolean
  reconnectCount: number
}

export interface RoomLiveDetail {
  result?: number
  liveStream?: { id?: string; title?: string; type?: string }
  author?: { name?: string; userName?: string; principalId?: string; living?: boolean }
  websocketInfo?: { token?: string; websocketUrls?: string[] }
}

export interface WebsocketInfoResp {
  result?: number
  token?: string
  websocketUrls?: string[]
}

export type KuaishouFeed =
  | { kind: "comment"; feed: WebCommentFeed }
  | { kind: "gift"; feed: WebGiftFeed }
  | { kind: "like"; feed: WebLikeFeed }
  | { kind: "share"; feed: WebShareFeed }
  | { kind: "notice"; feed: WebSystemNoticeFeed }
