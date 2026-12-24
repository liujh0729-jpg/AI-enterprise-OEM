// @vitest-environment jsdom
/**
 * 面板主题对比度回归：
 * 画布、节点配置层与资产库弹窗是始终为深色的表面，浅色主题下也必须保持浅色文字，
 * 否则文本框里输入的文字与节点标签会变成深色而不可见。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(import.meta.dirname, '../panel/panel.css'), 'utf8')

function ruleBodyFor(pattern: RegExp): string {
  const match = pattern.exec(css)
  if (match?.[1] === undefined) throw new Error(`panel.css 缺少规则：${pattern}`)
  return match[1]
}

describe('面板主题对比度', () => {
  it('浅色主题把 --drama-text 设为深色，仅用于浅色页面', () => {
    const light = ruleBodyFor(/:root\[data-theme="light"\] \{([^}]*)\}/)
    expect(light).toContain('--drama-text: #0f1115')
  })

  it('画布、配置层与资产库弹窗始终套用深色主题变量', () => {
    const darkSurface = ruleBodyFor(
      /:root, :root\[data-theme="dark"\], \.cv-root, \.dp-config, \.dp-asset-mask \{([^}]*)\}/,
    )
    expect(darkSurface).toContain('color-scheme: dark')
    expect(darkSurface).toContain('--drama-text: #e8eaf0')
  })

  it('画布文本框使用主题文字色且背景为深色，浅色主题下文字仍可见', () => {
    const textarea = ruleBodyFor(/\.cv-node-body textarea \{([^}]*)\}/)
    expect(textarea).toContain('color: var(--drama-text)')
    expect(textarea).toContain('background: rgba(13, 14, 20, .85)')
  })
})
