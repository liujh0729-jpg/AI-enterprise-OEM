import { describe, expect, it } from 'vitest'
import { normalizeHome } from '../src/client/home.ts'

describe('small-world home payload normalization', () => {
  it('fills missing fields from an older host instead of leaving them undefined', () => {
    const home = normalizeHome({ name: '旧世界', contents: [], gallery: [] })
    expect(home.name).toBe('旧世界')
    expect(home.files).toEqual([])
    expect(home.visibility).toBe('PUBLIC')
    expect(home.channels).toEqual([])
    expect(home.chats).toEqual([])
    expect(home.live.active).toBeFalsy()
  })

  it('falls back to an empty world when the host returns no payload', () => {
    for (const value of [undefined, null, 'error', 42]) {
      const home = normalizeHome(value)
      expect(home.name).toBe('小世界')
      expect(home.contents).toEqual([])
      expect(home.gallery).toEqual([])
      expect(home.files).toEqual([])
      expect(home.live).toEqual({ active: false, supported: false })
    }
  })

  it('keeps a complete payload intact', () => {
    const live = { active: true, supported: true, message: 'on air' }
    const home = normalizeHome({
      name: '完整世界',
      visibility: 'FRIENDS',
      contents: [{ id: 'c1', kind: 'article', title: '标题', body: '', visibility: 'PUBLIC', updated_at: 1 }],
      gallery: [],
      files: [{ id: 'f1', size: 1, mime: 'text/plain', created_at: 1 }],
      channels: [{ id: 'ch1', name: '频道', icon: null, custom: 0 }],
      chats: [{ id: 't1', kind: 'PRIVATE', message_count: 2, last_message_at: 3 }],
      live,
    })
    expect(home.name).toBe('完整世界')
    expect(home.visibility).toBe('FRIENDS')
    expect(home.files).toHaveLength(1)
    expect(home.contents[0]?.title).toBe('标题')
    expect(home.live).toEqual(live)
  })
})
