import { describe, expect, it } from 'vitest'
import {
  ECOSYSTEM_API_VERSION,
  ECOSYSTEM_CAPABILITIES,
  ECOSYSTEM_SERVICE_NAMES,
} from '@aipdd/dsh-awbotdsh-intelligent-ecosystem/api'
import {
  ECOSYSTEM_SERVICE_NAMES as LOCAL_SERVICE_NAMES,
  MIN_ECOSYSTEM_API_VERSION,
} from '../src/contract.ts'

describe('生态契约防漂移', () => {
  it('版本号与生态一致', () => {
    expect(MIN_ECOSYSTEM_API_VERSION).toBe(ECOSYSTEM_API_VERSION)
  })

  it('服务名与生态一致', () => {
    expect(LOCAL_SERVICE_NAMES).toEqual(ECOSYSTEM_SERVICE_NAMES)
  })

  it('依赖的能力都在生态能力清单里', () => {
    for (const capability of ['p2p.records', 'tickets', 'reciprocity', 'ledger', 'world.social']) {
      expect(ECOSYSTEM_CAPABILITIES).toContain(capability)
    }
  })
})
