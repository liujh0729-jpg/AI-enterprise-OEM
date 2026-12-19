import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { NodeIdentity } from '../../src/p2p/identity.ts'
import { MeetingService } from '../../src/meeting/service.ts'
import { meetingTools } from '../../src/meeting/tools.ts'

const exec = { signal: new AbortController().signal } as never

function identity (): NodeIdentity {
  const pair = generateKeyPairSync('ed25519')
  return NodeIdentity.fromPrivateKey(pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString())
}

function service (owner: NodeIdentity): MeetingService {
  return new MeetingService({ identity: () => owner, baseUrl: () => 'http://127.0.0.1:8123' })
}

function toolOf (svc: MeetingService) {
  const tools = meetingTools(svc)
  expect(tools).toHaveLength(1)
  return tools[0]!
}

describe('meeting_admin tool', () => {
  it('declares join-self (same as panel/route action) instead of join_self', () => {
    const tool = toolOf(service(identity()))
    expect(tool.name).toBe('meeting_admin')
    const parameters = tool.parameters as { properties: { action: { enum?: string[] } } }
    expect(parameters.properties.action.enum).toContain('join-self')
    expect(parameters.properties.action.enum).not.toContain('join_self')
    expect(tool.description).toContain('join-self')
    expect(tool.description).not.toContain('join_self')
  })

  it('dispatches join-self to the host meeting service', async () => {
    const owner = identity()
    const svc = service(owner)
    svc.create('video', '周会')
    const raw = await toolOf(svc).execute({ action: 'join-self', name: '主持' }, exec) as string
    const result = JSON.parse(raw) as { self: { peerId: string; name: string }; token: string }
    expect(result.self.peerId).toBe(owner.peerId)
    expect(result.self.name).toBe('主持')
    expect(result.token).toMatch(/^[0-9a-f]{64}$/)
  })

  it('rejects the old join_self spelling', async () => {
    const svc = service(identity())
    svc.create('video', '周会')
    await expect(toolOf(svc).execute({ action: 'join_self', name: '主持' }, exec)).rejects.toThrow()
  })
})
