import type { BotEvent } from "../core/models/event.js"
import type { MessageChain } from "../core/models/message.js"
import { globalBus } from "../core/eventBus.js"
import { registerBot, registerSelfId, unregisterBot } from "../core/botRegistry.js"
import { normalizeEvent } from "../core/eventPipeline.js"
import { globalMiddleware } from "../core/middleware.js"
import { normalizeSegments } from "../core/messageUtils.js"
import type { AnySeg } from "../core/messageUtils.js"
import { applySendFallback } from "../core/sendPipeline.js"
import type { Capabilities } from "../core/capabilities.js"
import { FULL_CAPABILITIES } from "../core/capabilities.js"
import { claimSent } from "../core/sentRegistry.js"
import type { SendOptions, SendResult, SendTarget } from "../core/models/send.js"

// 发送上下文：可携带会话能力集，内核据此做发送降级
export interface SendContext {
  capabilities?: Readonly<Capabilities>
}

// 发送内容：字符串 / MessageSegment 链 / 裸消息段数组都接受，内核统一归一化
export type SendableMessage = MessageChain | AnySeg[] | string

// 适配器基类
// 所有协议适配器（OneBot11 / Milky / Satori / ...）都继承此类
// 内核职责（本类已处理，适配器无需关心）：
// - emitEvent：生成 traceId、归一化事件、填充会话能力集、跑中间件再派发
// - sendMsg：若提供 capabilities 则先执行内核发送降级，再交给适配器翻译
export abstract class BaseAdapter {
  // 框架内机器人标识
  public botId: string = ""
  // 是否已连接
  public connected: boolean = false
  // 收发统计（供代理 API 只读查询）
  public stats = { received: 0, sent: 0 }
  // 协议侧自身标识（适配器登录后设置，如 QQ 号 / 机器人名）
  public selfId: string = ""
  // 是否忽略机器人自己发出的消息（由 index.ts 按 bot 配置注入，默认 true）
  public ignoreSelf: boolean = true
  // 平台标识（适配器可覆盖；用于 message_sent 的 raw 与去重 key）
  public platform: string = ""

  constructor() {
    // 子类自行设置 this.botId 后会自动注册
  }

  abstract connect(): Promise<void>
  abstract disconnect(): Promise<void>
  // 平台 API 统一入口。对插件/内核暴露的契约默认 unknown（调用方需显式指定泛型或自行收窄），
  // 避免隐式 any 向业务层扩散；适配器内部实现属于协议翻译边界，可用 any 接收平台原始参数。
  abstract callApi<T = unknown>(action: string, params?: Record<string, unknown>): Promise<T>

  // 上报【会话粒度】能力集合。
  // 适配器可按事件（群/私聊/是否管理员）返回不同能力集；
  // 未实现默认全能力（与引入能力体系前行为一致）。
  // 例：QQ 群返回 { text,image,...,canMuteMember:true }，QQ 私聊无 canMuteMember。
  computeCapabilities(_event: BotEvent): Readonly<Capabilities> {
    return FULL_CAPABILITIES
  }

  // 发送群消息（ctx.capabilities 存在时先内核降级）
  async sendGroupMsg(
    groupId: number | string,
    chain: SendableMessage,
    ctx?: SendContext,
  ): Promise<unknown> {
    const res = await this.sendUnifiedMessage(
      { scene: "group", id: String(groupId) },
      chain,
      { capabilities: ctx?.capabilities },
    )
    return res.raw ?? res
  }

  // 发送私聊消息（ctx.capabilities 存在时先内核降级）
  async sendPrivateMsg(
    userId: number | string,
    chain: SendableMessage,
    ctx?: SendContext,
  ): Promise<unknown> {
    const res = await this.sendUnifiedMessage(
      { scene: "private", id: String(userId) },
      chain,
      { capabilities: ctx?.capabilities },
    )
    return res.raw ?? res
  }

