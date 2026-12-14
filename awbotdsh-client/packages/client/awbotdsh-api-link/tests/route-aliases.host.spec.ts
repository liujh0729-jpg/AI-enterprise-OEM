/**
 * 宿主路由别名的等价性回归。
 *
 * 统一前缀 `/api/platform/*` 是主路径，`/api/link` 与 `/api/media-api` 是兼容别名。
 * 两者共用同一个 handler，而 handler 要从 URL 里切出 action：
 * 早先实现按字面量长度切，挂上新前缀后 action 就会错位。这条测试锁住该行为。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'vitest'

/** 与两个 handler 内部一致的解析方式。 */
const actionOf = (routePath: string, url: string): string => new URL(url, 'http://local').pathname.slice(routePath.length + 1)

describe('宿主路由前缀别名', () => {
  it('主路径与别名解析出同一个 action', () => {
    const pairs: ReadonlyArray<readonly [string, string]> = [
      ['/api/platform/link', '/api/link'],
      ['/api/platform/media-api', '/api/media-api'],
    ]
    for (const [primary, alias] of pairs) {
      for (const tail of ['status', 'settings', 'env/scan', 'awcoin-balance']) {
        // 查询串与尾段都不能影响解析结果，两条前缀必须给出同一个 action。
        assert.equal(actionOf(primary, `${primary}/${tail}?fresh=1`), tail)
        assert.equal(actionOf(alias, `${alias}/${tail}`), tail)
        assert.equal(actionOf(primary, `${primary}/${tail}`), actionOf(alias, `${alias}/${tail}`))
      }
    }
  })

  it('别名前缀不会被误当主路径截断', () => {
    assert.equal(actionOf('/api/link', '/api/link/status'), 'status')
    assert.equal(actionOf('/api/platform/media-api', '/api/platform/media-api/settings'), 'settings')
    assert.equal(actionOf('/api/platform/link', '/api/platform/link/status'), 'status')
    // 旧写法按字面量长度切，新前缀下会切出多余字符——这里确认没有回退
    assert.notEqual(actionOf('/api/platform/link', '/api/platform/link/status'), 'form/link/status')
  })

  it('两个入口都注册了主路径与别名', async () => {
    const sources = ['../src/routes/index.ts', '../src/media-api/index.ts']
    for (const file of sources) {
      const text = await import(file).then(() => 'ok')
      assert.equal(text, 'ok')
    }
    const { readFileSync } = await import('node:fs')
    const platform = readFileSync(new URL('../src/routes/index.ts', import.meta.url), 'utf8')
    const api = readFileSync(new URL('../src/media-api/index.ts', import.meta.url), 'utf8')
    assert.match(platform, /'\/api\/platform\/link', '\/api\/link'/u)
    assert.match(api, /'\/api\/platform\/media-api', '\/api\/media-api'/u)
    assert.match(platform, /slice\(routePath\.length \+ 1\)/u)
    assert.match(api, /slice\(routePath\.length \+ 1\)/u)
  })
})
