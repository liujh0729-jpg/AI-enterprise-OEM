import type { ToolExecutor } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolRun, ToolFile } from '../run.js'
import { count, text } from './shared.js'

const BRIEF_TEMPLATES: Readonly<Record<string, string>> = {
  'product-launch': '描述模板：开场钩子 → 产品亮相 → 三个核心卖点 → 行动号召。文案短促有力，适合产品发布。',
  'data-report': '描述模板：以关键数字和图表为主，逐项揭示数据、对比与结论，最后给出行动建议。',
  'festival': '描述模板：节日氛围开场 → 品牌祝福 → 产品或服务露出 → 节日行动号召。',
  'brand-story': '描述模板：品牌起源 → 用户痛点 → 价值主张 → 愿景与行动号召。',
  'feature-intro': '描述模板：痛点场景 → 功能演示 → 使用收益 → 立即体验。',
}

function canvasFor(ratio: string): { width: number; height: number } {
  if (ratio === '16:9') return { width: 1280, height: 720 }
  if (ratio === '1:1') return { width: 960, height: 960 }
  if (ratio === '4:3') return { width: 1080, height: 810 }
  if (ratio === '3:4') return { width: 810, height: 1080 }
  return { width: 720, height: 1280 }
}

function withSeek(html: string, progress: number): string {
  const script = `<script>window.__t=${progress.toFixed(6)};try{if(typeof window.seek==='function'){window.seek(${progress.toFixed(6)})}else if(typeof window.render==='function'){window.render(${progress.toFixed(6)})}}catch(e){document.title='seek-error:'+e.message}</script>`
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${script}</body>`)
  return `${html}${script}`
}

function concatList(files: string[], durationPerFile: number): string {
  const lines: string[] = []
  for (const file of files) {
    const safe = file.split('\\').join('/').replace(/'/g, "'\\''")
    lines.push(`file '${safe}'`)
    lines.push(`duration ${durationPerFile.toFixed(4)}`)
  }
  const first = files[0]
  if (first !== undefined) lines.push(`file '${first.split('\\').join('/').replace(/'/g, "'\\''")}'`)
  return lines.join('\n') + '\n'
}

async function runMotionBlockbuster(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const brief = text(input.brief)
  const template = text(input.brief_template)
  const templateGuide = BRIEF_TEMPLATES[template] || ''
  const fullBrief = [templateGuide, brief].filter(Boolean).join('\n')
  const ratio = text(input.ratio) || '9:16'
  const style = text(input.style) || 'bold'
  const duration = count(input.duration, 6, 2, 30)
  const fps = count(input.fps, 12, 4, 24)
  const modelText = text(input.model_text)
  const canvas = canvasFor(ratio)
  run.progress(0, 4, '准备动效页面')
  let html = text(input.html)
  if (!html) {
    if (!fullBrief) throw new Error('请填写动效主题，或直接提供 HTML')
    html = await run.text({
      system: '你是前端动效设计师。只输出一个完整的 HTML 文档，不要解释，不要 Markdown 围栏。',
      user: [
        `为一个约 ${duration} 秒的动效短片写一个自包含的 HTML 页面。`,
        `画面尺寸 ${canvas.width}x${canvas.height}，深色电影感，风格：${style}。`,
        '硬性要求：',
        '- 所有 CSS 和 JS 内联；禁止引用任何外部字体、图片、脚本、网络请求。',
        '- 页面加载后读取 window.__t（0–1）；如果定义了 window.seek(t) 或 window.render(t)，必须按该时间点确定性地渲染画面，而不是依赖实时动画。',
        '- 用 DOM/SVG/Canvas 画文字、几何图形与转场；文字必须清楚可读。',
        `- 主题：${fullBrief}`,
      ].join('\n'),
      ...(modelText ? { model: modelText } : {}),
    })
    html = html.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim()
    if (!/<html[\s>]/i.test(html)) throw new Error('文本模型没有返回完整 HTML 文档')
  }
  const page = await run.save(`motion-${Date.now()}.html`, Buffer.from(html, 'utf8'))
  const frames = Math.min(320, Math.max(8, Math.round(duration * fps)))
  const rendered: ToolFile[] = []
  for (let index = 0; index < frames; index += 1) {
    run.progress(1, 3, `渲染动效帧 ${index + 1}/${frames}`)
    rendered.push(await run.render(withSeek(html, frames > 1 ? index / (frames - 1) : 1), {
      width: canvas.width,
      height: canvas.height,
      name: `motion-${index}`,
    }))
  }
  run.progress(2, 3, '编码成片')
  const list = await run.save('motion-list.txt', Buffer.from(concatList(rendered.map(frame => frame.path), 1 / fps), 'utf8'))
  const final = await run.asset(`motion-${Date.now()}.mp4`)
  await run.ffmpeg([
    '-y', '-f', 'concat', '-safe', '0', '-i', list.path,
    '-vsync', 'vfr', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    final.path,
  ], '编码动效大片')
  const info = await run.probe(final.relative)
  run.progress(3, 3, '完成')
  return {
    html_relative: page.relative,
    html_url: page.url,
    fps,
    frames,
    final_url: final.url,
    final_relative: final.relative,
    duration_sec: info.durationSec,
  }
}

