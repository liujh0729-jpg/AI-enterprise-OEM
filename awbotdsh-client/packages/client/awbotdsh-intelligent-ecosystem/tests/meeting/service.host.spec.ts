import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { NodeIdentity } from '../../src/p2p/identity.ts'
import { joinSignMessage, MeetingError, MeetingService, type MeetingP2P, type MeetingType } from '../../src/meeting/service.ts'
import type { SignedRecord } from '../../src/p2p/record-store.ts'

function identity (): NodeIdentity {
  const pair = generateKeyPairSync('ed25519')
  return NodeIdentity.fromPrivateKey(pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString())
}

/** 内存版 DHT：按 recordKey 保存每个发布者的最高版本，够验证发布/解析/墓碑。 */
function memoryDht (): MeetingP2P & { records: Map<string, SignedRecord[]> } {
  const records = new Map<string, SignedRecord[]>()
  return {
    records,
    publish: async (record) => {
      const list = records.get(record.recordKey) ?? []
      const index = list.findIndex(item => item.publisher === record.publisher)
      if (index >= 0) {
        if (list[index]!.version >= record.version) return 0
        list[index] = record
      } else {
        list.push(record)
      }
      records.set(record.recordKey, list)
      return 1
    },
    find: async (recordKey) => records.get(recordKey) ?? [],
  }
}

function serviceWith (owner: NodeIdentity | null, now: () => number = Date.now, p2p?: MeetingP2P): MeetingService {
  return new MeetingService({ identity: () => owner, baseUrl: () => 'http://127.0.0.1:8123', now, ...(p2p ? { p2p } : {}) })
}

function created (service: MeetingService, type: MeetingType = 'video', title = '周会', iceServers?: unknown): { id: string } {
  const state = service.create(type, title, iceServers) as { meeting: { id: string } }
  return state.meeting
}

let ipCounter = 0

function join (service: MeetingService, meetingId: string, invitee: NodeIdentity, code: string, name = '受邀者', ip = `10.0.1.${++ipCounter}`): { token: string; self: { peerId: string; seq: number }; participants: Array<{ peerId: string }> } {
  const nonce = `n-${Math.random().toString(36).slice(2)}`
  return service.join({
    meetingId,
    code,
    peerId: invitee.peerId,
    publicKey: invitee.publicKeyBase64,
    nonce,
    signature: invitee.sign(joinSignMessage(meetingId, code, nonce)),
    name,
    ip,
  })
}

function invite (service: MeetingService): string {
  return service.invite().code
}

describe('会议服务：创建与类型', () => {
  it('未开通 P2P 时拒绝创建', () => {
    const service = serviceWith(null)
    expect(() => service.create('video', '会')).toThrow(MeetingError)
    try {
      service.create('video', '会')
    } catch (error) {
      expect((error as MeetingError).code).toBe('meeting.p2p-off')
    }
  })

  it('创建必须选择会议类型', () => {
    const service = serviceWith(identity())
    expect(() => service.create('bad', '会')).toThrow('请先选择会议类型')
  })

  it('三种类型对应固定人数上限', () => {
    const owner = identity()
    const cases: Array<[MeetingType, number]> = [['video', 6], ['screen', 8], ['voice', 12]]
    for (const [type, capacity] of cases) {
      const service = serviceWith(owner)
      const meeting = created(service, type)
      const state = service.state() as { capacity: number; meeting: { type: string; capacity: number; id: string } }
      expect(state.capacity).toBe(capacity)
      expect(state.meeting.type).toBe(type)
      expect(state.meeting.capacity).toBe(capacity)
      expect(state.meeting.id).toBe(meeting.id)
    }
  })

  it('同一时间只允许一个会议', () => {
    const service = serviceWith(identity())
    created(service)
    expect(() => service.create('voice', '第二个')).toThrow('已有进行中的会议')
  })

  it('STUN/TURN 配置随会议下发，非法配置被拒绝', () => {
    const service = serviceWith(identity())
    const ice = [{ urls: 'stun:example.org:3478' }]
    const meeting = created(service, 'video', '会', ice)
    const result = join(service, meeting.id, identity(), invite(service))
    const state = service.state() as { meeting: { iceServers: unknown[] } }
    expect(state.meeting.iceServers).toEqual(ice)
    expect((service.poll(result.token, 0) as { iceServers: unknown[] }).iceServers).toEqual(ice)
    expect(() => serviceWith(identity()).create('video', '会', 'not-array')).toThrow('STUN/TURN')
  })
})

