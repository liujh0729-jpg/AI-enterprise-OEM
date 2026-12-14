import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ImageEditor } from '../src/client/editor/ImageEditor.tsx'

function render(): string {
  return renderToString(createElement(ImageEditor, { locale: 'zh', onBack: () => undefined }))
}

describe('ImageEditor pro experience shell', () => {
  it('shows document size, zoom, tool, grid and selection affordances in the status bar', () => {
    const html = render()
    expect(html).toContain('未打开图片')
    expect(html).toContain('100%')
    expect(html).toContain('适合窗口')
    expect(html).toContain('像素网格')
    expect(html).toContain('缩放百分比')
    // One-click zoom presets ship with the status bar.
    for (const percent of ['25%', '50%', '100%', '200%']) expect(html).toContain(percent)
  })

  it('exposes accessible labels for icon-only controls', () => {
    const html = render()
    expect(html).toContain('aria-label="关闭 AI 图像创作"')
    expect(html).toContain('aria-label="撤销"')
    expect(html).toContain('aria-label="重做"')
    expect(html).toContain('aria-label="键盘快捷键"')
    expect(html).toContain('aria-label="新建标签"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('id="awbotdsh-editor-sidebar"')
    expect(html).toContain('aria-label="关闭侧栏"')
  })

  it('names the AI model, channel and mask scope before running', () => {
    const html = render()
    expect(html).toContain('模型：')
    expect(html).toContain('渠道：')
    // 默认工具是图生图：没有打开的图片时先提示打开图片。
    expect(html).toContain('先打开一张图片')
    expect(html).toContain('跟随设置默认')
    expect(html).not.toContain('自动选择模型')
  })

  it('offers an original-size export preset selector', () => {
    const html = render()
    expect(html).toContain('原始尺寸')
    expect(html).toContain('打开图片后显示最终尺寸')
    expect(html).toContain('导出尺寸预设')
  })
})