/** Native motion blockbuster: text-authored HTML captured frame by frame with bundled Chromium. */
export const motionBlockbusterExecutor: ToolExecutor = {
  fields: [
    {
      key: 'brief_template',
      type: 'select',
      defaultValue: '',
      label: { zh: '描述模板', en: 'Brief template' },
      hint: { zh: '选择模板会把它作为描述结构附加到主题里。', en: 'The template adds a structure to the brief.' },
      options: [
        { value: '', label: { zh: '自定义', en: 'Custom' } },
        { value: 'product-launch', label: { zh: '产品发布', en: 'Product launch' } },
        { value: 'data-report', label: { zh: '数据汇报', en: 'Data report' } },
        { value: 'festival', label: { zh: '节日祝福', en: 'Festival' } },
        { value: 'brand-story', label: { zh: '品牌故事', en: 'Brand story' } },
        { value: 'feature-intro', label: { zh: '功能介绍', en: 'Feature intro' } },
      ],
    },
    {
      key: 'brief',
      type: 'textarea',
      label: { zh: '动效主题', en: 'Motion brief' },
      hint: { zh: '描述画面、文案、节奏；模型会写一个自包含的 MG 页面。', en: 'Describe the visuals, copy and pacing; a self-contained MG page is written.' },
    },
    {
      key: 'html',
      type: 'textarea',
      label: { zh: 'HTML 源码（可选）', en: 'HTML source (optional)' },
      hint: { zh: '直接提供完整 HTML；需读取 window.__t 或实现 window.seek(t)。', en: 'Provide a full HTML document; it must read window.__t or implement window.seek(t).' },
    },
    {
      key: 'style',
      type: 'select',
      defaultValue: 'bold',
      label: { zh: '风格', en: 'Style' },
      options: [
        { value: 'bold', label: { zh: '电影感', en: 'Cinematic' } },
        { value: 'tech', label: { zh: '科技感', en: 'Tech' } },
        { value: 'warm', label: { zh: '暖色', en: 'Warm' } },
        { value: 'minimal', label: { zh: '极简', en: 'Minimal' } },
        { value: 'neon', label: { zh: '霓虹赛博', en: 'Neon cyber' } },
        { value: 'paper', label: { zh: '纸张质感', en: 'Paper texture' } },
        { value: 'flat', label: { zh: '扁平插画', en: 'Flat illustration' } },
        { value: 'luxury', label: { zh: '高端质感', en: 'Premium' } },
      ],
    },
    {
      key: 'ratio',
      type: 'select',
      defaultValue: '9:16',
      label: { zh: '画幅', en: 'Aspect ratio' },
      options: ['9:16', '16:9', '1:1', '4:3', '3:4'].map(value => ({ value, label: { zh: value, en: value } })),
    },
    { key: 'duration', type: 'number', defaultValue: 6, min: 2, max: 30, label: { zh: '时长（秒）', en: 'Duration (seconds)' } },
    { key: 'fps', type: 'number', defaultValue: 12, min: 4, max: 24, label: { zh: '帧率', en: 'Frame rate' } },
    { key: 'model_text', type: 'model', modelKind: 'text', required: false, label: { zh: '文本模型', en: 'Text model' }, hint: modelFieldHint({ zh: '只在没有提供 HTML 时用于生成页面', en: 'Only used to build pages when no HTML is supplied' }) },
  ],
  run: runMotionBlockbuster,
}
