// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

/**
 * panel/jianying-inspector.js 在真实面板运行时里的行为：
 * 加载面板脚本后 window.JianyingInspector 可用，输出的控件能被 DOM 解析，
 * 且与 editor.js 的 sliderRow / toggleRow / t 配合正常（不修改 editor.js）。
 */
const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')

interface PanelWindow {
  JianyingInspector?: {
    FALLBACK_TEXT: Record<string, string>
    audioControlsHtml(ctx: Record<string, unknown>): string
    videoControlsHtml(ctx: Record<string, unknown>): string
    adjustControlsHtml(ctx: Record<string, unknown>): string
    textControlsHtml(ctx: Record<string, unknown>): string
  }
  EditorCore?: Record<string, any>
  EditorUI?: Record<string, any>
  EditorBridge?: { pending?: unknown }
  DramaPanel?: Record<string, any>
}

function boot() {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const runtimeWindow: PanelWindow & Record<string, unknown> = {
    addEventListener() {},
    removeEventListener() {},
    parent: { postMessage() {} },
    location: window.location,
    localStorage: window.localStorage,
    prompt: () => '',
    confirm: () => true,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    innerWidth: 1440,
    innerHeight: 860,
  } as unknown as PanelWindow & Record<string, unknown>
  const sandbox = {
    window: runtimeWindow,
    document,
    location: window.location,
    localStorage: window.localStorage,
    fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
    Promise,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    console,
  }
  // 按面板加载顺序执行（不含 editor.js / editor-ui.js，只验证本模块与核心脚本的配合）。
  const scripts = ['locales.js', 'core.js', 'jianying.js', 'app.js', 'editor-core.js', 'jianying-inspector.js']
  runInNewContext(scripts.map(read).join('\n;\n'), sandbox)
  return runtimeWindow as PanelWindow & Record<string, unknown>
}

/** 复刻 editor.js 的 sliderRow / toggleRow 最小实现，用真实 DOM 校验产物结构。 */
function buildCtx(runtimeWindow: PanelWindow & Record<string, unknown>, clip: Record<string, any>) {
  const DP = runtimeWindow.DramaPanel!
  const t = (key: string) => DP.t('editor.' + key)
  const esc = (value: unknown) => DP.esc(String(value === undefined || value === null ? '' : value))
  const sliderRow = (options: Record<string, any>) =>
    '<div class="jy-ed-row"><span class="jy-ed-row-label">' + esc(options.label) + '</span><div class="jy-ed-row-control">' +
    '<input type="range" class="jy-ed-slider" min="' + options.min + '" max="' + options.max + '" step="' + options.step + '" value="' + esc(options.value) + '"' +
    ' data-act="editor:setClip" data-field="' + esc(options.key) + '" data-id="' + esc(options.id) + '" data-kind="number" data-display="' + esc(options.displayKind || 'number') + '"' +
    (options.disabled === true ? ' disabled' : '') + ' title="' + esc(options.label) + '" />' +
    '<span class="jy-ed-numbox' + (options.disabled === true ? ' is-disabled' : '') + '"><input type="text" class="jy-ed-num" data-act="editor:setClip" data-field="' + esc(options.key) + '" data-id="' + esc(options.id) + '" data-display="' + esc(options.displayKind || 'number') + '"' +
    (options.disabled === true ? ' disabled' : '') + ' /></span>' +
    '<button type="button" class="jy-ed-kf" data-act="editor:addKeyframe">☆</button></div></div>'
  const toggleRow = (options: Record<string, any>) =>
    '<label class="jy-ed-check-row' + (options.disabled ? ' is-disabled' : '') + '">' +
    '<input type="checkbox" class="jy-ed-check" data-act="editor:setClipFlag" data-field="' + esc(options.key) + '" data-id="' + esc(options.id) + '"' +
    (options.checked === true ? ' checked' : '') + (options.disabled ? ' disabled' : '') + ' />' +
    '<span class="jy-ed-check-label">' + esc(options.label) + '</span>' +
    (options.help ? '<span class="jy-ed-help" title="' + esc(options.helpText || '') + '">?</span>' : '') +
    (options.badge === 'ai' ? '<span class="jy-ai-badge">AI</span>' : '') +
    (options.expandable ? '<span class="jy-ed-expand">▾</span>' : '') +
    '</label>'
  return { clip, doc: runtimeWindow.EditorCore!.createDocument(), fps: 30, t, sliderRow, toggleRow }
}

function mount(html: string): HTMLElement {
  const host = document.createElement('div')
  host.innerHTML = html
  document.body.appendChild(host)
  return host
}