describe('会议服务：邀请与入会', () => {
  it('邀请码单次使用：同一码不能给第二个身份复用', () => {
    const service = serviceWith(identity())
    const meeting = created(service)
    const code = invite(service)
    join(service, meeting.id, identity(), code)
    expect(() => join(service, meeting.id, identity(), code)).toThrow('邀请码无效或已过期')
  })

  it('已用邀请码允许原受邀者重连', () => {
    const service = serviceWith(identity())
    const meeting = created(service)
    const guest = identity()
    const code = invite(service)
    const first = join(service, meeting.id, guest, code)
    const again = join(service, meeting.id, guest, code)
    expect(again.token).not.toBe(first.token)
    expect(again.self.peerId).toBe(first.self.peerId)
    expect((service.state() as { participants: unknown[] }).participants).toHaveLength(1)
  })

  it('过期邀请被拒绝', () => {
    let clock = 1_000_000
    const service = serviceWith(identity(), () => clock)
    // 10 分钟零 1 秒的会议：邀请在会议到期前 1 秒失效，两个边界不会同时命中。
    const meeting = service.create('video', '周会', undefined, 601) as { meeting: { id: string } }
    const meetingId = meeting.meeting.id
    const code = invite(service)
    clock += 600_500
    expect(() => join(service, meetingId, identity(), code)).toThrow('邀请码已过期')
  })

  it('邀请码被撤销后不可用', () => {
    const service = serviceWith(identity())
    created(service)
    const issued = service.invite()
    service.revoke(issued.id)
    const meetingId = (service.state() as { meeting: { id: string } }).meeting.id
    expect(() => join(service, meetingId, identity(), issued.code)).toThrow('邀请码无效或已过期')
  })

  it('未使用邀请最多为人数上限减一', () => {
    const service = serviceWith(identity())
    created(service, 'video')
    for (let index = 0; index < 5; index += 1) invite(service)
    expect(() => service.invite()).toThrow('邀请码已达人数上限')
  })

  it('伪造签名被拒绝', () => {
    const service = serviceWith(identity())
    const meeting = created(service)
    const code = invite(service)
    const guest = identity()
    expect(() => service.join({
      meetingId: meeting.id,
      code,
      peerId: guest.peerId,
      publicKey: guest.publicKeyBase64,
      nonce: 'n1',
      signature: identity().sign(joinSignMessage(meeting.id, code, 'n1')),
      ip: '10.0.0.2',
    })).toThrow('邀请码无效或已过期')
  })

  it('peerId 与公钥不一致被拒绝', () => {
    const service = serviceWith(identity())
    const meeting = created(service)
    const code = invite(service)
    const guest = identity()
    expect(() => service.join({
      meetingId: meeting.id,
      code,
      peerId: identity().peerId,
      publicKey: guest.publicKeyBase64,
      nonce: 'n2',
      signature: guest.sign(joinSignMessage(meeting.id, code, 'n2')),
      ip: '10.0.0.3',
    })).toThrow('邀请码无效或已过期')
  })

  it('同一来源频繁尝试被限频', () => {
    const service = serviceWith(identity())
    const meeting = created(service, 'voice')
    for (let index = 0; index < 10; index += 1) {
      expect(() => join(service, meeting.id, identity(), 'AAAAA-BBBBB', '猜测', '10.9.9.9')).toThrow('邀请码无效或已过期')
    }
    expect(() => join(service, meeting.id, identity(), 'AAAAA-BBBBB', '猜测', '10.9.9.9')).toThrow('尝试过于频繁')
  })

  it('满员后拒绝第 N+1 人：视频 6 人', () => {
    const service = serviceWith(identity())
    const meeting = created(service, 'video')
    for (let index = 0; index < 6; index += 1) join(service, meeting.id, identity(), invite(service))
    expect((service.state() as { participants: unknown[] }).participants).toHaveLength(6)
    expect(() => join(service, meeting.id, identity(), invite(service), '第七人')).toThrow('会议室已满')
  })

  it('纯语音可到 12 人', () => {
    const service = serviceWith(identity())
    const meeting = created(service, 'voice')
    for (let index = 0; index < 12; index += 1) join(service, meeting.id, identity(), invite(service))
    expect((service.state() as { participants: unknown[] }).participants).toHaveLength(12)
    expect(() => join(service, meeting.id, identity(), invite(service), '第十三')).toThrow('会议室已满')
  })
})

