import type { OfficeCheckIssue } from './office/types.ts'
import type { PptDeck, PptSlide, TextElement } from './ppt-service.ts'
import type { PptSlideElement } from './pptx.ts'
import { pptStyleOf } from './ppt-styles.ts'
import { buildCheckResult, type IssueDraft } from './office/checks.ts'

interface Rect { x: number; y: number; w: number; h: number }

function intersectionArea(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

function parseHex(color: string): [number, number, number] | null {
  const clean = color.replace('#', '').trim()
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null
  return [Number.parseInt(clean.slice(0, 2), 16), Number.parseInt(clean.slice(2, 4), 16), Number.parseInt(clean.slice(4, 6), 16)]
}

function luminance(color: string): number | null {
  const rgb = parseHex(color)
  if (!rgb) return null
  const channels = rgb.map((value) => {
    const normalized = value / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (channels[0] ?? 0) + 0.7152 * (channels[1] ?? 0) + 0.0722 * (channels[2] ?? 0)
}

/** WCAG 对比度；无法解析颜色时返回 null。 */
export function contrastRatio(foreground: string, background: string): number | null {
  const a = luminance(foreground)
  const b = luminance(background)
  if (a === null || b === null) return null
  const light = Math.max(a, b)
  const dark = Math.min(a, b)
  return (light + 0.05) / (dark + 0.05)
}

function estimatedLines(element: TextElement): { lines: number; overflow: boolean } {
  const fontSizePx = Math.max(6, element.style.fontSize) * 1.333
  const lineHeight = fontSizePx * 1.35
  const usableWidth = Math.max(8, element.w - 8)
  let lines = 0
  for (const paragraph of element.text.split('\n')) {
    let width = 0
    for (const char of paragraph) {
      const charWidth = /[\u2e80-\uffff]/.test(char) ? fontSizePx : fontSizePx * 0.56
      width += charWidth
      if (width > usableWidth) {
        lines += 1
        width = charWidth
      }
    }
    lines += 1
  }
  return { lines, overflow: lines * lineHeight > (element.h + 4) * 1.15 }
}

function clampElement(element: PptSlideElement, width: number, height: number): { x: number; y: number; w: number; h: number } {
  const w = Math.max(1, Math.min(width, element.w))
  const h = Math.max(1, Math.min(height, element.h))
  return {
    w, h,
    x: Math.max(0, Math.min(width - w, element.x)),
    y: Math.max(0, Math.min(height - h, element.y)),
  }
}

/**
 * PPT 布局检查：越界、元素重叠、字号过小、低对比度、文本溢出、空页与信息过密。
 * 每项问题带可执行的修复操作（suggest），界面和 Agent 可一键修复。
 */
export function auditPptDeck(deck: PptDeck): { issues: OfficeCheckIssue[]; counts: Record<'error' | 'warning' | 'info', number>; truncated?: string } {
  const drafts: IssueDraft[] = []
  const style = pptStyleOf(deck.styleId)
  const width = deck.width || 960
  const height = deck.height || 540
  deck.slides.forEach((slide, slideIndex) => {
    const slideLabel = `第 ${slideIndex + 1} 页`
    const background = slide.background || style.colors.background || '#FFFFFF'
    if (!slide.elements.length) {
      drafts.push({
        level: 'warning', code: 'PPT_EMPTY_SLIDE', path: slideLabel, slideId: slide.id,
        message: '页面没有任何元素，建议添加标题、正文或删除该页。',
      })
      return
    }
    const texts = slide.elements.filter((element): element is TextElement => element.type === 'text')
    const textChars = texts.reduce((sum, element) => sum + element.text.replace(/\s/g, '').length, 0)
    if (!texts.some(element => element.text.trim())) {
      drafts.push({
        level: 'warning', code: 'PPT_NO_TEXT', path: slideLabel, slideId: slide.id,
        message: '页面没有可读文字内容。',
      })
    }
    if (slide.kind !== 'blank' && texts.length > 12) {
      drafts.push({
        level: 'info', code: 'PPT_TOO_MANY_TEXT', path: slideLabel, slideId: slide.id,
        message: `页面有 ${texts.length} 个文本元素，建议合并以减少碎片化。`,
      })
    }
    if (textChars > 800) {
      drafts.push({
        level: 'info', code: 'PPT_DENSE_SLIDE', path: slideLabel, slideId: slide.id,
        message: `页面文字约 ${textChars} 字，信息偏密，建议精炼为要点。`,
      })
    }
    slide.elements.forEach((element) => {
      const elementLabel = `${slideLabel} · ${element.type === 'text' ? element.text.replace(/\s+/g, ' ').slice(0, 16) || '文本' : element.type}`
      const out = element.x < -1 || element.y < -1 || element.x + element.w > width + 1 || element.y + element.h > height + 1
      if (out) {
        const fixed = clampElement(element, width, height)
        drafts.push({
          level: 'warning', code: 'PPT_OUT_OF_BOUNDS', path: elementLabel, slideId: slide.id, elementId: element.id,
          message: '元素超出画布边界。',
          suggest: { op: 'setTransform', slideId: slide.id, elementId: element.id, x: fixed.x, y: fixed.y, w: fixed.w, h: fixed.h },
        })
      }
      if (element.type === 'text') {
        if (element.style.fontSize < 12 && element.text.trim()) {
          drafts.push({
            level: 'warning', code: 'PPT_FONT_TOO_SMALL', path: elementLabel, slideId: slide.id, elementId: element.id,
            message: `字号 ${element.style.fontSize}px 偏小，建议不小于 12px。`,
            suggest: { op: 'setStyle', slideId: slide.id, elementId: element.id, fontSize: 12 },
          })
        }
        const ownBackground = element.style.fill || background
        const ratio = contrastRatio(element.style.color, ownBackground)
        if (ratio !== null && ratio < 3 && element.text.trim()) {
          const suggestedColor = (luminance(ownBackground) ?? 1) > 0.5 ? '#1A1A1A' : '#FFFFFF'
          drafts.push({
            level: 'warning', code: 'PPT_LOW_CONTRAST', path: elementLabel, slideId: slide.id, elementId: element.id,
            message: `文字与背景对比度约 ${ratio.toFixed(2)}，低于 3:1。`,
            suggest: { op: 'setStyle', slideId: slide.id, elementId: element.id, color: suggestedColor },
          })
        }
        const estimate = estimatedLines(element)
        if (estimate.overflow) {
          const fixed = clampElement({
            ...element,
            w: Math.min(width - element.x, Math.max(element.w, width - 96)),
            h: Math.min(height - element.y, element.h * 1.35),
          }, width, height)
          drafts.push({
            level: 'warning', code: 'PPT_TEXT_OVERFLOW', path: elementLabel, slideId: slide.id, elementId: element.id,
            message: `文本估计需要 ${estimate.lines} 行，可能超出文本框高度。`,
            suggest: { op: 'setTransform', slideId: slide.id, elementId: element.id, x: element.x, y: element.y, w: fixed.w, h: fixed.h },
          })
        }
      }
    })
    const textPairs = texts.filter(element => element.text.trim())
    for (let i = 0; i < textPairs.length; i += 1) {
      for (let j = i + 1; j < textPairs.length; j += 1) {
        const a = textPairs[i]
        const b = textPairs[j]
        if (!a || !b) continue
        const area = intersectionArea(a, b)
        const minArea = Math.max(1, Math.min(a.w * a.h, b.w * b.h))
        if (area / minArea > 0.25) {
          drafts.push({
            level: 'warning', code: 'PPT_OVERLAP', path: `${slideLabel} · 元素重叠`, slideId: slide.id, elementId: b.id,
            message: `文本框「${a.text.replace(/\s+/g, ' ').slice(0, 12)}」与「${b.text.replace(/\s+/g, ' ').slice(0, 12)}」明显重叠。`,
          })
        }
      }
    }
    // 文本与图片明显互相遮挡时提示（装饰形状不参与，避免误报）。
    for (const text of textPairs) {
      for (const other of slide.elements) {
        if (other.type !== 'image') continue
        const area = intersectionArea(text, other)
        const minArea = Math.max(1, Math.min(text.w * text.h, other.w * other.h))
        if (area / minArea > 0.6 && text.z < other.z) {
          drafts.push({
            level: 'warning', code: 'PPT_TEXT_BEHIND_IMAGE', path: `${slideLabel} · 文本被图片遮挡`, slideId: slide.id, elementId: text.id,
            message: '文本框被图片覆盖，内容可能不可见。',
            suggest: { op: 'reorderElement', slideId: slide.id, elementId: text.id, z: other.z + 1 },
          })
        }
      }
    }
  })
  return buildCheckResult(drafts)
}

export function slideOfDeck(deck: PptDeck, slideId: string): PptSlide | undefined {
  return deck.slides.find(slide => slide.id === slideId)
}
