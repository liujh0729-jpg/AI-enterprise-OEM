// Views for the two panels: the tool list and one tool's page. Plain JSON
// component trees (docs/plugins/components.md); every button is an action id
// the panel handles in lib/index.js.
//
// The tool page is pick-first: local tools always show the picture picker,
// then the options form, then Start — a run without a picture explains
// itself instead of pretending. Not-yet-connected tools show no run button
// at all: one honest callout and a way back.

import { SECTIONS, TOOLS, toolById } from './catalog.js'

const lang = (caps) => (typeof caps?.locale === 'string' && caps.locale.toLowerCase().startsWith('en') ? 'en' : 'zh')
const word = (caps, pair) => (lang(caps) === 'en' ? pair.en : pair.zh)

/** The list page: a card per section, a row per tool, and what still needs wiring. */
export function toolsView(state, caps) {
  const en = lang(caps) === 'en'
  const children = [
    { type: 'text', text: en ? 'Same ideas as the big editing apps, with our own UI, models and data.' : '同一个思路，界面、模型、数据都用我们自己的。', tone: 'muted' },
  ]
  for (const section of SECTIONS) {
    const tools = TOOLS.filter((t) => t.section === section.id)
    if (tools.length === 0) continue
    children.push({ type: 'text', text: word(caps, section.title) })
    children.push({
      type: 'list',
      items: tools.map((t) => ({
        title: word(caps, t.title),
        subtitle: word(caps, t.summary),
        icon: t.icon,
        trailing: t.uses === 'local' ? (en ? 'ready' : '可用') : (en ? 'soon' : '待接通'),
        action: { id: 'open', args: { tool: t.id } },
      })),
    })
  }
  if (state.last) {
    children.push({ type: 'text', text: en ? 'Last result' : '上一次结果' })
    children.push({ type: 'image', src: state.last.src, alt: state.last.alt, aspect: state.last.aspect, caption: state.last.caption })
  }
  return { v: 2, type: 'stack', title: en ? 'Creative tools' : '创作工具', children }
}

/** One tool's page: pick, set options, run, read the outcome. */
export function toolView(state, caps) {
  const en = lang(caps) === 'en'
  const tool = toolById(state.tool)
  if (!tool) return { v: 2, type: 'emptyState', title: en ? 'Tool not found' : '找不到工具', icon: 'warning', action: { label: en ? 'Back' : '返回', action: 'back', icon: 'reply' } }

  // Not connected on this host: say what it will do, say what it waits on, and stop there.
  if (tool.uses !== 'local') {
    const why = tool.uses === 'pending'
      ? (en ? 'This tool needs ffmpeg in the runtime, which this build does not ship yet.' : '这个工具需要运行环境里的 ffmpeg，当前版本还没有带上。')
      : (en ? 'This tool needs a model service. It is not connected on this host yet, and nothing is charged. The on-device tools marked 可用 work now.' : '这个工具需要模型服务，本主机还没接通，接通前不会扣费。标着「可用」的本机工具现在就能用。')
    return {
      v: 2,
      type: 'stack',
      title: word(caps, tool.title),
      children: [
        { type: 'text', text: word(caps, tool.summary), tone: 'muted' },
        { type: 'callout', tone: 'warn', text: why },
        { type: 'actions', items: [{ label: en ? 'Back' : '返回', icon: 'reply', action: 'back', style: 'plain' }] },
      ],
    }
  }

  const canPick = caps?.features?.includes('files')
  const st = state
  const children = [{ type: 'text', text: word(caps, tool.summary), tone: 'muted' }]
  if (!canPick) {
    children.push({ type: 'callout', tone: 'warn', text: en ? 'This connection cannot open the picture picker; the tool list still works.' : '当前连接不支持选图；工具列表仍然可以浏览。' })
  }
  if (st.files?.length) {
    children.push({
      type: 'keyValue',
      items: st.files.slice(0, 4).map((f, i) => [en ? `Picked ${i + 1}` : `已选 ${i + 1}`, `${f.name}`]),
    })
  }
  children.push(outcome(st, caps))
  const pickLabel = tool.accept === 'images'
    ? (en ? 'Pick up to 4 pictures' : '选择图片（最多4张）')
    : (en ? (st.files?.length ? 'Pick another picture' : 'Pick a picture') : (st.files?.length ? '再选一张' : '选择图片'))
  const top = []
  if (canPick && tool.accept !== 'none') top.push({ label: pickLabel, icon: 'image', action: 'pick' })
  if (tool.fields.length === 0) top.push({ label: en ? 'Start' : '开始', icon: 'play', action: 'run', style: 'primary' })
  if (top.length) children.push({ type: 'actions', items: top })
  if (tool.fields.length > 0) {
    children.push({
      v: 2,
      type: 'form',
      submit: 'run',
      submitLabel: en ? 'Start' : '开始',
      children: tool.fields.map((f) => field(f, (st.data ?? {})[f.key], caps, en)),
    })
  }
  const tail = []
  if (st.result?.saved) tail.push({ label: en ? 'Copy saved path' : '复制保存路径', icon: 'copy', action: 'copyPath', style: 'plain' })
  tail.push({ label: en ? 'Back' : '返回', icon: 'reply', action: 'back', style: 'plain' })
  children.push({ type: 'actions', items: tail })
  return { v: 2, type: 'stack', title: word(caps, tool.title), children }
}

function field(f, value, caps, en) {
  const label = word(caps, f.label)
  if (f.kind === 'select') {
    const options = f.options.map((o) =>
      typeof o === 'string' ? o : { label: word(caps, o.label), value: o.value })
    return { type: 'select', label, bind: `data.${f.key}`, options, ...(value !== undefined ? { value } : {}) }
  }
  if (f.kind === 'number') {
    return { type: 'number', label, bind: `data.${f.key}`, min: f.min, max: f.max, ...(value !== undefined ? { value } : {}) }
  }
  return { type: 'textField', label, bind: `data.${f.key}`, maxLength: f.maxLength ?? 200, ...(value ? { value } : {}) }
}

function outcome(state, caps) {
  const en = lang(caps) === 'en'
  const r = state.result
  if (!r) return { type: 'text', text: en ? 'Pick a picture, then press Start.' : '先选图片，再点开始。', tone: 'muted' }
  if (r.kind === 'error') return { type: 'callout', tone: 'bad', text: r.message }
  if (r.kind === 'info') return { type: 'callout', tone: 'info', text: r.message }
  if (r.kind === 'file' || r.kind === 'preview') {
    const out = r.preview
      ? { type: 'image', src: r.preview.src, alt: r.preview.alt, aspect: r.preview.aspect, caption: r.preview.caption }
      : { type: 'callout', tone: 'info', text: en ? 'The file is saved; its preview is too large to show here.' : '文件已保存；预览图太大，这里放不下了。' }
    return { v: 2, type: 'stack', children: [out, { type: 'keyValue', items: r.facts ?? [] }] }
  }
  return { type: 'callout', tone: 'good', text: r.message ?? 'ok' }
}