describe('会议服务：信令与成员管理', () => {
  it('信令只投递给目标成员，并返回游标', () => {
    const service = serviceWith(identity())
    const meeting = created(service)
    const a = join(service, meeting.id, identity(), invite(service), 'A')
    const b = join(service, meeting.id, identity(), invite(service), 'B')
    service.signal(a.token, { toPeerId: b.self.peerId, kind: 'offer', payload: { sdp: 'x' } })
    const inboxA = service.poll(a.token, 0)
    const inboxB = service.poll(b.token, 0)
    expect(inboxA.messages).toHaveLength(0)
    expect(inboxB.messages).toHaveLength(1)
    expect(inboxB.messages[0]?.kind).toBe('offer')
    expect(service.poll(b.token, inboxB.cursor).messages).toHaveLength(0)
  })

  it('信令帧结构不合法时拒绝转发', () => {
    const service = serviceWith(identity())
    const meeting = created(service)
    const a = join(service, meeting.id, identity(), invite(service), 'A')
    const b = join(service, meeting.id, identity(), invite(service), 'B')
    expect(() => service.signal(a.token, { toPeerId: b.self.peerId, kind: 'offer', payload: { offer: 'not-an-object' } })).toThrow('offer 会话描述格式无效')
    expect(() => service.signal(a.token, { toPeerId: b.self.peerId, kind: 'ice', payload: { candidate: { candidate: 42 } } })).toThrow('ICE 候选格式无效')
    // 合法帧正常转发。
    service.signal(a.token, { toPeerId: b.self.peerId, kind: 'offer', payload: { offer: { type: 'offer', sdp: 'v=0' } } })
    expect(service.poll(b.token, 0).messages).toHaveLength(1)
  })

  it('投屏仅 screen 类型可用，且同一时刻一人', () => {
    const videoService = serviceWith(identity())
    const videoMeeting = created(videoService, 'video')
    const videoA = join(videoService, videoMeeting.id, identity(), invite(videoService))
    expect(() => videoService.claimShare(videoA.token, true)).toThrow('不支持投屏')

    const service = serviceWith(identity())
    const meeting = created(service, 'screen')
    const a = join(service, meeting.id, identity(), invite(service), 'A')
    const b = join(service, meeting.id, identity(), invite(service), 'B')
    expect(service.claimShare(a.token, true).sharer).toBe(a.self.peerId)
    expect(() => service.claimShare(b.token, true)).toThrow('已有成员正在投屏')
    expect(service.claimShare(a.token, false).sharer).toBeNull()
  })

  it('离开会通知其余成员，并释放投屏占位', () => {
    const service = serviceWith(identity())
    const meeting = created(service, 'screen')
    const a = join(service, meeting.id, identity(), invite(service), 'A')
    const b = join(service, meeting.id, identity(), invite(service), 'B')
    service.claimShare(a.token, true)
    service.leave(a.token)
    const state = service.state() as { meeting: { sharer: string | null }; participants: unknown[] }
    expect(state.meeting.sharer).toBeNull()
    expect(state.participants).toHaveLength(1)
    const inbox = service.poll(b.token, 0)
    expect(inbox.messages.some(message => message.kind === 'leave' && message.from === a.self.peerId)).toBe(true)
  })

  it('主持人可踢人，且不能踢自己', () => {
    const owner = identity()
    const service = serviceWith(owner)
    const meeting = created(service)
    const self = service.joinSelf('主持')
    const guest = join(service, meeting.id, identity(), invite(service))
    service.kick(guest.self.peerId)
    expect(() => service.poll(guest.token, 0)).toThrow('会话已失效')
    expect(() => service.kick(self.self.peerId)).toThrow('不能移出主持人自己')
  })

  it('结束会议后所有会话失效', () => {
    const service = serviceWith(identity())
    const meeting = created(service)
    const guest = join(service, meeting.id, identity(), invite(service))
    service.end()
    expect(() => service.poll(guest.token, 0)).toThrow('会话已失效')
    expect((service.state() as { meeting: unknown }).meeting).toBeNull()
  })

  it('被踢成员换新邀请码也不能重新入会', () => {
    const service = serviceWith(identity())
    const meeting = created(service)
    const guestIdentity = identity()
    const guest = join(service, meeting.id, guestIdentity, invite(service))
    service.kick(guest.self.peerId)
    try {
      join(service, meeting.id, guestIdentity, invite(service))
      expect.unreachable('被踢成员不应能重新入会')
    } catch (error) {
      expect((error as MeetingError).code).toBe('meeting.peer-kicked')
    }
  })

  it('掉线先保留名额，保留期内重连恢复，超时才移出', () => {
    let at = 1_000_000
    const service = serviceWith(identity(), () => at)
    const meeting = created(service, 'video')
    const guest = join(service, meeting.id, identity(), invite(service))
    // 超过 3 分钟无轮询：先标记掉线、保留名额，不直接移出。
    at += 3 * 60 * 1000 + 1
    expect((service.state() as { participants: unknown[] }).participants).toHaveLength(1)
    // 保留窗口内重连：轮询成功，人数名额不丢。
    at += 10 * 1000
    expect(service.poll(guest.token, 0).participants).toHaveLength(1)
    // 再次掉线并超过保留窗口：才真正移出。
    at += 3 * 60 * 1000 + 1
    service.state()
    at += 30 * 1000 + 1
    expect((service.state() as { participants: unknown[] }).participants).toHaveLength(0)
  })

  it('掉线保留名额期间新成员仍受人数上限约束', () => {
    let at = 1_000_000
    const service = serviceWith(identity(), () => at)
    const meeting = created(service, 'video')
    for (let index = 0; index < 5; index += 1) join(service, meeting.id, identity(), invite(service))
    const last = join(service, meeting.id, identity(), invite(service))
    at += 3 * 60 * 1000 + 1
    service.state()
    expect(() => join(service, meeting.id, identity(), invite(service))).toThrow('会议室已满')
    at += 10 * 1000
    expect(service.poll(last.token, 0).participants).toHaveLength(6)
  })
})

