/**
 * 渲染/导出工作区：export-presets 纯函数全覆盖 + ExportDialog / RenderWorkspace 静态渲染冒烟。
 *
 * 组件冒烟只走 renderToStaticMarkup：props 进、标记出，不挂渲染器、不碰会话。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { StageExportSettings, StageRenderSettings } from '../src/contract/stage.ts'
import { ExportDialog } from '../src/client/director/render/ExportDialog.tsx'
import { RenderWorkspace } from '../src/client/director/render/RenderWorkspace.tsx'
import {
  BITRATE_RANGE,
  CODECS,
  CONTAINERS,
  EXPORT_FORMATS,
  FILE_NAME_TOKENS,
  FPS_RANGE,
  RESOLUTION_PRESETS,
  RESOLUTION_RANGE,
  WHITE_MODEL_LEVELS,
  containerOptionsFor,
  draftFromSettings,
  draftToSettings,
  expandFileNamePattern,
  fileExtension,
  formatBitrate,
  framesToSeconds,
  isCodecContainerValid,
  recommendedBitrateKbps,
  resolutionPreset,
  resolveResolution,
  sanitizeFileSegment,
  suggestContainer,
  validateFrameRange,
} from '../src/client/director/render/export-presets.ts'
import { DEFAULT_EXPORT_SETTINGS, DEFAULT_RENDER_SETTINGS } from '../src/client/stage/domain/normalize.ts'

const render = (element: Parameters<typeof renderToStaticMarkup>[0]): string => renderToStaticMarkup(element)

describe('分辨率预设', () => {
  it('列出 720p/1080p/1440p/4K/竖屏/自定义', () => {
    expect(RESOLUTION_PRESETS.map(item => item.preset))
      .toEqual(['1280x720', '1920x1080', '2560x1440', '3840x2160', '1080x1920', 'custom'])
  })

  it('按 id 取预设，未知 id 回退 1080p', () => {
    expect(resolutionPreset('3840x2160')).toMatchObject({ width: 3840, height: 2160 })
    expect(resolutionPreset('1080x1920')).toMatchObject({ width: 1080, height: 1920 })
    expect(resolutionPreset('bogus' as never).preset).toBe('1920x1080')
  })

  it('非自定义预设忽略传入宽高', () => {
    expect(resolveResolution('1280x720', 999, 999)).toEqual({ preset: '1280x720', width: 1280, height: 720 })
  })

  it('自定义宽高取整并钳制到合法区间', () => {
    expect(resolveResolution('custom', 1000.4, 700.6)).toEqual({ preset: 'custom', width: 1000, height: 701 })
    expect(resolveResolution('custom', 1, 99999)).toEqual({ preset: 'custom', width: RESOLUTION_RANGE.min, height: RESOLUTION_RANGE.max })
    expect(resolveResolution('custom', Number.NaN, undefined)).toEqual({ preset: 'custom', width: 1920, height: 1080 })
  })
})

describe('编码与封装', () => {
  it('每个编码都有至少一个合法封装，推荐值取第一个', () => {
    for (const codec of CODECS) {
      expect(containerOptionsFor(codec).length).toBeGreaterThan(0)
      expect(suggestContainer(codec)).toBe(containerOptionsFor(codec)[0])
    }
  })

  it('vp9 建议 webm、h265 只进 mp4/mov、prores 只进 mov', () => {
    expect(suggestContainer('vp9')).toBe('webm')
    expect(containerOptionsFor('vp9')).toEqual(['webm'])
    expect(isCodecContainerValid('vp9', 'mp4')).toBe(false)
    expect(containerOptionsFor('h265')).toEqual(['mp4', 'mov'])
    expect(suggestContainer('h265')).toBe('mp4')
    expect(isCodecContainerValid('h265', 'webm')).toBe(false)
    expect(isCodecContainerValid('h265', 'mov')).toBe(true)
    expect(containerOptionsFor('prores')).toEqual(['mov'])
    expect(isCodecContainerValid('prores', 'mp4')).toBe(false)
    expect(containerOptionsFor('av1')).toEqual(['mp4', 'webm'])
    expect(containerOptionsFor('h264')).toEqual(['mp4', 'mov'])
  })

  it('封装名即扩展名', () => {
    for (const container of CONTAINERS) expect(fileExtension(container)).toBe(container)
  })

  it('选项表覆盖契约全部取值', () => {
    expect(EXPORT_FORMATS.map(item => item.value)).toEqual(['video', 'png-sequence', 'glb', 'blend', 'json'])
    expect(WHITE_MODEL_LEVELS.map(item => item.value)).toEqual(['basic', 'detail', 'texture', 'rig'])
  })
})

describe('码率推荐', () => {
  it('随分辨率与帧率单调上升', () => {
    const hd = recommendedBitrateKbps({ width: 1920, height: 1080 }, 30)
    const uhd = recommendedBitrateKbps({ width: 3840, height: 2160 }, 30)
    const hd60 = recommendedBitrateKbps({ width: 1920, height: 1080 }, 60)
    expect(hd).toBeGreaterThan(0)
    expect(uhd).toBeGreaterThan(hd)
    expect(hd60).toBeGreaterThan(hd)
    expect(hd % 500).toBe(0)
  })

  it('钳制到契约区间，非法输入按 30fps 与最小尺寸', () => {
    expect(recommendedBitrateKbps({ width: 1, height: 1 }, Number.NaN)).toBe(BITRATE_RANGE.min)
    expect(recommendedBitrateKbps({ width: 7680, height: 4320 }, 240)).toBe(BITRATE_RANGE.max)
  })

  it('格式化与时长换算', () => {
    expect(formatBitrate(800)).toBe('800 kbps')
    expect(formatBitrate(8000)).toBe('8.0 Mbps')
    expect(formatBitrate(-1)).toBe('0 kbps')
    expect(framesToSeconds(90, 30)).toBe(3)
    expect(framesToSeconds(45, 30)).toBe(1.5)
    expect(framesToSeconds(30, 0)).toBe(1)
    expect(framesToSeconds(-5, 30)).toBe(0)
  })
})

describe('文件名模板', () => {
  it('展开 {title}-{shot}-{date}', () => {
    expect(expandFileNamePattern('{title}-{shot}-{date}', { title: '片名', shot: '001', date: '20260101' }))
      .toBe('片名-001-20260101')
  })

  it('未知占位符与缺值占位符原样保留', () => {
    expect(expandFileNamePattern('{title}-{unknown}-{date}', { title: 'a' })).toBe('a-{unknown}-{date}')
  })

  it('清洗文件名非法字符，空值回退占位符', () => {
    expect(sanitizeFileSegment(' a/b:c*d?e"f<g>h|i\\j ')).toBe('a_b_c_d_e_f_g_h_i_j')
    expect(expandFileNamePattern('{title}', { title: 'a/b' })).toBe('a_b')
    expect(expandFileNamePattern('{title}', { title: '  ' })).toBe('{title}')
  })

  it('数字占位符直接转文本，全部占位符都可识别', () => {
    const values = Object.fromEntries(FILE_NAME_TOKENS.map(token => [token, token === 'width' ? 1920 : token]))
    expect(expandFileNamePattern('{width}', values)).toBe('1920')
    expect(expandFileNamePattern(FILE_NAME_TOKENS.map(token => `{${token}}`).join('_'), values))
      .toBe(FILE_NAME_TOKENS.map(token => (token === 'width' ? '1920' : token)).join('_'))
  })
})

describe('帧范围校验', () => {
  it('合法范围原样返回', () => {
    expect(validateFrameRange(10, 100, 300)).toEqual({ start: 10, end: 100, valid: true, clamped: false })
  })

  it('start >= end 判为无效', () => {
    expect(validateFrameRange(50, 50, 300).valid).toBe(false)
    expect(validateFrameRange(80, 20, 300).valid).toBe(false)
  })

  it('钳制到时间轴长度并标记 clamped', () => {
    expect(validateFrameRange(-20, 999, 240)).toEqual({ start: 0, end: 240, valid: true, clamped: true })
  })

  it('时间轴长度非法时至少一帧', () => {
    expect(validateFrameRange(0, 10, Number.NaN)).toEqual({ start: 0, end: 1, valid: true, clamped: true })
    expect(validateFrameRange(Number.NaN, Number.NaN, 100)).toEqual({ start: 0, end: 100, valid: true, clamped: false })
  })

  it('小数帧取整', () => {
    expect(validateFrameRange(1.4, 9.6, 100)).toEqual({ start: 1, end: 10, valid: true, clamped: false })
  })
})

describe('草稿与设置转换', () => {
  it('从设置生成草稿，重名字段取渲染设置', () => {
    const draft = draftFromSettings(DEFAULT_RENDER_SETTINGS, DEFAULT_EXPORT_SETTINGS)
    expect(draft).toMatchObject({
      preset: '1920x1080',
      width: 1920,
      height: 1080,
      fps: DEFAULT_RENDER_SETTINGS.fps,
      codec: 'h264',
      container: 'mp4',
      formats: ['video'],
    })
  })

  it('草稿收成合法设置：纠偏编码封装、钳制帧范围与数值', () => {
    const draft = {
      ...draftFromSettings(DEFAULT_RENDER_SETTINGS, DEFAULT_EXPORT_SETTINGS),
      preset: 'custom' as const,
      width: 1000,
      height: 600,
      fps: 999,
      codec: 'vp9' as const,
      container: 'mp4' as const,
      bitrateKbps: 1,
      frameStart: 50,
      frameEnd: 10,
      whiteModelLevels: ['basic', 'basic', 'rig'] as const,
      formats: ['video', 'video', 'glb'] as const,
    }
    const { render: renderSettings, exportSettings } = draftToSettings(draft, 200)
    expect(renderSettings.resolution).toEqual({ preset: 'custom', width: 1000, height: 600 })
    expect(renderSettings.fps).toBe(FPS_RANGE.max)
    expect(renderSettings.container).toBe('webm')
    expect(renderSettings.bitrateKbps).toBe(BITRATE_RANGE.min)
    expect(renderSettings.frameStart).toBe(50)
    expect(renderSettings.frameEnd).toBe(10)
    expect(renderSettings.whiteModelLevels).toEqual(['basic', 'rig'])
    expect(exportSettings.formats).toEqual(['video', 'glb'])
    // 重名字段两份设置一致。
    expect(exportSettings).toMatchObject({
      resolution: renderSettings.resolution,
      fps: renderSettings.fps,
      codec: renderSettings.codec,
      container: renderSettings.container,
      frameStart: renderSettings.frameStart,
      frameEnd: renderSettings.frameEnd,
    })
  })
})

const RENDER: StageRenderSettings = {
  ...DEFAULT_RENDER_SETTINGS,
  whiteModelLevels: ['basic', 'detail'],
  fileNamePattern: '{title}-{shot}-{date}',
}
const EXPORT: StageExportSettings = { ...DEFAULT_EXPORT_SETTINGS, formats: ['video', 'glb'] }

describe('ExportDialog 冒烟', () => {
  it('渲染全部字段分组与预览', () => {
    const html = render(createElement(ExportDialog, {
      render: RENDER,
      exportSettings: EXPORT,
      timelineFrames: 240,
      title: '片名',
      shotName: '001',
      date: '20260101',
      onConfirm: () => undefined,
      onCancel: () => undefined,
    }))
    expect(html).toContain('role="dialog"')
    expect(html).toContain('导出设置')
    expect(html).toContain('片名-001-20260101')
    expect(html).toContain('1920 × 1080')
    expect(html).toContain('确定')
    expect(html).toContain('取消')
    // 默认展开：输出与帧范围两节。
    expect(html).toContain('240 帧时间轴')
  })

  it('自定义分辨率时显示宽高输入', () => {
    const html = render(createElement(ExportDialog, {
      render: { ...RENDER, resolution: { preset: 'custom', width: 1000, height: 600 } },
      exportSettings: EXPORT,
      timelineFrames: 240,
      onConfirm: () => undefined,
      onCancel: () => undefined,
    }))
    expect(html).toContain('自定义宽高')
  })
})

describe('RenderWorkspace 冒烟', () => {
  it('显示设置摘要、进度与导出历史', () => {
    const html = render(createElement(RenderWorkspace, {
      render: RENDER,
      exportSettings: EXPORT,
      timelineFrames: 240,
      progress: { done: 60, total: 120 },
      busy: true,
      history: [
        { id: 'a', fileName: '片名-001.mp4', createdAt: '2026-01-01 10:00', status: 'done', frames: 120, sizeLabel: '12.3 MB' },
        { id: 'b', fileName: '片名-002.webm', createdAt: '2026-01-01 11:00', status: 'failed' },
        { id: 'c', fileName: '片名-003.mp4', createdAt: '2026-01-01 12:00', status: 'running' },
      ],
      title: '片名',
      shotName: '001',
      date: '20260101',
      onExport: vi.fn(),
      onOpenSettings: vi.fn(),
      onCancel: vi.fn(),
    }))
    expect(html).toContain('60/120')
    expect(html).toContain('role="progressbar"')
    expect(html).toContain('导出历史（3）')
    expect(html).toContain('片名-001.mp4')
    expect(html).toContain('完成')
    expect(html).toContain('失败')
    expect(html).toContain('进行中')
    expect(html).toContain('打开导出设置')
    expect(html).toContain('1920 × 1080')
    expect(html).toContain('H.264 / MP4')
  })

  it('空闲且无历史时显示空态', () => {
    const html = render(createElement(RenderWorkspace, {
      render: RENDER,
      exportSettings: EXPORT,
      timelineFrames: 240,
      onExport: vi.fn(),
      onOpenSettings: vi.fn(),
    }))
    expect(html).not.toContain('role="progressbar"')
    expect(html).toContain('还没有导出记录。')
    expect(html).toContain('就绪')
  })
})