  // ─── 统一发送入口 ───────────────────────────────────────────────
  // 内核唯一记账点：能力降级 → 适配器 transmit → 成功后才 stats.sent++
  // 并产生 message_sent（广播事件 + 日志行）。适配器只负责协议传输，
  // 不允许再自行 emit message_sent，避免「漏记」或「重复记」。
  async sendUnifiedMessage(
    target: SendTarget,
    chain: SendableMessage,
    opts: SendOptions = {},
  ): Promise<SendResult> {
    const segments = normalizeSegments(chain)
    const finalSegs = opts.capabilities
      ? applySendFallback(segments, opts.capabilities)
      : segments
    // 兼容老适配器：部分第三方适配器仍在自己的 callApi 里 stats.sent++。
    // 这里只在「transmit 期间计数没有变化」时补一次，避免双计；新适配器不应自行计数。
    const sentBefore = this.stats.sent
    const res = await this.transmit(target, finalSegs, opts)
    if (this.stats.sent === sentBefore) this.stats.sent++
    this.publishSent(target, finalSegs, res)
    return res
  }

  // 适配器唯一需要实现的发送方法：把标准化后的消息段交给平台，返回平台侧结果。
  // 默认实现兼容现有适配器：它们只实现了 callApi 的 send_group_msg / send_private_msg 映射。
  protected async transmit(
    target: SendTarget,
    segments: AnySeg[],
    opts: SendOptions = {},
  ): Promise<SendResult> {
    if (target.scene !== "group" && target.scene !== "private") {
      throw new Error(`[${this.botId}] 适配器 ${this.platformLabel()} 尚未实现 ${target.scene} 场景发送`)
    }
    const action = target.scene === "group" ? "send_group_msg" : "send_private_msg"
    const params: Record<string, unknown> = target.scene === "group"
      ? { group_id: target.id, message: segments }
      : { user_id: target.id, message: segments }
    if (opts.passive?.msgId) params.msg_id = opts.passive.msgId
    if (opts.passive?.eventId) params.event_id = opts.passive.eventId
    const r = await this.callApi(action, params)
    const raw = r as Record<string, any> | undefined
    return {
      messageId: String(raw?.message_id ?? raw?.id ?? ""),
      platform: this.platformLabel(),
      raw: r,
    }
  }

  private platformLabel(): string {
    if (this.platform) return this.platform
    const name = this.constructor?.name ?? "adapter"
    return name.replace(/Adapter$/i, "").toLowerCase() || "adapter"
  }

  // 自动判断群/私聊发送（ctx.capabilities 存在时先内核降级）
  async sendMsg(
    target: { groupId?: number | string; userId?: number | string },
    chain: SendableMessage,
    ctx?: SendContext,
  ): Promise<unknown> {
    if (target.groupId) {
      return this.sendGroupMsg(target.groupId, chain, ctx)
    }
    return this.sendPrivateMsg(target.userId ?? 0, chain, ctx)
  }

  // 以「回复某条事件」的方式发送：默认按事件所属群/私聊走 sendMsg。
  // 适配器可覆写以注入协议侧被动回复标识（如 QQ 的 msg_id / event_id）。
  async reply(
    event: BotEvent,
    chain: SendableMessage,
    ctx?: SendContext,
  ): Promise<unknown> {
    if (event.groupId) {
      return this.sendGroupMsg(event.groupId, chain, ctx)
    }
    return this.sendPrivateMsg(event.userId, chain, ctx)
  }