describe('会议服务：P2P 寻址', () => {
  async function settle (): Promise<void> {
    // DHT 发布是异步副作用（void promise），等微任务与一轮宏任务落定即可。
    for (let index = 0; index < 5; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
  }

  it('凭会议号 + 邀请码从 DHT 解析主持人地址', async () => {
    const dht = memoryDht()
    const service = serviceWith(identity(), Date.now, dht)
    const meeting = created(service)
    const code = invite(service)
    await settle()
    const address = await service.resolve(meeting.id, code)
    expect(address.endpoint).toBe('http://127.0.0.1:8123')
    expect(address.meetingId).toBe(meeting.id)
  })

  it('错误邀请码不能解析到地址', async () => {
    const dht = memoryDht()
    const service = serviceWith(identity(), Date.now, dht)
    const meeting = created(service)
    invite(service)
    await settle()
    await expect(service.resolve(meeting.id, 'AAAAA-BBBBB')).rejects.toThrow(MeetingError)
  })

  it('撤销邀请后不能再解析', async () => {
    const dht = memoryDht()
    const service = serviceWith(identity(), Date.now, dht)
    const meeting = created(service)
    const issued = service.invite()
    await settle()
    expect((await service.resolve(meeting.id, issued.code)).endpoint).toBe('http://127.0.0.1:8123')
    service.revoke(issued.id)
    await settle()
    await expect(service.resolve(meeting.id, issued.code)).rejects.toThrow('邀请码与该会议不匹配')
  })

  it('结束会议后旧邀请码不再解析到地址', async () => {
    const dht = memoryDht()
    const service = serviceWith(identity(), Date.now, dht)
    const meeting = created(service)
    const code = invite(service)
    await settle()
    service.end()
    await settle()
    await expect(service.resolve(meeting.id, code)).rejects.toThrow(MeetingError)
  })

  it('未接入 P2P 时解析给出可行动错误', async () => {
    const service = serviceWith(identity())
    const meeting = created(service)
    const code = invite(service)
    await expect(service.resolve(meeting.id, code)).rejects.toThrow('请填写主持人地址')
  })

  it('会议有效期必须在 10 分钟 .. 24 小时之间', () => {
    const service = serviceWith(identity())
    expect(() => service.create('video', '会', undefined, 60)).toThrow('10 分钟到 24 小时')
    expect(() => service.create('video', '会', undefined, 24 * 3600 + 1)).toThrow('10 分钟到 24 小时')
    expect(() => service.create('video', '会', undefined, 600)).not.toThrow()
  })

  it('会议到期即回收，即使仍有活动', () => {
    let at = 1_000_000
    const service = serviceWith(identity(), () => at)
    service.create('video', '会', undefined, 600)
    const self = service.joinSelf('主持')
    at += 8 * 60 * 1000
    expect(service.poll(self.token, 0).participants).toHaveLength(1)
    at += 3 * 60 * 1000
    expect((service.state() as { meeting: unknown }).meeting).toBeNull()
    // 到期与会话失效要能区分：成员拿到明确的到期原因，而不是笼统的「会话失效」。
    try {
      service.poll(self.token, 0)
      expect.unreachable('到期会议不应再接受轮询')
    } catch (error) {
      expect((error as MeetingError).code).toBe('meeting.expired')
    }
  })
})
