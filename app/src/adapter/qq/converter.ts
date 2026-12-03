import type { BotEvent } from "../../core/models/event.js"
import { MessageSegment, type MessageChain } from "../../core/models/message.js"
import type { QqGatewayPayload, QqMessageData } from "./types.js"
import { QQ_INTERACTION_TYPE } from "./types.js"
import type { QqAdapter } from "./client.js"

// 将 QQ 官方机器人事件转换为统一 BotEvent
// 事件来源（intents）：
// - 群@消息 GROUP_AT_MESSAGE_CREATE / 全量 GROUP_MESSAGE_CREATE（1<<25）
// - 单聊 C2C_MESSAGE_CREATE（1<<25）
// - 频道 @消息 AT_MESSAGE_CREATE / 全量 MESSAGE_CREATE（1<<30 或 1<<9）
// - 频道私信 DIRECT_MESSAGE_CREATE（1<<12）
// - 按钮/菜单交互 INTERACTION_CREATE（1<<26）
// - 群机器人进退、群成员变动、好友、主动消息开关、订阅状态、消息审核等通知
export function convertQqEvent(
  payload: QqGatewayPayload,
  botId: string,
  selfId: string,
  adapter: QqAdapter,
): void {
  const t = payload.t ?? ""
  const d = (payload.d ?? {}) as any
  const topEventId = String(payload.id ?? "")

  // ===== 消息事件 =====
  if (t === "GROUP_AT_MESSAGE_CREATE" || t === "GROUP_MESSAGE_CREATE") {
    // 官方会对同一 msg_id 重复推送，按 msg_seq / msg_idx 去重，避免插件重复响应
    if (adapter.isDuplicateMessage(messageDedupeKey(d))) return
    const event = buildMessageEvent({
      payload, d, botId, selfId, chatType: 1,
      groupId: String(d.group_openid ?? ""),
      userId: String(d.author?.member_openid ?? ""),
      postType: "group_message",
      adapter,
    })
    adapter.cacheMessage(event)
    adapter.emitEvent("group_message", event)
    // QQ 官方消息事件里 author.member_name 经常为空，异步补拉昵称
    void adapter.ensureGroupMemberNickname(
      String(d.group_openid ?? ""),
      String(d.author?.member_openid ?? ""),
    ).then((nick) => {
      if (nick && event.raw?.sender) {
        (event.raw.sender as Record<string, unknown>).nickname = nick
      }
    })
    return
  }

  if (t === "C2C_MESSAGE_CREATE") {
    if (adapter.isDuplicateMessage(messageDedupeKey(d))) return
    const event = buildMessageEvent({
      payload, d, botId, selfId, chatType: 2,
      groupId: "",
      userId: String(d.author?.user_openid ?? ""),
      postType: "private_message",
      adapter,
    })
    adapter.cacheMessage(event)
    adapter.emitEvent("private_message", event)
    return
  }

  if (t === "AT_MESSAGE_CREATE" || t === "MESSAGE_CREATE") {
    const event = buildMessageEvent({
      payload, d, botId, selfId, chatType: 0,
      groupId: String(d.channel_id ?? ""),
      userId: String(d.author?.id ?? d.author?.user_openid ?? ""),
      postType: "group_message",
      adapter,
    })
    adapter.cacheMessage(event)
    adapter.emitEvent("group_message", event)
    return
  }

  if (t === "DIRECT_MESSAGE_CREATE") {
    const event = buildMessageEvent({
      payload, d, botId, selfId, chatType: 0,
      groupId: "",
      userId: String(d.author?.id ?? d.author?.user_openid ?? ""),
      postType: "private_message",
      adapter,
    })
    // 频道私信保留 channel_id / guild_id 于 raw
    Object.assign(event.raw as object, { channel_id: String(d.channel_id ?? ""), guild_id: String(d.guild_id ?? "") })
    adapter.cacheMessage(event)
    adapter.emitEvent("private_message", event)
    return
  }

  // ===== 交互事件（按钮 / 菜单 / 反馈等）=====
  if (t === "INTERACTION_CREATE") {
    convertInteraction(payload, botId, selfId, adapter)
    return
  }

  // ===== 群机器人被加 / 被移出 =====
  if (t === "GROUP_ADD_ROBOT" || t === "GROUP_DEL_ROBOT") {
    const event = baseNotice(botId, selfId, "group_robot", t === "GROUP_ADD_ROBOT" ? "add" : "remove", d, topEventId, 1)
    event.groupId = String(d.group_openid ?? "")
    event.userId = String(d.op_member_openid ?? "")
    adapter.emitEvent("notice", event)
    return
  }

  // ===== 群成员进退（1<<24）=====
  if (t === "GROUP_MEMBER_ADD" || t === "GROUP_MEMBER_REMOVE") {
    const event = baseNotice(botId, selfId, "group_member", t === "GROUP_MEMBER_ADD" ? "increase" : "decrease", d, topEventId, 1)
    event.groupId = String(d.group_openid ?? "")
    event.userId = String(d.member_openid ?? "")
    adapter.emitEvent("notice", event)
    return
  }

  // ===== 用户申请加群（1<<24）=====
  if (t === "GROUP_JOIN_REQUEST") {
    const event = baseNotice(botId, selfId, "group_request", "add", d, topEventId, 1)
    event.groupId = String(d.group_openid ?? "")
    event.userId = String(d.member_openid ?? "")
    Object.assign(event.raw as object, {
      join_request_id: String(d.join_request_id ?? ""),
      comment: String(d.verify_info?.verify_message ?? ""),
      apply_source: String(d.apply_source ?? ""),
      invited_by: String(d.invited_by ?? ""),
      flag: String(d.join_request_id ?? ""),
    })
    adapter.emitEvent("notice", event)
    return
  }

  // ===== 好友增删 =====
  if (t === "FRIEND_ADD" || t === "FRIEND_DEL") {
    const event = baseNotice(botId, selfId, "friend", t === "FRIEND_ADD" ? "increase" : "decrease", d, topEventId, 2)
    event.userId = String(d.openid ?? "")
    adapter.emitEvent("notice", event)
    return
  }

  // ===== 单聊主动消息开关 =====
  if (t === "C2C_MSG_RECEIVE" || t === "C2C_MSG_REJECT") {
    const event = baseNotice(botId, selfId, "c2c_setting", t === "C2C_MSG_RECEIVE" ? "receive" : "reject", d, topEventId, 2)
    event.userId = String(d.openid ?? "")
    adapter.emitEvent("notice", event)
    return
  }

  // ===== 群主动消息开关 =====
  if (t === "GROUP_MSG_RECEIVE" || t === "GROUP_MSG_REJECT") {
    const event = baseNotice(botId, selfId, "group_setting", t === "GROUP_MSG_RECEIVE" ? "receive" : "reject", d, topEventId, 1)
    event.groupId = String(d.group_openid ?? "")
    event.userId = String(d.op_member_openid ?? "")
    adapter.emitEvent("notice", event)
    return
  }

  // ===== 订阅消息模板授权状态 =====
  if (t === "SUBSCRIBE_MESSAGE_STATUS") {
    const event = baseNotice(botId, selfId, "subscribe_status", "", d, topEventId, d.group_openid ? 1 : 2)
    event.groupId = String(d.group_openid ?? "")
    event.userId = String(d.openid ?? "")
    adapter.emitEvent("notice", event)
    return
  }

  // ===== 频道消息审核结果（1<<27）=====
  if (t === "MESSAGE_AUDIT_PASS" || t === "MESSAGE_AUDIT_REJECT") {
    const event = baseNotice(botId, selfId, "message_audit", t === "MESSAGE_AUDIT_PASS" ? "pass" : "reject", d, topEventId, 0)
    event.groupId = String(d.channel_id ?? "")
    adapter.emitEvent("notice", event)
    return
  }

  // ===== 音频 / 论坛 / 其他频道通知：统一透传为 notice =====
  if (
    t === "AUDIO_START" || t === "AUDIO_FINISH" || t === "AUDIO_OFFLINE" ||
    t === "FORUM_THREAD_CREATE" || t === "FORUM_THREAD_UPDATE" || t === "FORUM_THREAD_DELETE" ||
    t === "FORUM_POST_CREATE" || t === "FORUM_POST_DELETE" ||
    t === "FORUM_REPLY_CREATE" || t === "FORUM_REPLY_DELETE" ||
    t === "FORUM_PUBLISH_AUDIT_RESULT" ||
    t === "MESSAGE_REACTION_ADD" || t === "MESSAGE_REACTION_REMOVE" ||
    t === "OPEN_FORUM_THREAD_CREATE" || t === "OPEN_FORUM_THREAD_UPDATE" ||
    t === "OPEN_FORUM_THREAD_DELETE" || t === "OPEN_FORUM_POST_CREATE" ||
    t === "OPEN_FORUM_POST_DELETE" || t === "OPEN_FORUM_REPLY_CREATE" ||
    t === "OPEN_FORUM_REPLY_DELETE"
  ) {
    const event = baseNotice(botId, selfId, t.toLowerCase(), "", d, topEventId, 0)
    event.groupId = String(d.channel_id ?? "")
    event.userId = String(d.user_id ?? d.author?.id ?? "")
    adapter.emitEvent("notice", event)
    return
  }

  // 其余未识别事件忽略，避免向插件派发噪声
}