  // 发送成功记账：去重 → 广播 message_sent → 打一行收发日志
  private publishSent(target: SendTarget, segments: AnySeg[], result: SendResult): void {
    const platform = result.platform || this.platformLabel()
    const messageId = String(result.messageId ?? "")
    const gid = target.scene === "group" || target.scene === "channel" ? target.id : ""
    const uid = target.scene === "private" || target.scene === "dms" ? target.id : ""
    const raw = {
      ...((result.raw && typeof result.raw === "object") ? result.raw as Record<string, unknown> : {}),
      message_id: messageId,
      platform,
      scene: target.scene,
    }
    this.publishSentEvent({
      botId: this.botId,
      selfId: this.selfId || this.botId,
      userId: uid || gid,
      groupId: gid || undefined,
      message: segments,
      postType: "message_sent",
      raw,
      capabilities: FULL_CAPABILITIES,
      time: Math.floor(Date.now() / 1000),
    })
  }

  // 广播一条「已发出」事件：统一层和平台回显（如 OneBot message_sent）都走这里，
  // 按 platform:messageId 去重，保证一条平台消息只出现一次。
  private publishSentEvent(ev: BotEvent): void {
    const raw = (ev.raw ?? {}) as Record<string, any>
    const platform = String(raw.platform ?? this.platformLabel())
    const messageId = String(raw.message_id ?? raw.messageId ?? "")
    if (!claimSent(messageId ? `${platform}:${messageId}` : "")) return
    const gid = ev.groupId ? String(ev.groupId) : ""
    const uid = ev.userId ? String(ev.userId) : ""
    const out: BotEvent = {
      ...ev,
      botId: ev.botId || this.botId,
      selfId: ev.selfId || this.selfId || this.botId,
      userId: uid || gid,
      groupId: gid || undefined,
      postType: "message_sent",
      message: normalizeSegments(ev.message ?? []),
      raw: { ...raw, message_id: messageId, platform },
      capabilities: ev.capabilities ?? FULL_CAPABILITIES,
    }
    globalBus.emit("message_sent", out, this)
    // 消息可见性统一由实时事件流提供（source of truth），这里不再单独打收发日志
  }

  // 兼容旧入口：适配器确实无法走 sendMessage 时（例如发送由外部进程代理）可手动补记。
  // 正常发送路径不要调用它，统一走 sendMessage。
  protected emitMessageSent(groupId: string, userId: string, message: unknown): void {
    const gid = String(groupId ?? "")
    const uid = String(userId ?? "")
    this.publishSent(
      { scene: gid ? "group" : "private", id: gid || uid },
      normalizeSegments(message),
      { platform: this.platformLabel() },
    )
  }

  // 将转换后的统一事件派发到事件总线
  // 内核管道：生成 traceId → 归一化（ID 转字符串/时间统一/未知段占位/能力集）
  // → 中间件（快照记录）→ globalBus 派发给插件。
  // 同时自动登记 selfId 到全局注册表。
  // 统一处理 ignoreSelf：默认忽略机器人自己产生的消息（防止循环/刷屏）。
  // 子类在 config 里配置 `ignoreSelf: false` 可关闭（默认 true）。
  // 注意：ignoreSelf 由 index.ts 在创建适配器时显式注入，不再依赖子类私有的 cfg 字段。
  emitEvent(eventName: string, event: BotEvent): void {
    if (event.selfId) registerSelfId(this, event.selfId)
    // 平台回显「机器人发出的消息」：直接走统一记账（含去重），不能当收到的消息统计
    if (eventName === "message_sent") {
      this.publishSentEvent(event)
      return
    }
    if (this.ignoreSelf && event.selfId && event.userId && String(event.selfId) === String(event.userId)) {
      // 机器人自己发的消息，忽略
      return
    }
    this.stats.received++
    // 内核归一化（traceId / ID 字符串化 / 时间 / 未知段占位 / 能力集 / getCapabilities）
    const normalized = normalizeEvent(event, this)
    // 中间件（最内层触发插件分发）；fire-and-forget
    globalMiddleware.run(normalized, this, () => {
      globalBus.emit(eventName, normalized, this)
    }).catch((e) => console.error("[中间件] 管道执行异常:", e))
  }

  // 销毁适配器，释放资源
  async destroy(): Promise<void> {
    await this.disconnect()
    unregisterBot(this)
  }
}
