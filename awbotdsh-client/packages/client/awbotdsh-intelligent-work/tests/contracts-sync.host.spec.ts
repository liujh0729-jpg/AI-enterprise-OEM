import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  LEGACY_STAGE_TO_KEY,
  PLATFORM_LABELS,
  STAGE_KEYS,
  normalizeStage,
  stageLabel,
} from '../src/contracts.generated.ts'

const pluginRoot = join(__dirname, '..')
const script = join(pluginRoot, 'scripts/sync-contracts.mjs')

describe('contracts snapshot', () => {
  it('is in sync with packages/contracts (run sync-contracts.mjs when red)', () => {
    const out = execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' })
    expect(out).toContain('一致')
  })

  it('normalizes legacy Chinese stages to contract keys', () => {
    for (const [label, key] of Object.entries(LEGACY_STAGE_TO_KEY)) {
      expect(normalizeStage(label)).toBe(key)
      expect(stageLabel(label)).toBe(label)
    }
    expect(STAGE_KEYS).toContain('stable')
    expect(normalizeStage('unknown')).toBe('stable')
  })

  it('labels every platform in the union set', () => {
    expect(PLATFORM_LABELS.xiaohongshu).toBe('小红书')
    expect(PLATFORM_LABELS.zhihu).toBe('知乎')
    expect(PLATFORM_LABELS.taobao).toBe('淘宝')
  })
})
