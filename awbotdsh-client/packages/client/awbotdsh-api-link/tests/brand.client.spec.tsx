// @vitest-environment jsdom
/**
 * 侧栏品牌名：未识别平台身份时显示「AWBotDSH 本地构建 + 客户端版本」（1.8.x 版式），
 * 已识别时只显示平台用户名，版本徽标不出现。
 */
import { createElement as h } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrandName, type LinkBrandSnapshot } from '../src/client/account/brand.tsx'

type Selector = (value: LinkBrandSnapshot) => unknown

const t = (key: string): string => key === 'brand.localBuild' ? 'AWBotDSH 本地构建' : key

function brandHook(snapshot: LinkBrandSnapshot): (select: Selector) => unknown {
  return select => select(snapshot)
}

function renderName(hook: (select: Selector) => unknown): string {
  const { container } = render(h(BrandName, { useLinkBrand: hook, t } as never))
  return container.textContent ?? ''
}

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

describe('sidebar brand name', () => {
  it('shows the local-build badge and version when the platform identity is unknown', () => {
    vi.stubEnv('DSH_CLIENT_VERSION', '9.9.9-test')
    const text = renderName(brandHook({ identified: false, loggedIn: false, username: '', avatarUrl: '' }))
    expect(text).toContain('AWBotDSH 本地构建')
    expect(text).toContain('9.9.9-test')
  })

  it('shows the username and no build badge once identified', () => {
    vi.stubEnv('DSH_CLIENT_VERSION', '9.9.9-test')
    const text = renderName(brandHook({ identified: true, loggedIn: true, username: '张三', avatarUrl: 'https://x/a.png' }))
    expect(text).toContain('张三')
    expect(text).not.toContain('9.9.9-test')
  })

  it('falls back to the product name when the build carries no version', () => {
    vi.stubEnv('DSH_CLIENT_VERSION', '')
    const text = renderName(brandHook({ identified: false, loggedIn: false, username: '', avatarUrl: '' }))
    expect(text).toBe('brand.name')
  })
})
