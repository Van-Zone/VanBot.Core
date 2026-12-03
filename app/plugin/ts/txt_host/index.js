// 词库宿主插件：把手机框架的 .txt 词库跑在 VanBot.Core 上
//
// 目录约定（全部在 app/ 下，删掉本插件对框架没有任何影响）：
//   app/plugin/txt/      ← 词库丢这里（纯数据，不会被当成插件加载）
//   app/txt_host/数据/… ← $读/$写/$键列表 的落地目录（插件名套一层壳）
//   app/txt_host/_config/ ← 主人名单（手写输入）
//   app/txt_host/_state/  ← 群列表缓存等运行状态
//
// 加载方式：pluginManager 的市场目录只认 plugin/ts 下的扁平单文件，
// 所以分发形态是 plugin/ts/txt_host.js；同目录的 txt_host/ 是源码（子目录不参与扫描）。
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { definePlugin } from "../../../src/core/pluginContext.js"
import { get_bot } from "../../../src/core/botRegistry.js"
import { loadLexiconFile } from "./lib/parser.js"
import { handleMessage, handleEventSection } from "./lib/vm.js"
import { LexiconStore } from "./lib/store.js"

const HERE = path.dirname(fileURLToPath(import.meta.url))

// 从自身位置往上找框架根目录（含 src/index.js 与 plugin 的那一层），
// 这样放在 plugin/ts/txt_host 还是压缩后的 plugin/ts 都能定位到 app/
function findAppRoot() {
  let dir = HERE
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, "src", "index.js")) && fs.existsSync(path.join(dir, "plugin"))) return dir
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  return path.resolve(HERE, "../../..")
}

function readJson(file, def) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    return def
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf8")
}

// 框架事件 → 词库能用的字段
function describeEvent(event) {
  const segs = Array.isArray(event.message) ? event.message : []
  let text = ""
  const atUins = []
  const atNames = []
  let hasImage = false
  let hasFile = false
  for (const seg of segs) {
    const t = String(seg?.type ?? "")
    if (t === "text") text += String(seg.data?.text ?? "")
    else if (t === "at") {
      const qq = String(seg.data?.qq ?? seg.data?.user_id ?? seg.data?.id ?? "")
      const name = String(seg.data?.name ?? qq)
      if (qq && qq !== "all") {
        atUins.push(qq)
        atNames.push(name)
      }
      text += `@${name}`
    } else if (t === "image") hasImage = true
    else if (t === "file") hasFile = true
  }
  const raw = event.raw ?? {}
  const sender = raw.sender ?? {}
  const nickname = String(sender.card || sender.nickname || sender.name || event.userId || "")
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
    inviter: String(raw.operator_id ?? raw.user_id ?? ""),
  }
}

// notice 事件 → [段类型, 主题]
function noticeSubject(event) {
  const raw = event.raw ?? {}
  const nt = String(raw.notice_type ?? raw.noticeType ?? "")
  const sub = String(raw.sub_type ?? raw.subType ?? "")
  if (nt === "poke") return ["群聊消息", "戳一戳"]
  if (nt === "like") return ["系统消息", "收到点赞"]
  if (nt === "group_admin") return ["群聊消息", /de|unset|取消|撤/.test(sub) ? "群管删除" : "群管添加"]
  if (nt === "group_increase") return ["群聊消息", sub === "invite" ? "被动进群" : "主动进群"]
  if (nt === "group_decrease") return ["群聊消息", /kick|leave_self/.test(sub) ? "被动退群" : "主动退群"]
  if (nt === "group_upload") return ["群聊消息", "新文件"]
  return null
}

