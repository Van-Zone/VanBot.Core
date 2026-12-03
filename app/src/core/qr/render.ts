// 二维码渲染（框架通用能力）：把一段文本编码成二维码，给出
//   1) 终端可扫的半块字符图（▀▄█ 画法，桌面端执行窗口会把它重绘成图片）
//   2) 标准 SVG
// 编码器是 vendored 的 qrcodegen（MIT，见 qrcodegen.ts 头部许可），零外部依赖。

import { QrCode } from "./qrcodegen.js"

export interface QrRender {
  // 终端可扫的半块字符图
  ascii: string
  // 标准 SVG（可直接用浏览器打开）
  svg: string
  size: number
  version: number
  mask: number
}

function encode(text: string) {
  // 纠错级别 M：容错约 15%，兼顾尺寸和可扫性
  return QrCode.encodeText(text, QrCode.Ecc.MEDIUM)
}

function isDark(qr: any, x: number, y: number, border: number): boolean {
  const px = x - border
  const py = y - border
  if (px < 0 || py < 0 || px >= qr.size || py >= qr.size) return false
  return qr.getModule(px, py)
}

function buildSvg(qr: any, border: number): string {
  const dim = qr.size + border * 2
  const parts: string[] = []
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if (qr.getModule(x, y)) {
        parts.push(`M${x + border} ${y + border}h1v1h-1z`)
      }
    }
  }
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${dim}" height="${dim}" ` +
    `viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges">` +
    `<rect width="100%" height="100%" fill="#FFFFFF"/>` +
    `<g fill="#000000"><path d="${parts.join("")}"/></g>` +
    `</svg>`
  )
}

export function renderQr(text: string, border = 2): QrRender {
  const qr = encode(text)
  const lines: string[] = []
  // 每个字符代表纵向 2 个模块，终端字符高宽比约 2:1，扫出来是方的
  for (let y = 0; y < qr.size + border * 2; y += 2) {
    let line = ""
    for (let x = 0; x < qr.size + border * 2; x++) {
      const top = isDark(qr, x, y, border)
      const bottom = isDark(qr, x, y + 1, border)
      line += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " "
    }
    lines.push(line)
  }

  return {
    ascii: lines.join("\n"),
    svg: buildSvg(qr, 4),
    size: qr.size,
    version: qr.version,
    mask: qr.mask,
  }
}
