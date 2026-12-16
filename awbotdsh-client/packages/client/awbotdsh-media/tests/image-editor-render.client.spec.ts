import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { CloudAssetAvailability } from '../src/client/editor/ai-cloud.ts'
import { cloudSaveDecision, ImageEditor } from '../src/client/editor/ImageEditor.tsx'

describe('ImageEditor', () => {
  const html = renderToString(createElement(ImageEditor, { locale: 'zh', onBack: () => undefined }))

  it('renders the full editor shell and empty state under the AI image creation name', () => {
    expect(html).toContain('AI图像创作')
    expect(html).toContain('开始 AI 图像创作')
    expect(html).toContain('图层')
    expect(html).toContain('色相 / 饱和度')
    // 顶栏不再放常驻导出按钮，导出入口保留在「文件」菜单里。
    expect(html).not.toContain('>导出 PNG<')
  
  })

  it('exposes the AI image creation menu and no new-canvas breadcrumb', () => {
    expect(html).toContain('data-editor-menu')
    expect(html).toContain('AI图像创作')
    expect(html).not.toContain('新建画布')
    const order = [...html.matchAll(/data-menu-id="([^"]+)"/g)].map(match => match[1])
    expect(order).toEqual(['file', 'edit', 'image', 'ai', 'layer', 'select', 'filter', 'view'])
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

  it('renders the cloud-asset save control with its probe action', () => {
    // 复选框与「重新探测」在候选区常驻：可用性由打开编辑器时的探测决定。
    expect(html).toContain('data-ai-cloud-save="true"')
    expect(html).toContain('同时保存到资产库')
    expect(html).toContain('重新探测')
    // SSR 没有探测结果，先给出探测中的占位而不是静默隐藏。
    expect(html).toContain('正在探测云端资产通道…')
  })
})

describe('ImageEditor cloud asset save', () => {
  it('publishes when the box is checked and the channel probe is available', () => {
    const probe: CloudAssetAvailability = { available: true, channel: 'aliyun' }
    expect(cloudSaveDecision(true, probe)).toEqual({ publish: true, reason: '' })
  })

  it('does not publish when the channel is unavailable and keeps the probe reason', () => {
    const probe: CloudAssetAvailability = { available: false, detail: 'aliyun 配置不完整' }
    const decision = cloudSaveDecision(true, probe)
    expect(decision.publish).toBe(false)
    expect(decision.reason).toBe('aliyun 配置不完整')
  })

  it('does not publish before the probe answers', () => {
    expect(cloudSaveDecision(true, null)).toEqual({ publish: false, reason: 'unavailable' })
  })

  it('does not publish when the user unchecks the box, even on a bound channel', () => {
    const probe: CloudAssetAvailability = { available: true, channel: 'aliyun' }
    expect(cloudSaveDecision(false, probe)).toEqual({ publish: false, reason: 'unchecked' })
  })
})

describe('ImageEditor locales', () => {
  const render = (locale: string): string => renderToString(createElement(ImageEditor, { locale, onBack: () => undefined }))

  it('translates the editor and the AI panel in Japanese', () => {
    const ja = render('ja')
    expect(ja).toContain('AI画像制作')
    expect(ja).toContain('AI画像ツール')
    expect(ja).toContain('レイヤー')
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
