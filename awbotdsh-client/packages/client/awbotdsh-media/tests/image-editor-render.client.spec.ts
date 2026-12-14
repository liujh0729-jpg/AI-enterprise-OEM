import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ImageEditor } from '../src/client/editor/ImageEditor.tsx'

describe('ImageEditor', () => {
  const html = renderToString(createElement(ImageEditor, { locale: 'zh', onBack: () => undefined }))

  it('renders the full editor shell and empty state under the AI image creation name', () => {
    expect(html).toContain('AI图像创作')
    expect(html).toContain('开始 AI 图像创作')
    expect(html).toContain('图层')
    expect(html).toContain('色相 / 饱和度')
    expect(html).toContain('导出 PNG')
  })

  it('renders the AI image tools panel with all five capabilities', () => {
    expect(html).toContain('AI图像工具')
    // 每个能力入口都带 data-ai-tool，面板与工具目录一一对应。
    for (const tool of ['image-generate', 'image-edit', 'image-watermark', 'image-restore', 'image-smart-erase']) {
      expect(html).toContain(`data-ai-tool="${tool}"`)
    }
    expect(html).toContain('文生图')
    expect(html).toContain('图生图')
    expect(html).toContain('去水印')
    expect(html).toContain('修复 / 放大')
    expect(html).toContain('智能消除')
  })

  it('asks for a default image model instead of silently picking one', () => {
    // 服务端渲染没有模型目录，面板必须给出设置入口提示而不是自动匹配。
    expect(html).toContain('未选择图像模型：请前往 设置 → 模型 选择默认图像模型。')
    expect(html).toContain('跟随设置默认')
    expect(html).not.toContain('自动选择模型')
  })
})

describe('ImageEditor locales', () => {
  const render = (locale: string): string => renderToString(createElement(ImageEditor, { locale, onBack: () => undefined }))

  it('translates the editor and the AI panel in Japanese', () => {
    const ja = render('ja')
    expect(ja).toContain('AI画像制作')
    expect(ja).toContain('AI画像ツール')
    expect(ja).toContain('レイヤー')
    expect(ja).toContain('PNG で書き出す')
    // 语言切换后不混入中文原文。
    expect(ja).not.toContain('图层')
    expect(ja).not.toContain('导出 PNG')
  })

  it('translates the editor and the AI panel in French', () => {
    const fr = render('fr')
    expect(fr).toContain('Création d’images IA')
    expect(fr).toContain('Outils d’image IA')
    expect(fr).toContain('Calques')
    expect(fr).not.toContain('AI图像工具')
  })

  it('falls back to English for an unsupported host locale', () => {
    const en = render('en-GB')
    expect(en).toContain('AI image creation')
    expect(en).toContain('AI image tools')
    expect(en).not.toContain('AI图像创作')
  })
})