// 构建消息事件
function buildMessageEvent(args: {
  payload: QqGatewayPayload
  d: QqMessageData
  botId: string
  selfId: string
  chatType: number
  groupId: string
  userId: string
  postType: "group_message" | "private_message"
  adapter: QqAdapter
}): BotEvent {
  const { d, botId, selfId, chatType, groupId, userId, postType, payload, adapter } = args
  const message = buildMessageSegments(d)
  const isGroup = postType === "group_message"
  // 群聊昵称：先从 author.username 取（QQ官方新字段），空则从 adapter 缓存取
  const authorNickname = String(d.author?.username ?? d.author?.member_name ?? d.author?.user_name ?? "")
    || (chatType === 1 ? adapter.getCachedMemberNickname(groupId, userId) : "")
  const event: BotEvent = {
    botId,
    selfId,
    userId,
    groupId: isGroup ? groupId : undefined,
    message,
    postType,
    raw: {
      // 消息 ID（被动回复 msg_id）；顶层事件 ID（event_id）
      message_id: String(d.id ?? ""),
      event_id: String(payload.id ?? ""),
      message_type: Number(d.message_type ?? 0),
      chat_type: chatType,
      platform: "qq-official",
      sender: buildSender(d, chatType, authorNickname),
      time: toUnixSeconds(d.timestamp),
      group_openid: String(d.group_openid ?? ""),
      user_openid: String(d.author?.user_openid ?? d.author?.id ?? ""),
      guild_id: String(d.guild_id ?? ""),
      channel_id: String(d.channel_id ?? ""),
      raw_message: d,
    },
  }
  return event
}

