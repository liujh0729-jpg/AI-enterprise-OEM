/**
 * 把海报哲学渲染成 SVG（纯函数，无 IO）。
 *
 * 输出是一个自包含的 SVG 字符串：只用系统字体栈与几何，不引用外网字体或图片，
 * 因此能在本机 headless Chromium 里离线渲染成 PNG（经 ToolRun.render）。
 */
import type { PosterGrid, PosterPhilosophy } from './poster-philosophy.js'

/** XML 文本转义：标题与 meta 都是用户输入。 */
export function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, character => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[character] ?? character)
}

/** 字体栈：只用系统字体，保证离线渲染与各平台一致可读。 */
const SANS = "'Helvetica Neue', Helvetica, Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif"
const SERIF = "Georgia, 'Times New Roman', 'Songti SC', SimSun, serif"

/** 文字安全区的对齐方式：与版式规则一致（顶栏 / 居中 / 下三分之一）。 */
export type TextSafeZone = 'top' | 'center' | 'bottom'

/**
 * 照片模式：在一张照片上叠一层半透明渐变和一个空的文字安全区，
 * 让后续加的标题/详情在任何照片上都可读（对应 poster-craft 的文字安全区）。
 *
 * @param photoDataUrl - 已编码的照片（data URL）。
 * @param grid - 画布网格。
 * @param zone - 文字安全区位置。
 * @param tint - 渐变的深浅（0–1）。
 * @returns 自包含的 SVG：照片铺满，安全区为纯色/渐变且无任何文字。
 */
export function renderPhotoPosterSvg(
  photoDataUrl: string,
  grid: PosterGrid,
  zone: TextSafeZone = 'bottom',
  tint = 0.55,
): string {
  const strength = Math.min(1, Math.max(0.1, tint))
  const zoneHeight = Math.round(grid.height * 0.34)
  const y = zone === 'top' ? 0 : zone === 'center' ? Math.round((grid.height - zoneHeight) / 2) : grid.height - zoneHeight
  // 安全区用从透明到近黑的渐变：既压住照片细节，又保留底部亮度给浅色标题。
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${grid.width} ${grid.height}" width="${grid.width}" height="${grid.height}" role="img" aria-label="poster">`,
    '<defs>',
    '<linearGradient id="shade" x1="0" y1="0" x2="0" y2="1">',
    `<stop offset="0%" stop-color="#000" stop-opacity="${(strength * (zone === 'top' ? 0.9 : 0.1)).toFixed(3)}"/>`,
    `<stop offset="100%" stop-color="#000" stop-opacity="${(strength * (zone === 'top' ? 0.1 : 0.9)).toFixed(3)}"/>`,
    '</linearGradient>',
    '</defs>',
    `<image href="${photoDataUrl}" x="0" y="0" width="${grid.width}" height="${grid.height}" preserveAspectRatio="xMidYMid slice"/>`,
    `<rect x="0" y="${y}" width="${grid.width}" height="${zoneHeight}" fill="url(#shade)"/>`,
    // 一条细线界定安全区边界，属于结构而不是装饰。
    `<line x1="${grid.margin}" y1="${zone === 'bottom' ? y + 8 : y + zoneHeight - 8}" x2="${grid.width - grid.margin}" y2="${zone === 'bottom' ? y + 8 : y + zoneHeight - 8}" stroke="#fff" stroke-opacity="0.35" stroke-width="0.75"/>`,
    '</svg>',
  ].join('\n')
}

/** 配色：黑/白/灰，最多一种强调色。 */
function palette(paper: 'dark' | 'light'): { bg: string; ink: string; muted: string } {
  return paper === 'dark'
    ? { bg: '#0a0a0a', ink: '#f5f5f5', muted: '#8a8a8a' }
    : { bg: '#fafafa', ink: '#0a0a0a', muted: '#7a7a7a' }
}

/**
 * 把长标题按最大宽度折成多行（按字符估算，中文近似方字宽）。
 * @param title - 标题。
 * @param maxChars - 每行最多字符数。
 */
export function wrapTitle(title: string, maxChars: number): string[] {
  const limit = Math.max(1, Math.round(maxChars))
  const chars = [...title]
  const lines: string[] = []
  for (let index = 0; index < chars.length; index += limit) lines.push(chars.slice(index, index + limit).join(''))
  return lines.length ? lines : ['']
}

/**
 * 渲染海报 SVG。
 * @param philosophy - 由 composePhilosophy 生成（含参数与网格）。
 * @param content - 海报上的文字。
 * @returns 自包含的 SVG 字符串。
 */
export function renderPosterSvg(
  philosophy: PosterPhilosophy,
  content: { title: string; subtitle?: string; meta?: string; serif?: boolean },
): string {
  const { grid, params } = philosophy
  const { bg, ink, muted } = palette(params.paper)
  const family = content.serif ? SERIF : SANS
  // 每行字符数按标题字号估算：中文约等于字号宽度。
  // 极端参数（窄画布 + 大字号）会算出 0：给下限，避免每行 1 字把行数撑爆。
  const perLine = Math.max(4, Math.floor(grid.columnWidth / (grid.titleSize * 0.62)))
  const lines = wrapTitle(content.title, perLine)
  const blockHeight = lines.length * grid.baseline
  // 标题块垂直居中略偏上，偏移量来自“受控偏差”参数；块高于画布时钳在 0，标题不出画布上沿。
  const startY = Math.max(0, (grid.height - blockHeight) / 2 + grid.titleSize + grid.offset)
  const subtitle = content.subtitle ?? ''
  const meta = params.showMeta ? (content.meta ?? 'AIPDD') : ''

  const titleLines = lines.map((line, index) =>
    `<text x="${grid.margin}" y="${(startY + index * grid.baseline).toFixed(1)}" font-family="${family}" font-size="${grid.titleSize}" font-weight="600" letter-spacing="${(grid.titleSize * 0.02).toFixed(1)}" fill="${ink}">${escapeXml(line)}</text>`)

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${grid.width} ${grid.height}" width="${grid.width}" height="${grid.height}" role="img" aria-label="${escapeXml(content.title)}">`,
    `<rect width="${grid.width}" height="${grid.height}" fill="${bg}"/>`,
    '<g>',
    ...titleLines,
    subtitle
      ? `<text x="${grid.margin}" y="${(startY + blockHeight + grid.subtitleSize * 2).toFixed(1)}" font-family="${family}" font-size="${grid.subtitleSize}" font-weight="400" letter-spacing="1" fill="${muted}">${escapeXml(subtitle)}</text>`
      : '',
    // 一条细规则只在提供 meta 时出现，用来强化结构而不是装饰。
    meta
      ? `<line x1="${grid.margin}" y1="${grid.height - grid.margin - grid.metaSize * 2}" x2="${grid.width - grid.margin}" y2="${grid.height - grid.margin - grid.metaSize * 2}" stroke="${muted}" stroke-width="0.5" opacity="0.5"/>`
      : '',
    meta
      ? `<text x="${grid.width - grid.margin}" y="${grid.height - grid.margin}" text-anchor="end" font-family="${SANS}" font-size="${grid.metaSize}" letter-spacing="2" fill="${muted}">${escapeXml(meta)}</text>`
      : '',
    '</g>',
    '</svg>',
  ].filter(Boolean).join('\n')
}

/** 把 SVG 包进一个只含它的 HTML 文档，供 headless 渲染截图。 */
export function posterHtml(svg: string, width: number, height: number): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent}svg{display:block}</style></head><body>${svg.replace(/width="\d+" height="\d+"/u, `width="${width}" height="${height}"`)}</body></html>`
}
