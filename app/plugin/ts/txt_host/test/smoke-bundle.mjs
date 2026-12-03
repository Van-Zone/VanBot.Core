// 打包产物冒烟测试：只验证「单文件插件能被框架 API 正常激活/停用」，
// 不连 QQ，也不发消息（发消息要真 bot）。
// 用法：node app\plugin\ts\txt_host\test\smoke-bundle.mjs
const mod = await import(new URL("../../txt_host.js", import.meta.url).href)
const plugin = mod.default

console.log("meta:", JSON.stringify(plugin.meta))
console.log("handlers:", Object.keys(plugin.handlers ?? {}).join(", "))

const t0 = Date.now()
await plugin.handlers.onEnable?.()
console.log(`onEnable 完成（${Date.now() - t0} ms）`)

await plugin.handlers.onDisable?.()
console.log("onDisable 完成")

process.exit(0)