// 交互事件转换
function convertInteraction(
  payload: QqGatewayPayload,
  botId: string,
  selfId: string,
  adapter: QqAdapter,
): void {
  const d = payload.d ?? {}
  const interactionId = String(d.id ?? "")
  const passiveEventId = String(payload.id ?? "")
  const type = Number(d.type ?? 0)
  const resolved = d.data?.resolved ?? {}
  const groupOpenid = String(d.group_openid ?? "")
  const memberOpenid = String(d.group_member_openid ?? "")
  const userOpenid = String(d.user_openid ?? (d.member?.user?.id ?? ""))
  const chatType = Number(d.chat_type ?? (groupOpenid ? 1 : userOpenid ? 2 : 0))

  // 仅 type=11（内联按钮）/12（快捷菜单）需要回应；
  // 必须立即 PUT /interactions/{interaction_id}，否则客户端一直 loading 直到超时。
  // 回应只负责停止 loading，业务消息另以事件最外层 id 作为 event_id 走被动发送。
  if ((type === QQ_INTERACTION_TYPE.INLINE_KEYBOARD || type === QQ_INTERACTION_TYPE.CALLBACK_COMMAND) && interactionId) {
    void adapter.ackInteraction(interactionId, 0).catch((e: unknown) => {
      console.error(`[${botId}] 交互回应失败: ${(e as Error)?.message ?? e}`)
    })
  }

  const buttonData = String(resolved.button_data ?? resolved.data ?? "")
  const message: MessageChain = buttonData ? [MessageSegment.text(buttonData)] : []

  const event: BotEvent = {
    botId,
    selfId,
    userId: chatType === 1 ? memberOpenid : userOpenid,
    groupId: chatType === 1 ? groupOpenid : chatType === 0 ? String(d.channel_id ?? "") : undefined,
    message,
    postType: "notice",
    raw: {
      notice_type: "interaction",
      sub_type: interactionSubType(type),
      interaction_id: interactionId,
      // 被动消息 event_id 取事件最外层 id（群 5 分钟 / 单聊 60 分钟窗口）
      event_id: passiveEventId,
      interaction_type: type,
      chat_type: chatType,
      platform: "qq-official",
      resolved: {
        button_id: String(resolved.button_id ?? resolved.feature_id ?? ""),
        button_data: buttonData,
        ...resolved,
      },
      group_openid: groupOpenid,
      member_openid: memberOpenid,
      user_openid: userOpenid,
      guild_id: String(d.guild_id ?? ""),
      channel_id: String(d.channel_id ?? ""),
      time: toUnixSeconds(d.timestamp),
      raw_event: d,
    },
  }
  adapter.emitEvent("notice", event)
}