export default definePlugin(
  {
    name: "txt_host",
    version: "0.2.0",
    description: "手机框架词库运行时（Secluded / CLousX6 风格 .txt），词库放 plugin/txt 即插即用",
    requiresCapabilities: ["text"],
    permissions: ["user"],
  },
  (ctx) => {
    const state = {
      appRoot: "",
      lexDir: "",
      stores: new Map(), // 词库名 → LexiconStore（根目录 = app/<词库名>/）
      lexicons: new Map(),
      watcher: null,
      reloadTimer: null,
      lastTick: "",
      lastEvent: null,
      groups: new Set(),
      memberCache: new Map(), // groupId → { at, list }
    }

    // 每个词库一个自己的“世界”：app/<词库名>/ 就是它认为的最大目录（等价手机框架的引擎目录）
    // 词库写的路径原样拼在它下面，插件不改写、不猜测，只保证跑不出这个目录。
    const lexRoot = (name) => path.join(state.appRoot, String(name ?? "_"))
    const masterFileOf = (name) => path.join(lexRoot(name), "_config", "masters.txt")
    const groupsFileOf = (name) => path.join(lexRoot(name), "_state", "groups.json")

    function storeOf(lex) {
      const name = lex?.name ?? "_"
      let s = state.stores.get(name)
      if (!s) {
        s = new LexiconStore(lexRoot(name))
        state.stores.set(name, s)
      }
      return s
    }

    // 主人：纯输入项，插件不提供设置命令/页面。
    // 每个词库读自己的 app/<词库名>/_config/masters.txt（每行一个 QQ），缺了就建个空模板。
    const mastersOf = (name) => {
      const file = masterFileOf(name)
      let txt = ""
      try {
        txt = fs.readFileSync(file, "utf8")
      } catch {
        try {
          fs.mkdirSync(path.dirname(file), { recursive: true })
          fs.writeFileSync(file, "# 每行一个 QQ 号；这个文件是本词库的主人名单\n", "utf8")
        } catch {
          /* 建不出来就按没有主人处理 */
        }
        return []
      }
      const list = []
      for (const line of txt.split(/\r?\n/)) {
        const t = line.trim()
        if (t && !t.startsWith("#")) list.push(t)
      }
      return list
    }

    // 群列表落盘：$GroupListGet 要靠它，重启不能丢（每个词库目录各存一份）
    function loadGroups() {
      for (const name of state.lexicons.keys()) {
        const data = readJson(groupsFileOf(name), null)
        if (Array.isArray(data) && data.length) {
          state.groups = new Set(data.map(String))
          return
        }
      }
      state.groups = new Set()
    }
    function saveGroups() {
      for (const name of state.lexicons.keys()) {
        try {
          writeJson(groupsFileOf(name), [...state.groups])
        } catch {
          /* 落盘失败不影响运行 */
        }
      }
    }
    function noteGroup(gid) {
      if (!gid) return
      const id = String(gid)
      if (state.groups.has(id)) return
      state.groups.add(id)
      saveGroups()
    }

    function loadAll() {
      fs.mkdirSync(state.lexDir, { recursive: true })
      const files = fs.readdirSync(state.lexDir).filter((f) => /\.txt$/i.test(f))
      // 每个词库在 config.plugins 里各有开关（桌面端插件页的启用/停用写这里）：
      // 没条目默认启用，只有显式 enable:false 才算停用。
      let switches = {}
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(state.appRoot, "config.json"), "utf8"))
        if (raw && raw.plugins && typeof raw.plugins === "object") switches = raw.plugins
      } catch {
        switches = {}
      }
      const next = new Map()
      const off = []
      for (const f of files) {
        const full = path.join(state.lexDir, f)
        const lexName = path.basename(f, path.extname(f))
        const sw = switches[lexName]
        if (sw && sw.enable === false) {
          off.push(lexName)
          continue
        }
        try {
          const lex = loadLexiconFile(full)
          next.set(lex.name, lex)
        } catch (e) {
          console.warn(`[txt_host] 词库加载失败 ${f}: ${e?.message ?? e}`)
        }
      }
      state.lexicons = next
      const brief = [...next.values()].map((l) => `${l.name}(${l.sections.length}段/${l.lineCount}行)`).join("、")
      console.log(`[txt_host] 已加载词库 ${next.size} 个：${brief || "无"}；目录 ${state.lexDir}`)
      if (off.length) console.log(`[txt_host] 已按配置停用 ${off.length} 个词库：${off.join("、")}`)
      for (const lex of next.values()) {
        if (lex.warnings.length) {
          console.warn(`[txt_host] ${lex.name} 解析提醒 ${lex.warnings.length} 条：${lex.warnings.slice(0, 3).join("；")}`)
        }
      }
    }

    function scheduleReload() {
      if (state.reloadTimer) clearTimeout(state.reloadTimer)
      state.reloadTimer = setTimeout(() => {
        state.reloadTimer = null
        try {
          loadAll()
        } catch (e) {
          console.warn(`[txt_host] 热加载失败：${e?.message ?? e}`)
        }
      }, 400)
    }

    // 成员列表：带 60 秒缓存，群聊成员昵称 / 管理员判断 / 今日老婆 都靠它
    async function membersOf(event, groupId) {
      const gid = String(groupId ?? "")
      const hit = state.memberCache.get(gid)
      if (hit && Date.now() - hit.at < 60_000) return hit.list
      const bot = get_bot(event?.botId)
      if (!bot || typeof bot.callApi !== "function") return []
      const raw = await bot.callApi("get_group_member_list", { group_id: gid })
      const list = (Array.isArray(raw) ? raw : raw?.data ?? []).map((m) => ({
        Uin: String(m.user_id ?? m.uin ?? m.id ?? ""),
        Nick: String(m.card || m.nickname || m.name || ""),
        Role: String(m.role ?? "member"),
      }))
      state.memberCache.set(gid, { at: Date.now(), list })
      return list
    }

    // 统一执行环境：消息 / 消息子类型 / notice 三个分支共用
    function makeEnv(lex, event, info, extra = {}) {
      const bot = get_bot(event?.botId)
      const io = {
        async send(segs) {
          if (!event || !bot) return
          await ctx.reply(event, segs)
        },
        async sendTo(scene, target, segs) {
          if (!bot) return
          const t = scene === "group" ? { groupId: target } : { userId: target }
          await bot.sendMsg(t, segs, { capabilities: event?.capabilities })
        },
        async api(action, params) {
          if (!bot || typeof bot.callApi !== "function") throw new Error("当前没有可用的机器人连接")
          return bot.callApi(action, params)
        },
        groups: () => [...state.groups],
        members: (gid) => membersOf(event, gid),
        reload: async () => {
          loadAll()
        },
      }

      const builtins = {
        QQ: String(event?.userId ?? ""),
        昵称: info.nickname,
        群号: String(event?.groupId ?? ""),
        群名: info.groupName,
        Account: String(event?.selfId ?? ""),
        Robot: String(event?.selfId ?? ""),
        MsgId: info.msgId,
        消息来源: event?.postType === "private_message" ? "私聊消息" : "群聊消息",
        AtUin: info.atUin,
        AtName: info.atName,
        OpName: info.inviter,
        群主QQ: "",
        上线模式: "WebSocket",
        // 引擎目录 = 这个词库自己的根：app/<词库名>，词库里的 %引擎目录%/xxx 都落在这下面
        引擎目录: lexRoot(lex.name),
        ...(extra.builtins ?? {}),
      }
      // AtUin0 / AtUin1 …：批量禁言、批量拉黑靠它
      info.atUins.forEach((q, i) => {
        builtins[`AtUin${i}`] = q
        builtins[`AtName${i}`] = info.atNames[i] ?? q
      })
      builtins.AtUins = info.atUins
      builtins.AtNames = info.atNames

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
        args: [info.rawText],
      }
    }

    async function runLexicon(lex, event, info) {
      const env = makeEnv(lex, event, info)
      try {
        if (event.postType === "group_message") noteGroup(event.groupId)
        if (event.postType === "group_message" || event.postType === "private_message") {
          return await handleMessage(lex, env)
        }
        return null
      } catch (e) {
        console.warn(`[txt_host] ${lex.name} 执行异常：${e?.stack ?? e}`)
        return null
      }
    }

    return {
      onEnable: async () => {
        state.appRoot = findAppRoot()
        state.lexDir = path.join(state.appRoot, "plugin", "txt")
        state.stores = new Map()
        fs.mkdirSync(state.lexDir, { recursive: true })
        loadAll()

        // 每个词库一个根目录：app/<词库名>/（_config 放主人名单，_state 放群缓存）
        for (const lex of state.lexicons.values()) {
          fs.mkdirSync(path.join(lexRoot(lex.name), "_config"), { recursive: true })
          fs.mkdirSync(path.join(lexRoot(lex.name), "_state"), { recursive: true })
          mastersOf(lex.name) // 没有 masters.txt 就落一个空模板
        }
        loadGroups()

        // 词库热加载：丢新 .txt 进来即生效
        try {
          state.watcher = fs.watch(state.lexDir, { persistent: false }, () => scheduleReload())
        } catch {
          state.watcher = null
        }

        // 词库初始化：常见词库用它记运行时间
        for (const lex of state.lexicons.values()) {
          if (!lex.events.has("系统消息|词库初始化")) continue
          const env = {
            lex,
            store: storeOf(lex),
            io: {
              send: async () => {},
              sendTo: async () => {},
              api: async () => null,
              groups: () => [],
              members: async () => [],
            },
            builtins: { 引擎目录: lexRoot(lex.name) },
            masters: mastersOf(lex.name),
            caps: {},
            text: "",
            segments: [],
            event: null,
            args: [""],
          }
          handleEventSection(lex, env, "系统消息", "词库初始化").catch(() => {})
        }

        // [系统消息]定时任务：20 秒 tick，按分钟去重
        ctx.setInterval(() => {
          const d = new Date()
          const key = `${d.getHours()}:${d.getMinutes()}`
          if (key === state.lastTick) return
          state.lastTick = key
          const event = state.lastEvent
          if (!event) return
          for (const lex of state.lexicons.values()) {
            if (!lex.events.has("系统消息|定时任务")) continue
            const env = makeEnv(lex, event, describeEvent(event))
            env.io = { ...env.io, send: async () => {}, sendTo: async () => {} }
            handleEventSection(lex, env, "系统消息", "定时任务").catch((e) =>
              console.warn(`[txt_host] 定时任务异常：${e?.message ?? e}`),
            )
          }
        }, 20_000)

        console.log(
          `[txt_host] 词库目录 ${state.lexDir}；数据目录 ${state.stores.size} 个（app/<词库名>/…）；群缓存 ${state.groups.size} 个`,
        )
      },

      onDisable: () => {
        if (state.watcher) {
          try {
            state.watcher.close()
          } catch {
            /* ignore */
          }
          state.watcher = null
        }
        if (state.reloadTimer) clearTimeout(state.reloadTimer)
        state.reloadTimer = null
        state.memberCache.clear()
        state.lexicons = new Map()
        console.log("[txt_host] 已停用，词库全部卸载")
      },

      onEvent: async (event) => {
        if (!event || event.postType === "message_sent") return
        if (!state.lexicons.size) return
        state.lastEvent = event
        const info = describeEvent(event)

        if (event.postType === "group_message" || event.postType === "private_message") {
          // 消息子类型段：[群聊消息]图片 / [群聊消息]新文件
          let subject = null
          if (event.postType === "group_message") {
            if (info.hasImage) subject = "图片"
            else if (info.hasFile) subject = "新文件"
          }
          if (subject) {
            for (const lex of state.lexicons.values()) {
              if (!lex.events.has(`群聊消息|${subject}`)) continue
              try {
                await handleEventSection(lex, makeEnv(lex, event, info), "群聊消息", subject)
              } catch (e) {
                console.warn(`[txt_host] 子类型事件异常：${e?.message ?? e}`)
              }
            }
          }
          for (const lex of state.lexicons.values()) await runLexicon(lex, event, info)
          return
        }

        // notice / request → [群聊消息]xxx 或 [群通知]xxx
        const mapped = noticeSubject(event)
        if (!mapped) return
        const notify = mapped[1] === "主动进群" ? "别人进群主动" : mapped[1] === "被动进群" ? "别人进群被动" : null
        for (const lex of state.lexicons.values()) {
          const env = makeEnv(lex, event, info)
          try {
            if (notify && lex.events.has(`群通知|${notify}`)) {
              await handleEventSection(lex, env, "群通知", notify)
              continue
            }
            await handleEventSection(lex, env, mapped[0], mapped[1])
          } catch (e) {
            console.warn(`[txt_host] 事件处理异常：${e?.message ?? e}`)
          }
        }
      },
    }
  },
)
