import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { composePhilosophy } from '../../pipeline/poster-philosophy.js'
import { posterHtml, renderPhotoPosterSvg, renderPosterSvg } from '../../pipeline/poster-svg.js'
import { flag, oneOf, text, uploads } from './shared.js'

/** 按扩展名给图片 MIME；未知按 PNG。 */
function mimeOfPhoto(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'gif') return 'image/gif'
  return 'image/png'
}

/**
 * 算法式海报：先把设计意图写成参数化哲学，再渲染成 SVG 海报并导出 PNG。
 *
 * 熔炼自 algorithmic-poster-philosophy：哲学先行，视觉只是系统的表达。
 * 纯本机渲染（随包 Chromium），不调用任何外部模型或 API。
 */
async function runPoster(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const theme = text(input.theme)
  if (!theme) throw new Error('请填写海报主题')
  const title = text(input.title) || theme
  const subtitle = text(input.subtitle)
  const meta = text(input.meta)
  const philosophy = composePhilosophy(theme, {
    paper: input.paper === 'light' ? 'light' : 'dark',
    ...(input.offset === undefined ? {} : { offset: Number(input.offset) }),
    ...(input.margin === undefined ? {} : { margin: Number(input.margin) }),
    showMeta: flag(input.showMeta, true),
  })
  run.progress(0, 2, '生成设计哲学与 SVG 版面')
  // 照片模式：上传一张图后，海报变成「照片 + 文字安全区」，标题另行叠加。
  const photo = uploads(input.photo)[0]
  const svg = photo !== undefined
    ? renderPhotoPosterSvg(
      `data:${mimeOfPhoto(photo.name)};base64,${(await run.read(photo.relative)).toString('base64')}`,
      philosophy.grid,
      oneOf(input.textZone, ['top', 'center', 'bottom'] as const, 'bottom'),
      Number(input.tint) || 0.55,
    )
    : renderPosterSvg(philosophy, {
      title,
      ...(subtitle ? { subtitle } : {}),
      ...(meta ? { meta } : {}),
      serif: flag(input.serif, false),
    })
  // SVG 本身也作为文本产物保存，方便继续编辑。
  const svgFile = await run.save(`poster-${Date.now().toString(36)}.svg`, Buffer.from(svg, 'utf8'))
  run.progress(1, 2, '渲染海报 PNG')
  const png = await run.render(posterHtml(svg, philosophy.grid.width, philosophy.grid.height), {
    width: philosophy.grid.width,
    height: philosophy.grid.height,
    name: `poster-${Date.now().toString(36)}`,
  })
  run.progress(2, 2, '完成')
  return {
    title,
    philosophy: {
      concept: philosophy.concept,
      visual_logic: philosophy.visualLogic,
      system_behavior: philosophy.systemBehavior,
      parametric: philosophy.parametric,
      emergence: philosophy.emergence,
    },
    grid: philosophy.grid,
    svg: svgFile,
    poster: png,
  }
}

/** 算法式海报：哲学 → 参数化版面 → SVG → PNG。 */
export const posterExecutor: ToolExecutor = {
  fields: [
    { key: 'theme', type: 'text', label: { zh: '主题', en: 'Theme' }, placeholder: { zh: '例如：沉默、边界、生长', en: 'e.g. silence, boundary, growth' } },
    { key: 'photo', type: 'upload', accept: 'image', multiple: false, label: { zh: '照片（可选，照片模式）', en: 'Photo (optional, photo mode)' }, hint: { zh: '上传后改为「照片 + 文字安全区」的海报，标题另加。', en: 'When provided, renders a photo poster with a text-safe zone instead of type-only.' } },
    {
      key: 'textZone', type: 'select', defaultValue: 'bottom', label: { zh: '文字安全区', en: 'Text-safe zone' },
      options: [{ value: 'top', label: { zh: '顶部', en: 'Top' } }, { value: 'center', label: { zh: '居中', en: 'Center' } }, { value: 'bottom', label: { zh: '下三分之一', en: 'Lower third' } }],
      hint: { zh: '只在照片模式生效。', en: 'Applies in photo mode only.' },
    },
    { key: 'tint', type: 'number', defaultValue: 0.55, min: 0.1, max: 1, step: 0.05, label: { zh: '压暗强度（照片模式）', en: 'Shade strength (photo mode)' } },
    { key: 'title', type: 'text', label: { zh: '标题（留空用主题）', en: 'Title (defaults to theme)' } },
    { key: 'subtitle', type: 'text', label: { zh: '副标题（可选）', en: 'Subtitle (optional)' } },
    { key: 'meta', type: 'text', label: { zh: '角落信息（可选）', en: 'Corner meta (optional)' }, placeholder: { zh: '例如：AIPDD · 2026', en: 'e.g. AIPDD · 2026' } },
    {
      key: 'paper', type: 'select', defaultValue: 'dark', label: { zh: '底色', en: 'Paper' },
      options: [{ value: 'dark', label: { zh: '近黑', en: 'Near-black' } }, { value: 'light', label: { zh: '纸白', en: 'Paper white' } }],
    },
    { key: 'offset', type: 'number', defaultValue: 1, min: 0, max: 2, step: 0.25, label: { zh: '排版偏移', en: 'Grid offset' }, hint: { zh: '标题相对网格的有意偏差（单位：1/4 标题字高），0 为严格对齐。', en: 'Intentional deviation from the grid in quarter title-heights; 0 is strict alignment.' } },
    { key: 'margin', type: 'number', defaultValue: 0.18, min: 0.05, max: 0.3, step: 0.01, label: { zh: '页边距（占宽度比例）', en: 'Margin (fraction of width)' } },
    { key: 'serif', type: 'switch', defaultValue: false, label: { zh: '衬线字体', en: 'Serif type' } },
    { key: 'showMeta', type: 'switch', defaultValue: true, label: { zh: '显示角落信息', en: 'Show corner meta' } },
  ],
  run: runPoster,
}