// 交互类型 → sub_type 语义
function interactionSubType(type: number): string {
  switch (type) {
    case QQ_INTERACTION_TYPE.INLINE_KEYBOARD: return "button"
    case QQ_INTERACTION_TYPE.CALLBACK_COMMAND: return "command"
    case QQ_INTERACTION_TYPE.MESSAGE_FEEDBACK: return "feedback"
    case QQ_INTERACTION_TYPE.CLEAR_SESSION: return "clear_session"
    case QQ_INTERACTION_TYPE.STORY_CHANGE: return "story"
    case QQ_INTERACTION_TYPE.MODEL_SWITCH: return "model_switch"
    case QQ_INTERACTION_TYPE.USER_AUTHORIZE: return "user_authorize"
    case QQ_INTERACTION_TYPE.GROUP_AUTHORIZE: return "group_authorize"
    case QQ_INTERACTION_TYPE.GROUP_AUTHORIZE_CHANGE: return "group_authorize_change"
    default: return "unknown"
  }
}

// 通知事件基础结构
function baseNotice(
  botId: string,
  selfId: string,
  noticeType: string,
  subType: string,
  d: any,
  topEventId: string,
  chatType: number,
): BotEvent {
  return {
    botId,
    selfId,
    userId: "",
    message: [],
    postType: "notice",
    raw: {
      notice_type: noticeType,
      sub_type: subType,
      event_id: String(d.id ?? topEventId ?? ""),
      chat_type: chatType,
      platform: "qq-official",
      time: toUnixSeconds(d.timestamp ?? d.apply_at),
      raw_event: d,
    },
  }
}

// 构建发送者信息
function buildSender(d: QqMessageData, chatType: number, nicknameOverride?: string): Record<string, unknown> {
  const a = d.author ?? {}
  // QQ 官方群消息 author 里的昵称字段：username（用户昵称），member_name 已废弃
  const authorNick = String(a.username ?? a.member_name ?? a.user_name ?? "")
  if (chatType === 1) {
    return {
      user_id: String(a.member_openid ?? ""),
      member_openid: String(a.member_openid ?? ""),
      nickname: nicknameOverride || authorNick,
      member_role: String(a.member_role ?? ""),
      is_bot: !!a.bot,
    }
  }
  if (chatType === 2) {
    return {
      user_id: String(a.user_openid ?? ""),
      user_openid: String(a.user_openid ?? ""),
      nickname: nicknameOverride || authorNick,
      is_bot: !!a.bot,
    }
  }
  return {
    user_id: String(a.id ?? a.user_openid ?? ""),
    nickname: nicknameOverride || authorNick,
    avatar: String(a.avatar ?? ""),
    is_bot: !!a.bot,
    roles: Array.isArray(a.roles) ? a.roles : [],
  }
}

