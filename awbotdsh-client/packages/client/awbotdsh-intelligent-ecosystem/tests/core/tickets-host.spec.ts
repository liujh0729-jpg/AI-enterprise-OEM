import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHostTicketService } from '../../src/core/tickets-host.ts'

let root = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ec-tickets-'))
  process.env.DSH_HOME = root
})
afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(root, { recursive: true, force: true })
})

describe('宿主票据密钥', () => {
  it('生成 64 位十六进制密钥并复用', async () => {
    const first = await createHostTicketService()
    const keyFile = join(root, 'awbotdsh-ecosystem', 'tickets', 'key')
    const key = (await readFile(keyFile, 'utf8')).trim()
    expect(key).toMatch(/^[0-9a-f]{64}$/)

    const token = first.issue('room', 'room-1', 60)
    const second = await createHostTicketService()
    expect(await second.verify(token, 'room', 'room-1')).toMatchObject({ ok: true })
  })

  it('作用域与目标不匹配时拒绝', async () => {
    const tickets = await createHostTicketService()
    const token = tickets.issue('download', 'asset-1', 60)
    expect((await tickets.verify(token, 'room', 'asset-1')).ok).toBe(false)
    expect((await tickets.verify(token, 'download', 'asset-2')).ok).toBe(false)
  })

  it('持久化 epoch 与已消费 nonce，重启后不能重放', async () => {
    const first = await createHostTicketService()
    const token = first.issue('download', 'asset-1', 60)
    expect((await first.verify(token, 'download', 'asset-1')).ok).toBe(true)

    const second = await createHostTicketService()
    expect(await second.verify(token, 'download', 'asset-1')).toMatchObject({ ok: false, code: 'REPLAY' })
    const roomToken = second.issue('room', 'room-1', 60)
    expect(second.revokeEpoch()).toBe(1)

    const third = await createHostTicketService()
    expect(third.epoch).toBe(1)
    expect(await third.verify(roomToken, 'room', 'room-1')).toMatchObject({ ok: false, code: 'EPOCH' })
  })
})
