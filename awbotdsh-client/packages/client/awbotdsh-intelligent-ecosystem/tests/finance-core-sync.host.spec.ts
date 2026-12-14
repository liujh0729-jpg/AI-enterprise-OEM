import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { absWaterfall, runAbsWaterfall } from '../src/scorecard/abs.ts'

const pluginRoot = join(__dirname, '..')
const script = join(pluginRoot, 'scripts/sync-finance-core.mjs')
const mirror = join(pluginRoot, 'src/shared/finance-core.ts')

/** 与 backend/src/insight/abs-waterfall.spec.ts 同一套固定口径用例，两端断言必须一致。 */
const bulletPool = {
  poolBalance: 1000,
  poolRate: 0,
  periods: 3,
  amortization: 'bullet' as const,
  defaultRate: 0,
  prepaymentRate: 0,
  recoveryRate: 0,
  tranches: [
    { name: 'Senior', balance: 800, rate: 0, seniority: 1 },
    { name: 'Equity', balance: 200, rate: 0, seniority: 2 },
  ],
}

describe('finance-core mirror', () => {
  it('is generated from the root finance-core package (run finance:sync when red)', () => {
    const out = execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' })
    expect(out).toContain('一致')
  })

  it('stays stable across repeated checks', () => {
    const first = execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' })
    const second = execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' })
    expect(second).toBe(first)
  })

  it('records the mirrored sources and their hash in the header', () => {
    const text = readFileSync(mirror, 'utf8')
    expect(text).toContain('GENERATED FILE')
    expect(text).toContain('packages/finance-core/src/abs-waterfall.ts')
    expect(text).toMatch(/source-sha256: [0-9a-f]{64}/)
  })
})

describe('ABS waterfall', () => {
  it('books bullet principal in the period that actually pays it', () => {
    const result = absWaterfall(bulletPool)
    const senior = result.tranches.find((tranche) => tranche.name === 'Senior')
    const equity = result.tranches.find((tranche) => tranche.name === 'Equity')
    // cashFlows[0] 是投资流出；本金只落在最后一期，前两期不出现本金。
    expect(senior?.cashFlows).toEqual([-800, 0, 0, 800])
    expect(equity?.cashFlows).toEqual([-200, 0, 0, 200])
    expect(result.periods.map((period) => period.tranchePrincipal)).toEqual([0, 0, 1000])
    expect(result.periods[0]?.tranches[0]?.principal).toBe(0)
    expect(result.periods[2]?.tranches[0]?.principal).toBe(800)
  })

  it('books level principal in every amortizing period', () => {
    const result = absWaterfall({
      poolBalance: 1200,
      poolRate: 0,
      periods: 12,
      amortization: 'amortizing',
      defaultRate: 0,
      prepaymentRate: 0,
      recoveryRate: 0,
      tranches: [{ name: 'Senior', balance: 1200, rate: 0, seniority: 1 }],
    })
    expect(result.tranches[0]?.cashFlows[0]).toBe(-1200)
    expect(result.tranches[0]?.cashFlows.slice(1)).toEqual(Array<number>(12).fill(100))
  })

  it('is deterministic and keeps the runAbsWaterfall alias', () => {
    const input = {
      poolBalance: 1000,
      poolRate: 0.06,
      periods: 12,
      amortization: 'amortizing' as const,
      defaultRate: 0.02,
      prepaymentRate: 0.05,
      recoveryRate: 0.4,
      tranches: [
        { name: 'Senior', balance: 700, rate: 0.04, seniority: 1 },
        { name: 'Equity', balance: 300, rate: 0, seniority: 2 },
      ],
      ocTrigger: 1.2,
    }
    expect(absWaterfall(input)).toEqual(absWaterfall(input))
    expect(runAbsWaterfall).toBe(absWaterfall)
  })
})