// 由消息事件构建消息段：文本（含 @ 解析）+ 附件 + markdown/ark/embed + 引用
function buildMessageSegments(d: QqMessageData): MessageChain {
  const segments: MessageChain = []
  const content = String(d.content ?? "")

  // 解析内嵌标记：<@!id>/<@id> 提及、<faceType=1,faceId="317",ext="..."> 表情
  // QQ 把 @ 和表情写在 content 文本里，不还原成消息段的话插件只能拿到一串原文
  const inlineRe = /<@!?([A-Za-z0-9_-]+)>|<faceType=(\d+),faceId="?(\d+)"?(?:(?:,|\s)ext="([^"]*)")?\/?>/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = inlineRe.exec(content)) !== null) {
    if (m.index > last) pushText(content.slice(last, m.index))
    if (m[1] !== undefined) {
      // @ 用户：数字 QQ 号或 openid 都按 at 段处理
      segments.push(MessageSegment.at(m[1]))
    } else {
      // 表情：faceType=1 系统表情，faceType=2 emoji
      const faceId = String(m[3] ?? "")
      const faceType = Number(m[2] ?? 1)
      const extRaw = String(m[4] ?? "")
      const extText = extRaw ? decodeFaceExt(extRaw) : ""
      const faceSeg = MessageSegment.face(faceId)
      faceSeg.data = {
        ...faceSeg.data,
        face_type: faceType,
        ...(extText ? { text: extText } : {}),
        ...(extRaw ? { ext_raw: extRaw } : {}),
      }
      segments.push(faceSeg)
    }
    last = m.index + m[0].length
  }
  if (last < content.length) pushText(content.slice(last))
  function pushText(t: string): void {
    const tt = t.trim()
    if (tt) segments.push(MessageSegment.text(tt))
  }

  // 附件：群/C2C 附件 url 为相对路径，补 files.qlogo.cn 主机
  for (const attachment of d.attachments ?? []) {
    const rawUrl = String(attachment.url ?? "")
    const url = /^https?:\/\//.test(rawUrl) ? rawUrl : `https://files.qlogo.cn${rawUrl.startsWith("/") ? "" : "/"}${rawUrl}`
    const ct = String(attachment.content_type ?? "")
    if (ct.startsWith("image") || /\.(png|jpe?g|gif|webp|bmp)$/i.test(rawUrl)) {
      segments.push(MessageSegment.image(url))
    } else if (ct.startsWith("video") || /\.(mp4|mov)$/i.test(rawUrl)) {
      segments.push(MessageSegment.video(url))
    } else if (ct.startsWith("audio") || /\.(silk|amr|wav|mp3|flac)$/i.test(rawUrl)) {
      segments.push(MessageSegment.record(url))
    } else {
      segments.push(MessageSegment.file({ url, name: String(attachment.filename ?? "file") }))
    }
  }

  // markdown / ark / embed / 引用
  if (d.markdown) {
    segments.push(MessageSegment.markdown({ content: String(d.markdown.content ?? content) }))
  }
  // 结构化卡片：接收侧字段名是 ark_data（发送侧才是 ark），文档 history 里的 d.ark 只在 v1 出现过
  const arkData = d.ark_data ?? d.ark
  if (arkData) segments.push(MessageSegment.json(JSON.stringify(arkData)))
  if (d.embed) segments.push(MessageSegment.embed(d.embed))

  // 引用消息（单聊/群聊 message_type=103）：
  // 官方协议里被引用内容不在 message_reference，而在 msg_elements（可递归），
  // 引用索引在 message_scene.ext 的 ref_msg_idx=xxx / 或 msg_elements[n].msg_idx。
  // message_reference 只有频道（v1 guild）消息才有，这里两条路径都要覆盖。
  const elements: any[] = Array.isArray(d.msg_elements) ? d.msg_elements : []
  const refIdx = pickRefMsgIdx(d, elements)
  if (elements.length > 0 || refIdx) {
    const first = elements[0] ?? {}
    const replySeg = MessageSegment.reply(refIdx || String(first.msg_idx ?? ""))
    // 补充被引用内容，供插件直接展示/判断，不必再调 get_msg
    replySeg.data = {
      ...replySeg.data,
      content: elements.map((el) => msgElementText(el)).filter(Boolean).join("\n"),
      user_id: String(first.author?.member_openid ?? first.author?.user_openid ?? first.author?.id ?? ""),
      nickname: String(first.author?.username ?? first.author?.member_name ?? ""),
      message_type: Number(d.message_type ?? 0),
    }
    segments.push(replySeg)
  } else if (d.message_reference?.message_id) {
    segments.push(MessageSegment.reply(String(d.message_reference.message_id)))
  }

  return segments
}