describe('panel/jianying-inspector.js 在面板运行时里', () => {
  it('加载后挂到 window.JianyingInspector，并带上 FALLBACK_TEXT', () => {
    const w = boot()
    expect(w.JianyingInspector).toBeDefined()
    expect(typeof w.JianyingInspector!.audioControlsHtml).toBe('function')
    expect(typeof w.JianyingInspector!.videoControlsHtml).toBe('function')
    expect(typeof w.JianyingInspector!.textControlsHtml).toBe('function')
    expect(w.JianyingInspector!.FALLBACK_TEXT['editor.inspEq']).toBe('均衡器')
    expect(w.JianyingInspector!.FALLBACK_TEXT['editor.inspAdjust']).toBe('调节')
  })

  it('音频控件渲染为真实 DOM：曲线下拉、5 个 EQ 预设、三段 EQ 滑杆与低切开关', () => {
    const w = boot()
    const clip = { id: 'clip-a', kind: 'audio', durationUs: 6_000_000, volume: 1, fadeInUs: 0, fadeOutUs: 0 }
    const host = mount(w.JianyingInspector!.audioControlsHtml(buildCtx(w, clip)))
    // 淡入/淡出曲线下拉各 4 项
    const curveSelects = host.querySelectorAll('select[data-act="editor:setClipCurve"]')
    expect(curveSelects).toHaveLength(2)
    expect((curveSelects[0] as HTMLSelectElement).getAttribute('data-field')).toBe('fadeInCurve')
    expect((curveSelects[1] as HTMLSelectElement).getAttribute('data-field')).toBe('fadeOutCurve')
    expect(curveSelects[0]!.querySelectorAll('option')).toHaveLength(4)
    expect((curveSelects[0] as HTMLSelectElement).value).toBe('linear')
    // 5 个均衡器预设按钮
    const presets = [...host.querySelectorAll('button[data-act="editor:applyEqPreset"]')].map(node => node.getAttribute('data-preset'))
    expect(presets).toEqual(['clearerVoice', 'backgroundMusic', 'phoneCall', 'fuller', 'crisper'])
    // 三段 EQ 滑杆
    for (const key of ['eqBass', 'eqMid', 'eqTreble']) {
      const slider = host.querySelector('input[type="range"][data-field="' + key + '"]') as HTMLInputElement | null
      expect(slider, key).not.toBeNull()
      expect(slider!.min).toBe('-12')
      expect(slider!.max).toBe('12')
      expect(slider!.step).toBe('0.5')
    }
    // 低切开关（非复选框 act）
    const cut = host.querySelector('input[data-act="editor:setClipFlag"][data-field="eqCutRumble"]') as HTMLInputElement | null
    expect(cut).not.toBeNull()
    expect(cut!.checked).toBe(false)
    expect(host.textContent).toContain('降低低频噪音(80Hz)')
    // 响度提示与 AI 徽标；所有功能免费可用，不出现 VIP 标记
    expect(host.querySelector('.jy-ed-hint')?.textContent).toBe('开启后可统一所单选或多选的原片段响度')
    expect(host.querySelectorAll('.jy-vip-badge')).toHaveLength(0)
    expect(host.textContent).not.toContain('VIP')
    expect(host.querySelectorAll('.jy-ai-badge')).toHaveLength(1)
    // 美化强度在未勾选人声美化时禁用
    expect((host.querySelector('input[data-field="voiceBeautifyLevel"].jy-ed-num') as HTMLInputElement).disabled).toBe(true)
  })

  it('视频控件渲染为真实 DOM：6 个对齐按钮、18 项混合模式与缩放重置按钮', () => {
    const w = boot()
    const clip = { id: 'clip-v', kind: 'video', durationUs: 4_000_000, scale: 100, opacity: 1, positionX: 0, positionY: 0, rotation: 0 }
    const host = mount(w.JianyingInspector!.videoControlsHtml(buildCtx(w, clip)))
    // 6 个对齐按钮，图标是内联 SVG
    const aligns = [...host.querySelectorAll('button[data-act="editor:alignClip"]')]
    expect(aligns.map(node => node.getAttribute('data-align'))).toEqual(['left', 'centerX', 'right', 'top', 'centerY', 'bottom'])
    for (const node of aligns) expect(node.querySelector('svg')).not.toBeNull()
    // 混合模式下拉 18 项，默认 normal
    const blend = host.querySelector('select[data-act="editor:setClipBlend"]') as HTMLSelectElement | null
    expect(blend).not.toBeNull()
    expect(blend!.getAttribute('data-field')).toBe('blendMode')
    expect(blend!.querySelectorAll('option')).toHaveLength(18)
    expect(blend!.value).toBe('normal')
    // 重置按钮：缩放（调色的重置在 adjustControlsHtml）
    expect(host.querySelector('button[data-act="editor:resetField"][data-field="scale"]')).not.toBeNull()
    expect(host.querySelector('button[data-act="editor:resetField"][data-field="exposure"]')).toBeNull()
    // 视频防抖开关
    expect(host.querySelector('input[data-act="editor:setClipFlag"][data-field="stabilize"]')).not.toBeNull()
    // 等比缩放开关与位置/旋转输入
    expect((host.querySelector('input[data-field="uniformScale"]') as HTMLInputElement).checked).toBe(true)
    expect(host.querySelector('input[data-field="positionX"]')).not.toBeNull()
    expect(host.querySelector('input[data-field="positionY"]')).not.toBeNull()
    expect(host.querySelector('input[data-field="rotation"]')).not.toBeNull()
  })

  it('调节控件渲染为真实 DOM：曝光/对比度/饱和度/色温/色调 5 项调色滑杆与重置按钮', () => {
    const w = boot()
    const clip = { id: 'clip-adj', kind: 'video', durationUs: 4_000_000 }
    const host = mount(w.JianyingInspector!.adjustControlsHtml(buildCtx(w, clip)))
    for (const key of ['exposure', 'contrast', 'saturation', 'temperature', 'tint']) {
      expect(host.querySelector('input[type="range"][data-field="' + key + '"]'), key).not.toBeNull()
    }
    expect(host.querySelector('button[data-act="editor:resetField"][data-field="exposure"]')).not.toBeNull()
    expect(host.textContent).toContain('调节')
  })

  it('文字控件渲染为真实 DOM：文本域、颜色输入、描边、开始/时长 ms 与音量', () => {
    const w = boot()
    const clip = { id: 'clip-t', kind: 'text', text: '你好', startUs: 2_000_000, durationUs: 3_000_000 }
    const host = mount(w.JianyingInspector!.textControlsHtml(buildCtx(w, clip)))
    const textarea = host.querySelector('textarea.jy-ed-textarea') as HTMLTextAreaElement | null
    expect(textarea).not.toBeNull()
    expect(textarea!.getAttribute('data-act')).toBe('editor:setClipText')
    expect(textarea!.getAttribute('data-id')).toBe('clip-t')
    expect(textarea!.value).toBe('你好')
    // 颜色与描边颜色
    const color = host.querySelector('input[type="color"][data-field="color"]') as HTMLInputElement | null
    const outline = host.querySelector('input[type="color"][data-field="outlineColor"]') as HTMLInputElement | null
    expect(color).not.toBeNull()
    expect(outline).not.toBeNull()
    expect(color!.getAttribute('data-act')).toBe('editor:setClipColor')
    expect(color!.value).toBe('#ffffff')
    // 字号 / 描边宽度 / 音量
    expect((host.querySelector('input[type="range"][data-field="fontSize"]') as HTMLInputElement).value).toBe('60')
    expect((host.querySelector('input[type="range"][data-field="outlineWidth"]') as HTMLInputElement).value).toBe('6')
    expect(host.querySelector('input[type="range"][data-field="volume"]')).not.toBeNull()
    // 加粗开关
    expect(host.querySelector('input[data-act="editor:setClipFlag"][data-field="bold"]')).not.toBeNull()
    // 开始/时长 ms 字段
    expect((host.querySelector('input[data-field="startUsMs"]') as HTMLInputElement).value).toBe('2000')
    expect((host.querySelector('input[data-field="durationUsMs"]') as HTMLInputElement).value).toBe('3000')
    expect(host.querySelector('input[data-field="startUsMs"]')!.getAttribute('data-kind')).toBe('ms')
  })

  it('ctx.t 返回 key 本身（主代理尚未合并 locale）时使用 FALLBACK_TEXT 中文文案', () => {
    const w = boot()
    // 面板运行时的 DP.t 在 language key 缺失时会原样返回 key。
    const ctx = buildCtx(w, { id: 'clip-x', kind: 'video', durationUs: 1_000_000 })
    ctx.t = (key: string) => 'editor.' + key
    const html = w.JianyingInspector!.videoControlsHtml(ctx)
    expect(html).toContain('位置大小')
    expect(html).toContain('混合模式')
    expect(html).toContain('正片叠底')
    expect(html).toContain('提亮')
    expect(html).not.toContain('>editor.insp')
    const adjustHtml = w.JianyingInspector!.adjustControlsHtml(ctx)
    expect(adjustHtml).toContain('调节')
    expect(adjustHtml).toContain('曝光')
    expect(adjustHtml).not.toContain('>editor.insp')
  })

  it('生成的控件不会因为脚本错误清掉面板 DOM', () => {
    const w = boot()
    const host = document.getElementById('app')!
    host.innerHTML = '<div class="sc-inspector jy-ed-inspector">ok</div>'
    const ctx = buildCtx(w, { id: 'clip-y', kind: 'audio', durationUs: 2_000_000 })
    expect(() => w.JianyingInspector!.audioControlsHtml(ctx)).not.toThrow()
    expect(document.getElementById('app')!.textContent).toBe('ok')
  })
})
