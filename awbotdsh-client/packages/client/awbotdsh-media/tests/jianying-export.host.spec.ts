/**
 * 剪映风格「导出」设置面板（panel/jianying-export.js）的纯计算与渲染契约：
 * 默认值、输出尺寸换算、码率与文件大小估算、大小/时长格式化、校验、
 * 导出请求整合、弹窗 HTML、DOM 读回与统计卡片局部刷新。
 *
 * 面板脚本是浏览器 IIFE，这里用 vm 沙箱 `{ window: {} }` 加载，取 window.JianyingExport；
 * 表单读回用 jsdom 渲染真实 DOM。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'

interface ExportSettings {
  format: string
  resolution: string
  shape: string
  codec: string
  quality: string
  includeAudio: boolean
  loudness: string
  rangeOnly: boolean
  filename: string
}

interface ExportRequest {
  name: string
  format: string
  resolution: string
  shape: string
  codec: string
  quality: string
  includeAudio: boolean
  loudness: string
  rangeOnly: boolean
  width: number
  height: number
  bitrate: number
  estimatedBytes: number
}

interface Validation {
  ok: boolean
  error: string
}

interface ExportDoc {
  width: number
  height: number
  fps: number
  name?: string
  inUs?: number
  outUs?: number
  clips: Array<{ kind: string; startUs: number; durationUs: number }>
}

interface ExportModalInput {
  settings: ExportSettings
  doc: ExportDoc
  t: (key: string) => string
  esc: (value: unknown) => string
  estimate?: { width?: number; height?: number; bytes?: number; durationText?: string }
  validation?: Validation
}

interface JianyingExportApi {
  defaults(): ExportSettings
  outputSize(width: number, height: number, resolution: string, shape: string): { width: number; height: number }
  estimateBitrate(width: number, height: number, fps: number, codec: string, quality: string): number
  estimateSizeBytes(settings: ExportSettings, doc: ExportDoc): number
  formatSize(bytes: number): string
  formatDuration(us: number): string
  validate(settings: ExportSettings, doc: ExportDoc): Validation
  toRequest(settings: ExportSettings, doc: ExportDoc): ExportRequest
  renderModal(input: ExportModalInput): string
  readSettings(root: Element): ExportSettings
  renderSummary(settings: ExportSettings, doc: ExportDoc): string
  exportCss(): string
}

function loadExport(): JianyingExportApi {
  const source = readFileSync(resolve(import.meta.dirname, '../panel/jianying-export.js'), 'utf8')
  const sandbox: { window: Record<string, unknown> } = { window: {} }
  runInNewContext(source, sandbox)
  const api = sandbox.window.JianyingExport as JianyingExportApi | undefined
  if (api === undefined) throw new Error('panel/jianying-export.js did not install window.JianyingExport')
  return api
}

const JX = loadExport()

const doc6s: ExportDoc = {
  width: 1920,
  height: 1080,
  fps: 30,
  name: '7月28日',
  clips: [
    { kind: 'video', startUs: 0, durationUs: 6_000_000 },
    { kind: 'audio', startUs: 0, durationUs: 6_000_000 },
  ],
}

const videoOnlyDoc: ExportDoc = {
  width: 1920,
  height: 1080,
  fps: 30,
  clips: [{ kind: 'video', startUs: 0, durationUs: 6_000_000 }],
}

const identityT = (key: string): string => key
const escapeForTest = (value: unknown): string => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;')

describe('JianyingExport.defaults', () => {
  it('返回与 Editroom ExportSheet 一致的默认值', () => {
    expect(JX.defaults()).toEqual({
      format: 'mp4',
      resolution: 'source',
      shape: 'original',
      codec: 'h264',
      quality: 'high',
      includeAudio: true,
      loudness: 'none',
      rangeOnly: false,
      filename: '',
    })
  })

  it('每次返回新对象，改动不影响下一次默认值', () => {
    const first = JX.defaults()
    first.format = 'wav'
    first.includeAudio = false
    expect(JX.defaults()).toEqual({
      format: 'mp4',
      resolution: 'source',
      shape: 'original',
      codec: 'h264',
      quality: 'high',
      includeAudio: true,
      loudness: 'none',
      rangeOnly: false,
      filename: '',
    })
    expect(first).not.toBe(JX.defaults())
  })
})

describe('JianyingExport.outputSize', () => {
  it('source + original 保持原比例与偶数尺寸', () => {
    expect(JX.outputSize(1920, 1080, 'source', 'original')).toEqual({ width: 1920, height: 1080 })
    expect(JX.outputSize(1080, 1920, 'source', 'original')).toEqual({ width: 1080, height: 1920 })
    expect(JX.outputSize(1921, 1081, 'source', 'original')).toEqual({ width: 1922, height: 1082 })
  })

  it('1080p 把短边缩放到 1080，横竖屏都保持比例', () => {
    expect(JX.outputSize(3840, 2160, '1080', 'original')).toEqual({ width: 1920, height: 1080 })
    expect(JX.outputSize(1920, 1080, '1080', 'original')).toEqual({ width: 1920, height: 1080 })
    expect(JX.outputSize(1080, 1920, '1080', 'original')).toEqual({ width: 1080, height: 1920 })
    expect(JX.outputSize(720, 1280, '1080', 'original')).toEqual({ width: 1080, height: 1920 })
  })

  it('720p / 1440p / 2160p 短边缩放', () => {
    expect(JX.outputSize(1920, 1080, '720', 'original')).toEqual({ width: 1280, height: 720 })
    expect(JX.outputSize(1920, 1080, '1440', 'original')).toEqual({ width: 2560, height: 1440 })
    expect(JX.outputSize(1920, 1080, '2160', 'original')).toEqual({ width: 3840, height: 2160 })
  })

  it('9:16 / 1:1 / 4:5 以最长边为高裁剪并取偶', () => {
    expect(JX.outputSize(1920, 1080, '1080', '9:16')).toEqual({ width: 1080, height: 1920 })
    expect(JX.outputSize(1920, 1080, '1080', '1:1')).toEqual({ width: 1080, height: 1080 })
    expect(JX.outputSize(1920, 1080, '1080', '4:5')).toEqual({ width: 1536, height: 1920 })
    expect(JX.outputSize(1080, 1920, 'source', '9:16')).toEqual({ width: 1080, height: 1920 })
    expect(JX.outputSize(1080, 1920, 'source', '1:1')).toEqual({ width: 1080, height: 1080 })
    expect(JX.outputSize(1080, 1920, 'source', '4:5')).toEqual({ width: 1536, height: 1920 })
  })

  it('非 9:16 / 1:1 / 4:5 的画幅值等同 original', () => {
    expect(JX.outputSize(1920, 1080, '720', 'unknown')).toEqual({ width: 1280, height: 720 })
    expect(JX.outputSize(1920, 1080, '720', '')).toEqual({ width: 1280, height: 720 })
  })
})

describe('JianyingExport.estimateBitrate', () => {
  it('1920×1080@30fps h264 high = 1920*1080*30*0.2 = 12441600 bps', () => {
    expect(JX.estimateBitrate(1920, 1080, 30, 'h264', 'high')).toBe(12441600)
  })

  it('hevc 在 bpp 上再乘 0.62', () => {
    expect(JX.estimateBitrate(1920, 1080, 30, 'hevc', 'high')).toBeCloseTo(1920 * 1080 * 30 * 0.2 * 0.62, 6)
    expect(JX.estimateBitrate(1920, 1080, 30, 'hevc', 'high')).toBe(7713792)
  })

  it('web 质量用 0.085', () => {
    expect(JX.estimateBitrate(1920, 1080, 30, 'h264', 'web')).toBe(1920 * 1080 * 30 * 0.085)
    expect(JX.estimateBitrate(1920, 1080, 30, 'h264', 'web')).toBeCloseTo(5287680, 6)
    expect(JX.estimateBitrate(1920, 1080, 30, 'hevc', 'web')).toBeCloseTo(1920 * 1080 * 30 * 0.085 * 0.62, 6)
  })

  it('帧率上限 60', () => {
    expect(JX.estimateBitrate(1920, 1080, 120, 'h264', 'high')).toBe(JX.estimateBitrate(1920, 1080, 60, 'h264', 'high'))
    expect(JX.estimateBitrate(1920, 1080, 120, 'h264', 'high')).toBe(1920 * 1080 * 60 * 0.2)
  })
})

describe('JianyingExport.estimateSizeBytes', () => {
  it('mp4：码率/8 * 秒 + 256kbps 音频', () => {
    const settings = JX.defaults()
    // 12441600/8*6 = 9331200；256000/8*6 = 192000；合计 9523200
    expect(JX.estimateSizeBytes(settings, doc6s)).toBe(9523200)
  })

  it('mp4 不带音频时不加音频字节', () => {
    const settings = { ...JX.defaults(), includeAudio: false }
    expect(JX.estimateSizeBytes(settings, doc6s)).toBe(9331200)
  })

  it('wav：48000 * 2 声道 * 3 字节 * 秒 = 288000 B/s', () => {
    const settings = { ...JX.defaults(), format: 'wav' }
    expect(JX.estimateSizeBytes(settings, doc6s)).toBe(48000 * 2 * 3 * 6)
    expect(JX.estimateSizeBytes(settings, doc6s)).toBe(1728000)
  })

  it('fcpxml 按 0 字节计', () => {
    expect(JX.estimateSizeBytes({ ...JX.defaults(), format: 'fcpxml' }, doc6s)).toBe(0)
  })

  it('无片段时为 0', () => {
    const empty: ExportDoc = { width: 1920, height: 1080, fps: 30, clips: [] }
    expect(JX.estimateSizeBytes(JX.defaults(), empty)).toBe(0)
    expect(JX.estimateSizeBytes({ ...JX.defaults(), format: 'wav' }, empty)).toBe(0)
  })

  it('按分辨率与画幅换算后的输出尺寸估算', () => {
    const settings = { ...JX.defaults(), resolution: '1080', shape: '1:1' }
    // 输出 1080×1080：1080*1080*30*0.2/8*6 + 192000 = 5248800 + 192000 = 5440800
    expect(JX.estimateSizeBytes(settings, doc6s)).toBe(1080 * 1080 * 30 * 0.2 / 8 * 6 + 256000 / 8 * 6)
  })

  it('rangeOnly 且有 inUs/outUs 时只按区间时长计算', () => {
    const ranged: ExportDoc = { ...doc6s, inUs: 1_000_000, outUs: 4_000_000 }
    const settings = { ...JX.defaults(), rangeOnly: true }
    // 3 秒：12441600/8*3 + 256000/8*3 = 4665600 + 96000 = 4761600
    expect(JX.estimateSizeBytes(settings, ranged)).toBe(4761600)
    // 未开启 rangeOnly 时仍按整条时间线
    expect(JX.estimateSizeBytes(JX.defaults(), ranged)).toBe(9523200)
    // 文档没有入出点时退回整条时间线
    expect(JX.estimateSizeBytes(settings, doc6s)).toBe(9523200)
  })
})

describe('JianyingExport.formatSize', () => {
  it('0 和非法值显示 0 B', () => {
    expect(JX.formatSize(0)).toBe('0 B')
    expect(JX.formatSize(-5)).toBe('0 B')
  })

  it('B / KB / MB / GB 边界与一位小数', () => {
    expect(JX.formatSize(1)).toBe('1 B')
    expect(JX.formatSize(1023)).toBe('1023 B')
    expect(JX.formatSize(1024)).toBe('1.0 KB')
    expect(JX.formatSize(1536)).toBe('1.5 KB')
    expect(JX.formatSize(1048575)).toBe('1024.0 KB')
    expect(JX.formatSize(1048576)).toBe('1.0 MB')
    expect(JX.formatSize(1572864)).toBe('1.5 MB')
    expect(JX.formatSize(1073741823)).toBe('1024.0 MB')
    expect(JX.formatSize(1073741824)).toBe('1.0 GB')
    expect(JX.formatSize(5368709120)).toBe('5.0 GB')
  })
})

describe('JianyingExport.formatDuration', () => {
  it('mm:ss 与 h:mm:ss', () => {
    expect(JX.formatDuration(0)).toBe('00:00')
    expect(JX.formatDuration(1_000_000)).toBe('00:01')
    expect(JX.formatDuration(59_000_000)).toBe('00:59')
    expect(JX.formatDuration(60_000_000)).toBe('01:00')
    expect(JX.formatDuration(3_599_000_000)).toBe('59:59')
    expect(JX.formatDuration(3_600_000_000)).toBe('1:00:00')
    expect(JX.formatDuration(3_661_000_000)).toBe('1:01:01')
    expect(JX.formatDuration(10_000_000_000)).toBe('2:46:40')
  })

  it('负数按 0 处理', () => {
    expect(JX.formatDuration(-5_000_000)).toBe('00:00')
  })
})

describe('JianyingExport.validate', () => {
  it('时间线为空 → 提示先添加素材', () => {
    const empty: ExportDoc = { width: 1920, height: 1080, fps: 30, clips: [] }
    expect(JX.validate(JX.defaults(), empty)).toEqual({ ok: false, error: '时间线为空，先添加素材' })
  })

  it('有片段但总时长 <= 0 → 同样提示时间线为空', () => {
    const zero: ExportDoc = { width: 1920, height: 1080, fps: 30, clips: [{ kind: 'video', startUs: 0, durationUs: 0 }] }
    expect(JX.validate(JX.defaults(), zero)).toEqual({ ok: false, error: '时间线为空，先添加素材' })
  })

  it('WAV 且没有音频片段 → 提示无法导出 WAV', () => {
    const settings = { ...JX.defaults(), format: 'wav' }
    expect(JX.validate(settings, videoOnlyDoc)).toEqual({ ok: false, error: '没有音频片段，无法导出 WAV' })
  })

  it('WAV 且有音频片段 → 通过', () => {
    const settings = { ...JX.defaults(), format: 'wav' }
    expect(JX.validate(settings, doc6s)).toEqual({ ok: true, error: '' })
  })

  it('MP4 / FCPXML 只要时间线非空就通过', () => {
    expect(JX.validate(JX.defaults(), videoOnlyDoc)).toEqual({ ok: true, error: '' })
    expect(JX.validate({ ...JX.defaults(), format: 'fcpxml' }, videoOnlyDoc)).toEqual({ ok: true, error: '' })
  })
})

describe('JianyingExport.toRequest', () => {
  it('整合所有字段，未填文件名时用文档名', () => {
    expect(JX.toRequest(JX.defaults(), doc6s)).toEqual({
      name: '7月28日',
      format: 'mp4',
      resolution: 'source',
      shape: 'original',
      codec: 'h264',
      quality: 'high',
      includeAudio: true,
      loudness: 'none',
      rangeOnly: false,
      width: 1920,
      height: 1080,
      bitrate: 12441600,
      estimatedBytes: 9523200,
    })
  })

  it('文档没有名称时退回 project', () => {
    const anonymous: ExportDoc = { ...doc6s, name: '' }
    expect(JX.toRequest(JX.defaults(), anonymous).name).toBe('project')
  })

  it('自定义文件名优先并去掉非法文件名字符', () => {
    const request = JX.toRequest({ ...JX.defaults(), filename: 'a/b\\c:d*e?f"g<h>i|j' }, doc6s)
    expect(request.name).toBe('abcdefghij')
  })

  it('只用空白字符的自定义文件名回退到文档名', () => {
    expect(JX.toRequest({ ...JX.defaults(), filename: '   ' }, doc6s).name).toBe('7月28日')
  })

  it('文件名全部是非法字符时回退到 project', () => {
    expect(JX.toRequest({ ...JX.defaults(), filename: '///::**??' }, doc6s).name).toBe('project')
  })

  it('反映分辨率/画幅/编码/质量/音频/响度/范围', () => {
    const settings: ExportSettings = {
      ...JX.defaults(),
      format: 'mp4',
      resolution: '1080',
      shape: '4:5',
      codec: 'hevc',
      quality: 'web',
      includeAudio: false,
      loudness: '-14',
      rangeOnly: true,
      filename: '导出版',
    }
    const ranged: ExportDoc = { ...doc6s, inUs: 1_000_000, outUs: 4_000_000 }
    const request = JX.toRequest(settings, ranged)
    expect(request.name).toBe('导出版')
    expect(request.loudness).toBe('-14')
    expect(request.rangeOnly).toBe(true)
    expect(request.includeAudio).toBe(false)
    expect(request.width).toBe(1536)
    expect(request.height).toBe(1920)
    expect(request.bitrate).toBeCloseTo(1536 * 1920 * 30 * 0.085 * 0.62, 6)
    expect(request.bitrate).toBe(JX.estimateBitrate(1536, 1920, 30, 'hevc', 'web'))
    expect(request.estimatedBytes).toBeCloseTo(1536 * 1920 * 30 * 0.085 * 0.62 / 8 * 3, 6)
    expect(request.estimatedBytes).toBe(JX.estimateSizeBytes(settings, ranged))
  })
})

describe('JianyingExport.renderModal', () => {
  const html = JX.renderModal({ settings: JX.defaults(), doc: doc6s, t: identityT, esc: escapeForTest })

  it('外层是遮罩与 role=dialog 的弹窗，标题为导出，带关闭按钮', () => {
    expect(html).toContain('<div class="jy-ex-mask" data-jy-export-mask>')
    expect(html).toContain('<div class="jy-ex-dialog" role="dialog" aria-modal="true"')
    expect(html).toContain('<div class="jy-ex-title">导出</div>')
    expect(html).toContain('<button type="button" class="jy-ex-close" data-act="editor:closeExport" title="关闭">×</button>')
  })

  it('包含所有表单控件与 data-ex-field 标记', () => {
    expect(html).toContain('type="text" class="jy-ex-input" data-ex-field="filename"')
    expect(html).toContain('placeholder="项目名称"')
    for (const field of ['format', 'resolution', 'shape', 'codec', 'quality', 'loudness']) {
      expect(html, field).toContain('<select class="jy-ex-select" data-ex-field="' + field + '">')
    }
    expect(html).toContain('type="checkbox" class="jy-ex-check" data-ex-field="includeAudio"')
    expect(html).toContain('type="checkbox" class="jy-ex-check" data-ex-field="rangeOnly"')
  })

  it('下拉选项与文案齐全', () => {
    for (const text of [
      '视频（MP4）', '音频（WAV）', 'FCPXML 时间线',
      '原始尺寸', '4K (2160)', '1440p', '1080p', '720p',
      '原始比例', '9:16', '1:1', '4:5',
      'H.264', 'HEVC',
      '高质量', '网页（小体积）',
      '包含音频', '保持混音', '-14 LUFS（网页、YouTube）', '-16 LUFS（播客）', '-23 LUFS（广播）',
      '只导出入出点范围',
    ]) {
      expect(html, text).toContain(text)
    }
    expect(html).toContain('<option value="source" selected>原始尺寸</option>')
    expect(html).toContain('<option value="mp4" selected>视频（MP4）</option>')
  })

  it('右侧统计卡片显示输出尺寸、帧率、时长与估算大小', () => {
    expect(html).toContain('class="jy-ex-summary"')
    expect(html).toContain('1920 × 1080')
    expect(html).toContain('30 fps')
    expect(html).toContain('00:06')
    expect(html).toContain('9.1 MB')
  })

  it('没有入出点时「只导出入点范围」禁用', () => {
    expect(html).toMatch(/<input type="checkbox" class="jy-ex-check" data-ex-field="rangeOnly" disabled \/>/)
  })

  it('有入出点时「只导出入点范围」可用', () => {
    const ranged: ExportDoc = { ...doc6s, inUs: 1_000_000, outUs: 4_000_000 }
    const rangedHtml = JX.renderModal({ settings: JX.defaults(), doc: ranged, t: identityT, esc: escapeForTest })
    expect(rangedHtml).not.toContain('data-ex-field="rangeOnly" disabled')
    expect(rangedHtml).toContain('data-ex-field="rangeOnly" />')
  })

  it('校验失败时显示错误文案并禁用导出按钮', () => {
    const empty: ExportDoc = { width: 1920, height: 1080, fps: 30, clips: [] }
    const invalid = JX.renderModal({ settings: JX.defaults(), doc: empty, t: identityT, esc: escapeForTest })
    expect(invalid).toContain('<div class="jy-ex-error" role="alert">时间线为空，先添加素材</div>')
    expect(invalid).toMatch(/data-act="editor:confirmExport" disabled>/)
    expect(html).not.toContain('jy-ex-error')
    expect(html).toContain('data-act="editor:confirmExport">导出</button>')
  })

  it('底部有取消与主导出按钮', () => {
    expect(html).toContain('<button type="button" class="jy-ex-btn" data-act="editor:closeExport">取消</button>')
    expect(html).toContain('<button type="button" class="jy-ex-btn is-primary" data-act="editor:confirmExport">导出</button>')
  })

  it('使用传入的 estimate 覆盖统计卡片数值', () => {
    const custom = JX.renderModal({
      settings: JX.defaults(),
      doc: doc6s,
      t: identityT,
      esc: escapeForTest,
      estimate: { width: 1280, height: 720, bytes: 1048576, durationText: '00:10' },
    })
    expect(custom).toContain('>1280 × 720<')
    expect(custom).toContain('>1.0 MB<')
    expect(custom).toContain('>00:10<')
  })

  it('ctx.t 返回 key 时中文兜底，返回译文时使用译文', () => {
    // editor.js 的 t(shortKey) 等价于 DP.t('editor.' + shortKey)
    const seen: string[] = []
    const english = (key: string): string => {
      seen.push(key)
      return ({
        exportTitle: 'Export',
        exportConfirm: 'Export',
        exportCancel: 'Cancel',
        exportEmptyTimeline: 'Timeline is empty, add clips first',
      } as Record<string, string>)[key] ?? key
    }
    const translated = JX.renderModal({ settings: JX.defaults(), doc: doc6s, t: english, esc: escapeForTest })
    expect(translated).toContain('<div class="jy-ex-title">Export</div>')
    expect(translated).toContain('>Cancel</button>')
    expect(translated).toContain('>Export</button>')
    // 传给 ctx.t 的是带 editor. 前缀的短键（editor.js 的 t 会自己补前缀）
    expect(seen).toContain('exportTitle')
    expect(seen).toContain('exportFormat')
    expect(seen.every(key => !key.startsWith('editor.'))).toBe(true)
    // 未翻译的 key 用中文兜底
    expect(translated).toContain('>文件名</span>')
    expect(translated).toContain('>只导出入出点范围</span>')
    const empty: ExportDoc = { width: 1920, height: 1080, fps: 30, clips: [] }
    const translatedError = JX.renderModal({ settings: JX.defaults(), doc: empty, t: english, esc: escapeForTest })
    expect(translatedError).toContain('>Timeline is empty, add clips first<')
    // ctx.t 直接返回完整 key 时也按中文兜底
    const fullKeyT = (key: string): string => 'editor.' + key
    const fallback = JX.renderModal({ settings: JX.defaults(), doc: doc6s, t: fullKeyT, esc: escapeForTest })
    expect(fallback).toContain('<div class="jy-ex-title">导出</div>')
  })

  it('用 ctx.esc 转义文件名，防止注入', () => {
    const injected = JX.renderModal({
      settings: { ...JX.defaults(), filename: '"><img src=x>' },
      doc: doc6s,
      t: identityT,
      esc: escapeForTest,
    })
    expect(injected).toContain('value="&quot;&gt;&lt;img src=x&gt;"')
    expect(injected).not.toContain('<img src=x>')
  })
})

describe('JianyingExport.renderSummary 与 readSettings（jsdom）', () => {
  function mount(settings: ExportSettings, doc: ExportDoc): { root: Element; dom: JSDOM } {
    const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>')
    const host = dom.window.document.getElementById('host') as HTMLElement
    host.innerHTML = JX.renderModal({ settings, doc, t: identityT, esc: escapeForTest })
    return { root: host, dom }
  }

  it('renderSummary 只输出统计卡片，不包含遮罩和表单', () => {
    const summary = JX.renderSummary(JX.defaults(), doc6s)
    expect(summary).toContain('class="jy-ex-summary"')
    expect(summary).toContain('1920 × 1080')
    expect(summary).toContain('30 fps')
    expect(summary).toContain('00:06')
    expect(summary).toContain('9.1 MB')
    expect(summary).not.toContain('jy-ex-mask')
    expect(summary).not.toContain('data-ex-field')
    expect(summary).not.toContain('jy-ex-btn')
  })

  it('readSettings 从渲染出的 DOM 读回默认设置', () => {
    const { root } = mount(JX.defaults(), doc6s)
    expect(JX.readSettings(root)).toEqual(JX.defaults())
  })

  it('修改 DOM 控件后 readSettings 正确转型，并驱动 renderSummary 局部更新', () => {
    const { root, dom } = mount(JX.defaults(), doc6s)
    const set = (field: string, value: string): void => {
      const node = root.querySelector('[data-ex-field="' + field + '"]') as HTMLInputElement | HTMLSelectElement
      node.value = value
    }
    const check = (field: string, checked: boolean): void => {
      const node = root.querySelector('[data-ex-field="' + field + '"]') as HTMLInputElement
      node.checked = checked
    }
    set('filename', '成片 01')
    set('format', 'mp4')
    set('resolution', '1080')
    set('shape', '1:1')
    set('codec', 'hevc')
    set('quality', 'web')
    set('loudness', '-14')
    check('includeAudio', false)
    const ranged: ExportDoc = { ...doc6s, inUs: 1_000_000, outUs: 4_000_000 }
    const read = JX.readSettings(root)
    expect(read).toEqual({
      format: 'mp4',
      resolution: '1080',
      shape: '1:1',
      codec: 'hevc',
      quality: 'web',
      includeAudio: false,
      loudness: '-14',
      rangeOnly: false,
      filename: '成片 01',
    })
    expect(typeof read.rangeOnly).toBe('boolean')
    expect(typeof read.includeAudio).toBe('boolean')

    const summary = JX.renderSummary(read, ranged)
    expect(summary).toContain('1080 × 1080')
    expect(summary).toContain('00:06')
    // 1080×1080@30fps hevc web 且不含音频：1080*1080*30*0.085*0.62/8*6 = 1383058.8 字节 → 1.3 MB
    expect(JX.estimateSizeBytes(read, ranged)).toBeCloseTo(1080 * 1080 * 30 * 0.085 * 0.62 / 8 * 6, 6)
    expect(summary).toContain('1.3 MB')

    const summaryNode = dom.window.document.createElement('div')
    summaryNode.innerHTML = summary
    expect(summaryNode.querySelector('[data-ex-summary="size"]')?.textContent).toBe('1080 × 1080')
    expect(summaryNode.querySelector('[data-ex-summary="bytes"]')?.textContent).toBe('1.3 MB')
  })

  it('rangeOnly 勾选后 readSettings 读回 true，并按区间估算大小', () => {
    const ranged: ExportDoc = { ...doc6s, inUs: 1_000_000, outUs: 4_000_000 }
    const { root } = mount(JX.defaults(), ranged)
    const rangeNode = root.querySelector('[data-ex-field="rangeOnly"]') as HTMLInputElement
    expect(rangeNode.disabled).toBe(false)
    rangeNode.checked = true
    const read = JX.readSettings(root)
    expect(read.rangeOnly).toBe(true)
    const summary = JX.renderSummary(read, ranged)
    expect(summary).toContain('00:03')
  })

  it('没有 DOM 或缺少控件时 readSettings 退回默认值', () => {
    expect(JX.readSettings(null as unknown as Element)).toEqual(JX.defaults())
    const dom = new JSDOM('<!doctype html><html><body><div id="empty"></div></body></html>')
    const empty = dom.window.document.getElementById('empty') as Element
    expect(JX.readSettings(empty)).toEqual(JX.defaults())
  })
})

describe('JianyingExport.exportCss', () => {
  const css = JX.exportCss()

  it('包含剪映暗色弹窗的关键选择器与色值', () => {
    expect(css).toContain('.jy-ex-mask')
    expect(css).toContain('rgba(0,0,0,.55)')
    expect(css).toContain('.jy-ex-dialog')
    expect(css).toContain('width: 560px')
    expect(css).toContain('background: #1b1b1c')
    expect(css).toContain('border: 1px solid #2f2f33')
    expect(css).toContain('border-radius: 10px')
    expect(css).toContain('background: #00c0cc')
    expect(css).toContain('color: #fff')
    expect(css).toContain('background: #29292d')
    expect(css).toContain('color: #e8e8e8')
    expect(css).toContain('.jy-ex-error')
    expect(css).toContain('.jy-ex-summary')
  })
})