// 取引用消息索引：优先 message_scene.ext 里的 ref_msg_idx=xxx，退回 msg_elements[0].msg_idx
function pickRefMsgIdx(d: QqMessageData, elements: any[]): string {
  return pickSceneExt(d, "ref_msg_idx") || String(elements[0]?.msg_idx ?? "")
}

// 从 message_scene.ext（形如 ["msg_idx=x", "ref_msg_idx=y", "auth_token=z"]）取某个 key
function pickSceneExt(d: QqMessageData, key: string): string {
  const ext: unknown = (d.message_scene as any)?.ext
  if (!Array.isArray(ext)) return ""
  const prefix = `${key}=`
  for (const item of ext) {
    const kv = String(item ?? "")
    if (kv.startsWith(prefix)) return kv.slice(prefix.length)
  }
  return ""
}

// 消息去重 key：msg_id + (msg_seq | msg_idx)。官方同一 msg_id 会重复推送，缺 seq 时用消息索引兜底
function messageDedupeKey(d: QqMessageData): string {
  const msgId = String(d.id ?? "")
  if (!msgId) return ""
  const seq = String(d.msg_seq ?? pickSceneExt(d, "msg_idx") ?? "")
  return `${msgId}:${seq}`
}

// 表情 ext 是 base64 编码的 JSON（如 base64({"text":"滑稽"})），解出可读名字
function decodeFaceExt(ext: string): string {
  try {
    const raw = Buffer.from(ext, "base64").toString("utf8")
    const json = JSON.parse(raw)
    return String(json?.text ?? json?.name ?? "")
  } catch {
    return ""
  }
}

// 把一个 MsgElement（可能递归嵌套）摊平成可读文本
function msgElementText(el: any): string {
  if (!el || typeof el !== "object") return ""
  const parts: string[] = []
  const body = String(el.content ?? "").trim()
  if (body) parts.push(body)
  for (const child of Array.isArray(el.msg_elements) ? el.msg_elements : []) {
    const t = msgElementText(child)
    if (t) parts.push(t)
  }
  for (const att of Array.isArray(el.attachments) ? el.attachments : []) {
    parts.push(`[${String(att.content_type ?? "attachment").split("/")[0]}]`)
  }
  return parts.join("\n")
}

// ISO 时间串 / Unix 秒 → Unix 秒
function toUnixSeconds(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v
  if (typeof v === "string" && v) {
    const parsed = Date.parse(v)
    if (!Number.isNaN(parsed)) return Math.floor(parsed / 1000)
  }
  return Math.floor(Date.now() / 1000)
}

// 将消息段序列化为 QQ 纯文本（markdown/按钮/卡片等走独立字段，此处返回空）
export function segmentsToQqText(segments: Array<{ type: string; data: Record<string, any> }>): string {
  let text = ""
  for (const seg of segments) {
    switch (seg.type) {
      case "text":
        text += String(seg.data?.text ?? "")
        break
      case "at":
        text += `<@${seg.data?.qq ?? ""}>`
        break
      case "face":
        text += `<emoji:${seg.data?.id ?? ""}>`
        break
      case "image":
      case "video":
      case "record":
      case "file":
      case "json":
      case "ark":
      case "embed":
      case "music":
      case "forward":
      case "markdown":
      case "button":
        // 上述类型通过对应消息字段发送，不计入纯文本
        break
      default:
        break
    }
  }
  return text
}
