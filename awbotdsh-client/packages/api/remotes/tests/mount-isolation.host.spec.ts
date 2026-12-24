/** A namespace that fails to mount is reported by package and does not withhold the others. */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { apply } from '../src/client/index.ts'

describe('Remote contribution mounting', () => {
  it('logs the failing package and keeps mounting the rest', async () => {
    const ctx = new Context()
    const mounted: string[] = []
    const logged: string[] = []
    let calls = 0
    const remote = {
      $mount: async (contribution: { package?: string }) => {
        calls += 1
        // Fail one contribution, then keep going: the next ones must still mount.
        if (calls === 3) throw new Error('Host namespace missing')
        mounted.push(contribution.package ?? 'anonymous')
        return async () => { mounted.splice(mounted.indexOf(contribution.package ?? 'anonymous'), 1) }
      },
    }
    Object.assign(ctx, { remote })
    Object.assign(ctx, {
      logger: {
        error: (message: string) => { logged.push(message) },
        warn: () => {}, info: () => {}, debug: () => {},
      },
    })

    const dispose = await apply(ctx as never)

    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain('remote mount:')
    expect(logged[0]).toContain('Host namespace missing')
    // Every contribution after the failure still mounted: all but the failed one.
    expect(calls).toBe(35)
    expect(mounted.length).toBe(calls - 1)
    await dispose()
    expect(mounted).toEqual([])
  })
})
