// 快手直播原始 feed → 框架统一事件
// 直播间按「群聊」处理：groupId = 主播 principalId（稳定），raw.live_stream_id 记录本场直播 ID
import type { BotEvent } from "../../core/models/event.js"
import type {
  WebCommentFeed,
  WebGiftFeed,
  WebLikeFeed,
  WebShareFeed,
  WebSystemNoticeFeed,
} from "./proto.js"

export interface ConvertContext {
  botId: string
  selfId: string
  roomId: string
  liveStreamId: string
  roomTitle?: string
}

const PLATFORM = "kuaishou_live"

function now(): number {
  return Math.floor(Date.now() / 1000)
}

// 快手时间戳多为毫秒；统一成秒
function normalizeTs(t: number): number {
  if (!t) return now()
  return t > 1e12 ? Math.floor(t / 1000) : t
}

function baseRaw(c: ConvertContext, extra: Record<string, unknown>): Record<string, any> {
  return {
    platform: PLATFORM,
    room_id: c.roomId,
    live_stream_id: c.liveStreamId,
    room_title: c.roomTitle ?? "",
    ...extra,
  }
}

function senderOf(user: { principalId: string; userName: string; headUrl: string }): Record<string, any> {
  return {
    user_id: user.principalId,
    nickname: user.userName,
    card: "",
    role: "member",
    head_url: user.headUrl,
  }
}

export function commentToEvent(feed: WebCommentFeed, c: ConvertContext): BotEvent {
  const time = now()
  return {
    botId: c.botId,
    selfId: c.selfId,
    userId: feed.user.principalId,
    groupId: c.roomId,
    message: [{ type: "text", data: { text: feed.content } }],
    postType: "group_message",
    time,
    raw: baseRaw(c, {
      message_id: feed.id,
      time,
      sender: senderOf(feed.user),
      feed: {
        id: feed.id,
        content: feed.content,
        color: feed.color,
        sort_rank: feed.sortRank,
        show_type: feed.showType,
      },
    }) as unknown as Record<string, any>,
  }
}

// 合并弹幕（同一内容连发）
export function comboCommentToEvent(
  feed: { id: string; content: string; comboCount: number },
  c: ConvertContext,
): BotEvent {
  const time = now()
  return {
    botId: c.botId,
    selfId: c.selfId,
    userId: "",
    groupId: c.roomId,
    message: [{ type: "text", data: { text: feed.content } }],
    postType: "notice",
    time,
    raw: baseRaw(c, {
      message_id: feed.id,
      notice_type: "live_combo_comment",
      time,
      combo_count: feed.comboCount,
      content: feed.content,
    }) as unknown as Record<string, any>,
  }
}

export function giftToEvent(feed: WebGiftFeed, c: ConvertContext): BotEvent {
  const time = normalizeTs(feed.time)
  const count = Math.max(feed.comboCount || feed.batchSize || 1, 1)
  return {
    botId: c.botId,
    selfId: c.selfId,
    userId: feed.user.principalId,
    groupId: c.roomId,
    message: [{ type: "text", data: { text: `${feed.user.userName} 送出礼物 ×${count}` } }],
    postType: "notice",
    time,
    raw: baseRaw(c, {
      message_id: feed.id,
      notice_type: "live_gift",
      sub_type: "gift",
      time,
      sender: senderOf(feed.user),
      gift: {
        gift_id: feed.giftId,
        combo_count: feed.comboCount,
        batch_size: feed.batchSize,
        rank: feed.rank,
        star_level: feed.starLevel,
        style_type: feed.styleType,
        merge_key: feed.mergeKey,
      },
    }) as unknown as Record<string, any>,
  }
}

export function likeToEvent(feed: WebLikeFeed, c: ConvertContext): BotEvent {
  const time = now()
  return {
    botId: c.botId,
    selfId: c.selfId,
    userId: feed.user.principalId,
    groupId: c.roomId,
    message: [{ type: "text", data: { text: `${feed.user.userName} 点赞` } }],
    postType: "notice",
    time,
    raw: baseRaw(c, {
      message_id: feed.id,
      notice_type: "live_like",
      time,
      sender: senderOf(feed.user),
    }) as unknown as Record<string, any>,
  }
}

export function shareToEvent(feed: WebShareFeed, c: ConvertContext): BotEvent {
  const time = normalizeTs(feed.time)
  return {
    botId: c.botId,
    selfId: c.selfId,
    userId: feed.user.principalId,
    groupId: c.roomId,
    message: [{ type: "text", data: { text: `${feed.user.userName} 分享了直播间` } }],
    postType: "notice",
    time,
    raw: baseRaw(c, {
      message_id: feed.id,
      notice_type: "live_enter",
      time,
      third_party_platform: feed.thirdPartyPlatform,
      sender: senderOf(feed.user),
    }) as unknown as Record<string, any>,
  }
}

export function systemNoticeToEvent(feed: WebSystemNoticeFeed, c: ConvertContext): BotEvent {
  const time = normalizeTs(feed.time)
  return {
    botId: c.botId,
    selfId: c.selfId,
    userId: feed.user.principalId,
    groupId: c.roomId,
    message: [{ type: "text", data: { text: feed.content } }],
    postType: "notice",
    time,
    raw: baseRaw(c, {
      message_id: feed.id,
      notice_type: "live_system_notice",
      time,
      display_type: feed.displayType,
      content: feed.content,
      sender: senderOf(feed.user),
    }) as unknown as Record<string, any>,
  }
}
