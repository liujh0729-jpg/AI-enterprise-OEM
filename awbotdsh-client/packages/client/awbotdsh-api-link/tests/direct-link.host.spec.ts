/**
 * 手机直连的主机半：一次性配对码、X25519+AES-GCM 加密消息往返、
 * 错码与重复用码被拒、撤销后令牌失效；
 * 外加三方绑定模型的两条推导：D1 配对应答附平台代注票据、D2 手机递交主机绑定票据的待确认与兑换。
 */
import { createDecipheriv, createCipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RtcDataChannelTransport, type RtcDataChannel, type RtcIceCandidateInit, type RtcPeerConnection, type RtcPeerConnectionFactory, type RtcSessionDescriptionInit, type RtcStats } from '@dsh-remote/webrtc'
import { DEFAULT_ICE_SERVERS, DIRECT_PAIR_MAX_FAILURES, DirectLink, iceServersFromEnv, lanAddresses, makeDirectCode, normalizeDirectCode, type DirectLinkOptions } from '../src/mobile/direct-link.ts'
import { acceptHostClaim } from '../src/account/claim.ts'

let home = ''
let previousHome: string | undefined

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-direct-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
})

afterAll(async () => {
  // 还原而非删除：同一进程里后续 spec 不能退回真实用户目录。
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  // Windows 上后台台账写入偶尔还占着目录句柄：短暂重试，不让收尾把整份 spec 判失败。
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      await rm(home, { recursive: true, force: true })
      return
    } catch {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
})

let link: DirectLink | null = null

beforeEach(async () => {
  // 每个用例一份干净的身份与设备台账；上一用例的后台写入可能还占着句柄，短暂重试。
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      await rm(join(home, 'awbotdsh-link'), { recursive: true, force: true })
      break
    } catch {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  link = new DirectLink({ name: () => '测试主机', publicEndpoint: () => 'https://host.example.com' })
  await link.start()
})

afterEach(async () => {
  await link?.stop()
  link = null
})

/** 手机侧的最小实现：同一套 ECDH + HKDF + AES-GCM 口径。 */
function phone() {
  const pair = generateKeyPairSync('x25519')
  const der = pair.publicKey.export({ format: 'der', type: 'spki' })
  const publicKey = der.subarray(der.length - 32).toString('base64')
  const keyFor = (hostPublicKey: string, hostId: string, peerId: string): Buffer => {
    const raw = Buffer.from(hostPublicKey, 'base64')
    const peer = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' })
    const shared = diffieHellman({ privateKey: pair.privateKey, publicKey: peer })
    return Buffer.from(hkdfSync('sha256', shared, Buffer.from(`${hostId}|${peerId}`, 'utf8'), Buffer.from('awbotdsh-direct-v1', 'utf8'), 32))
  }
  const seal = (key: Buffer, text: string) => {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(Buffer.from('awbotdsh-direct-v1', 'utf8'))
    const c = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
    return { n: nonce.toString('base64'), c: c.toString('base64'), t: cipher.getAuthTag().toString('base64') }
  }
  const open = (key: Buffer, frame: { n: string; c: string; t: string }) => {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(frame.n, 'base64'))
    d.setAAD(Buffer.from('awbotdsh-direct-v1', 'utf8'))
    d.setAuthTag(Buffer.from(frame.t, 'base64'))
    return Buffer.concat([d.update(Buffer.from(frame.c, 'base64')), d.final()]).toString('utf8')
  }
  return { publicKey, keyFor, seal, open }
}

/** 配对一台手机，返回封帧所需的通道材料；指令与只读浏览两组用例共用。 */
async function pairPhone(host: DirectLink): Promise<{ device: ReturnType<typeof phone>; token: string; peerId: string; key: Buffer }> {
  const value = await host.code()
  const device = phone()
  const handshake = await call(host, '/direct/pair', { code: value.code, publicKey: device.publicKey, name: '小米手机', platform: 'android' })
  expect(handshake.ok).toBe(true)
  const peerId = String(handshake.peerId)
  const key = device.keyFor(String(handshake.hostPublicKey), String(handshake.hostId), peerId)
  return { device, token: String(handshake.token), peerId, key }
}

/** 假 DataChannel：手动 open() 模拟通道建立。 */
class FakeDataChannel implements RtcDataChannel {
  label = 'dsh'
  ordered = true
  readyState: RtcDataChannel['readyState'] = 'connecting'
  bufferedAmount = 0
  binaryType = 'arraybuffer'
  onopen: (() => void) | null = null
  onmessage: ((event: { data: ArrayBuffer | string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onbufferedamountlow: (() => void) | null = null
  readonly sent: (ArrayBuffer | string)[] = []

  send(data: ArrayBuffer | string): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = 'closed'
    this.onclose?.()
  }

  /** 模拟对端完成协商、通道打开。 */
  open(): void {
    this.readyState = 'open'
    this.onopen?.()
  }
}

/** 假 PeerConnection：记录 SDP/ICE 调用，不涉及真实网络。 */
class FakePeerConnection implements RtcPeerConnection {
  connectionState = 'new'
  iceConnectionState = 'new'
  iceGatheringState = 'new'
  signalingState = 'stable'
  onconnectionstatechange: (() => void) | null = null
  oniceconnectionstatechange: (() => void) | null = null
  onicegatheringstatechange: (() => void) | null = null
  onicecandidate: ((event: { candidate: RtcIceCandidateInit | null }) => void) | null = null
  ondatachannel: ((event: { channel: RtcDataChannel }) => void) | null = null
  readonly channel = new FakeDataChannel()
  readonly calls: string[] = []

  createDataChannel(): RtcDataChannel {
    this.calls.push('createDataChannel')
    return this.channel
  }

  createOffer(): Promise<RtcSessionDescriptionInit> {
    this.calls.push('createOffer')
    return Promise.resolve({ type: 'offer', sdp: 'v=0' })
  }

  createAnswer(): Promise<RtcSessionDescriptionInit> {
    this.calls.push('createAnswer')
    return Promise.resolve({ type: 'answer', sdp: 'v=0' })
  }

  setLocalDescription(description?: RtcSessionDescriptionInit): Promise<void> {
    this.calls.push(`setLocalDescription:${description?.type ?? ''}`)
    return Promise.resolve()
  }

  setRemoteDescription(description: RtcSessionDescriptionInit): Promise<void> {
    this.calls.push(`setRemoteDescription:${description.type}`)
    // 真实实现里对端 offer 落定后，DataChannel 经 ondatachannel 交给应答方。
    if (description.type === 'offer') this.ondatachannel?.({ channel: this.channel })
    return Promise.resolve()
  }

  addIceCandidate(): Promise<void> {
    this.calls.push('addIceCandidate')
    return Promise.resolve()
  }

  getStats(): Promise<RtcStats> {
    return Promise.resolve(new Map())
  }

  close(): void {
    this.calls.push('close')
  }
}

/** 轮询等待条件成立，避免依赖固定的 1s 信令泵节奏。 */
async function until(check: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

async function call(link: DirectLink, path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const base = `http://127.0.0.1:${String(portOf(link))}`
  const response = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return await response.json() as Record<string, unknown>
}

function portOf(link: DirectLink): number {
  const address = link.address
  return Number(new URL(address).port)
}

describe('直连配对', () => {
  it('码是 XXXX-XXXX 且可规范化手输', () => {
    const code = makeDirectCode()
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/u)
    expect(normalizeDirectCode(code.toLowerCase().replace('-', ''))).toBe(code)
  })

  it('默认只给公共 STUN，TURN 与凭据来自环境变量', () => {
    expect(iceServersFromEnv({})).toEqual(DEFAULT_ICE_SERVERS)
    const servers = iceServersFromEnv({
      AWBOTDSH_STUN_URLS: 'stun:a.example:3478, stun:b.example:3478',
      AWBOTDSH_TURN_URLS: 'turn:turn.example:3478',
      AWBOTDSH_TURN_USERNAME: 'user',
      AWBOTDSH_TURN_CREDENTIAL: 'secret',
    })
    expect(servers).toEqual([
      { urls: ['stun:a.example:3478', 'stun:b.example:3478'] },
      { urls: ['turn:turn.example:3478'], username: 'user', credential: 'secret' },
    ])
    expect(iceServersFromEnv({ AWBOTDSH_TURN_URLS: 'turn:only.example:3478' })).toEqual([
      ...DEFAULT_ICE_SERVERS,
      { urls: ['turn:only.example:3478'] },
    ])
  })

  it('载荷带内网地址与对外地址，主机身份可读', async () => {
    const value = await link!.code()
    expect(value.payload.type).toBe('awbotdsh-direct')
    expect(value.image.startsWith('data:image/png;base64,')).toBe(true)
    const endpoints = value.payload.host.endpoint
    expect(endpoints.at(-1)).toBe('https://host.example.com')
    for (const address of lanAddresses()) expect(endpoints.some(entry => entry.startsWith(`http://${address}:`))).toBe(true)
  })

  it('错码与重复用码被拒，错误文案不区分原因', async () => {
    const warn = vi.fn<(message: string) => void>()
    const host = new DirectLink({ name: () => '测试主机', logger: { info: vi.fn(), warn } })
    await host.start()
    try {
      const value = await host.code()
      const device = phone()
      const wrong = await call(host, '/direct/pair', { code: 'AAAA-AAAA', publicKey: device.publicKey })
      expect(wrong.ok).toBe(false)
      expect(String(wrong.error)).toContain('配对码无效或已过期')
      expect((await call(host, '/direct/pair', { code: value.code, publicKey: device.publicKey })).ok).toBe(true)
      const reuse = await call(host, '/direct/pair', { code: value.code, publicKey: device.publicKey })
      expect(reuse.ok).toBe(false)
      // 无待用码与不匹配同一句文案：手机端无从区分码的状态。
      expect(String(reuse.error)).toBe(String(wrong.error))
      // 日志同样不区分原因：不出现「不匹配」「没有待用码」这类状态提示。
      for (const line of warn.mock.calls.map(call => call[0])) expect(line).not.toMatch(/不匹配|没有待用/u)
    } finally {
      await host.stop()
    }
  })

  it('同一来源连续输错到达上限后作废待用码，重新生成后恢复', async () => {
    const value = await link!.code()
    const device = phone()
    for (let attempt = 0; attempt < DIRECT_PAIR_MAX_FAILURES; attempt += 1) {
      const reply = await call(link!, '/direct/pair', { code: 'AAAA-AAAA', publicKey: device.publicKey })
      expect(reply.ok).toBe(false)
      expect(String(reply.error)).toBe('配对码无效或已过期，请在电脑上重新生成')
    }
    // 码已作废：即使拿对也不再接受。
    const afterVoid = await call(link!, '/direct/pair', { code: value.code, publicKey: device.publicKey })
    expect(afterVoid.ok).toBe(false)
    expect(String(afterVoid.error)).toBe('配对码无效或已过期，请在电脑上重新生成')
    // 换新码即解锁，成功路径不受影响。
    const fresh = await link!.code()
    expect((await call(link!, '/direct/pair', { code: fresh.code, publicKey: device.publicKey })).ok).toBe(true)
  })

  it('未达上限时正确配对码仍然可用', async () => {
    const value = await link!.code()
    const device = phone()
    for (let attempt = 0; attempt < DIRECT_PAIR_MAX_FAILURES - 1; attempt += 1) {
      expect((await call(link!, '/direct/pair', { code: 'AAAA-AAAA', publicKey: device.publicKey })).ok).toBe(false)
    }
    expect((await call(link!, '/direct/pair', { code: value.code, publicKey: device.publicKey })).ok).toBe(true)
  })

  it('直连下发本机设置：AIPDD Key 与模型加密回传，无效令牌被拒', async () => {
    const model = { baseUrl: 'https://gw.example/v1', protocol: 'openai', apiKey: 'lk_model', model: 'gpt-test' }
    const host = new DirectLink({ name: () => '测试主机', readSettings: async () => ({ aipddApiKey: 'sk-test', model }) })
    await host.start()
    try {
      const value = await host.code()
      const device = phone()
      const paired = await call(host, '/direct/pair', { code: value.code, publicKey: device.publicKey })
      const key = device.keyFor(String(paired.hostPublicKey), String(paired.hostId), String(paired.peerId))
      const reply = await call(host, '/direct/settings', { token: String(paired.token) })
      const decoded = JSON.parse(device.open(key, reply.frame as never)) as Record<string, unknown>
      expect(decoded).toEqual({ aipddApiKey: 'sk-test' })
      const denied = await call(host, '/direct/settings', { token: 'not-a-token' })
      expect(denied.ok).toBe(false)
    } finally {
      await host.stop()
    }
  })

  it('已配对手机可补要平台登录邀请：电脑绑平台才出票据，凭无效令牌被拒', async () => {
    const offer = { site: 'https://platform.test', claimCode: 'AB12-CD34', expiresAt: '2030-01-01T00:00:00.000Z' }
    const bound = new DirectLink({ name: () => '测试主机', platformOffer: async () => offer })
    await bound.start()
    try {
      const value = await bound.code()
      const device = phone()
      const paired = await call(bound, '/direct/pair', { code: value.code, publicKey: device.publicKey })
      const reply = await call(bound, '/direct/platform-offer', { token: String(paired.token) })
      expect(reply).toMatchObject({ ok: true, platformOffer: offer })
      await expect(call(bound, '/direct/platform-offer', { token: 'not-a-token' })).resolves.toMatchObject({ ok: false })
    } finally {
      await bound.stop()
    }
    const unbound = new DirectLink({ name: () => '测试主机' })
    await unbound.start()
    try {
      const value = await unbound.code()
      const device = phone()
      const paired = await call(unbound, '/direct/pair', { code: value.code, publicKey: device.publicKey })
      const reply = await call(unbound, '/direct/platform-offer', { token: String(paired.token) })
      expect(reply).toEqual({ ok: true })
    } finally {
      await unbound.stop()
    }
  })

  it('配对成功后加密往返：主机发消息、手机拉取并回执、手机发消息进收件箱', async () => {
    const value = await link!.code()
    const device = phone()
    const paired = await call(link!, '/direct/pair', { code: value.code, publicKey: device.publicKey, name: '小米手机', platform: 'android', deviceCode: 'A1B2C3D4E5F6' })
    expect(paired.ok).toBe(true)
    // 机器码跟着设备行落地并出现在列表里（同一台手机不变）。
    expect(link!.list().find(peer => peer.id === String(paired.peerId))).toMatchObject({ deviceCode: 'A1B2C3D4E5F6' })
    const hostId = String(paired.hostId)
    const hostPublicKey = String(paired.hostPublicKey)
    const peerId = String(paired.peerId)
    const token = String(paired.token)
    const key = device.keyFor(hostPublicKey, hostId, peerId)

    link!.enqueue(peerId, '你好，手机')
    const pulled = await call(link!, '/direct/inbox', { token })
    expect(pulled, JSON.stringify(pulled)).toMatchObject({ ok: true })
    const inbox = JSON.parse(device.open(key, pulled.frame as never)) as { messages: Array<{ id: string; text: string }> }
    expect(inbox.messages.map(message => message.text)).toEqual(['你好，手机'])

    // 手机回执已读：再次拉取为空
    const ack = device.seal(key, JSON.stringify({ ids: inbox.messages.map(message => message.id) }))
    const cleared = await call(link!, '/direct/inbox', { token, frame: ack })
    const second = JSON.parse(device.open(key, cleared.frame as never)) as { messages: unknown[] }
    expect(second.messages).toEqual([])

    const sent = await call(link!, '/direct/send', { token, frame: device.seal(key, JSON.stringify({ text: '电脑你好' })) })
    expect(sent.ok).toBe(true)
    expect(link!.messages(peerId).map(message => message.text)).toEqual(['电脑你好'])
  })

  it('信令双向中转：手机投递 offer 主机可取，主机投递 answer 手机回包带出', async () => {
    const value = await link!.code()
    const device = phone()
    const paired = await call(link!, '/direct/pair', { code: value.code, publicKey: device.publicKey })
    const hostId = String(paired.hostId)
    const peerId = String(paired.peerId)
    const token = String(paired.token)
    const key = device.keyFor(String(paired.hostPublicKey), hostId, peerId)

    const first = await call(link!, '/direct/signal', {
      token, frame: device.seal(key, JSON.stringify({ kind: 'offer', body: 'v=0 offer-sdp' })),
    })
    const hostIn = link!.takeSignals(peerId)
    expect(hostIn.map(signal => [signal.kind, signal.body])).toEqual([['offer', 'v=0 offer-sdp']])
    expect((JSON.parse(device.open(key, first.frame as never)) as { signals: unknown[] }).signals).toEqual([])

    link!.enqueueSignal(peerId, 'answer', 'v=0 answer-sdp')
    const second = await call(link!, '/direct/signal', { token })
    const delivered = JSON.parse(device.open(key, second.frame as never)) as { signals: Array<{ kind: string; body: string }> }
    expect(delivered.signals.map(signal => [signal.kind, signal.body])).toEqual([['answer', 'v=0 answer-sdp']])
    // 回包即消费：再拉一次为空
    const third = await call(link!, '/direct/signal', { token })
    expect((JSON.parse(device.open(key, third.frame as never)) as { signals: unknown[] }).signals).toEqual([])
  })

  it('错码、重复用码与撤销后的令牌都被拒绝', async () => {
    const value = await link!.code()
    const device = phone()
    await expect(call(link!, '/direct/pair', { code: 'AAAA-BBBB', publicKey: device.publicKey })).resolves.toMatchObject({ ok: false })
    const paired = await call(link!, '/direct/pair', { code: value.code, publicKey: device.publicKey })
    await expect(call(link!, '/direct/pair', { code: value.code, publicKey: device.publicKey })).resolves.toMatchObject({ ok: false })
    const token = String(paired.token)
    const peerId = String(paired.peerId)
    expect(link!.list().map(peer => peer.id)).toEqual([peerId])
    expect(await link!.revoke(peerId)).toBe(true)
    await expect(call(link!, '/direct/inbox', { token })).resolves.toMatchObject({ ok: false })
  })

  it('一台电脑可连接多台手机：各自拿码互不影响，主动解除只删自己那一行', async () => {
    const first = await pairPhone(link!)
    const second = await pairPhone(link!)
    expect(link!.list().map(peer => peer.id).sort()).toEqual([first.peerId, second.peerId].sort())
    // 每台手机只看到自己令牌下发的消息。
    link!.enqueue(first.peerId, '只给第一台')
    const firstPulled = JSON.parse(first.device.open(first.key, (await call(link!, '/direct/inbox', { token: first.token })).frame as never)) as { messages: Array<{ text: string }> }
    const secondPulled = JSON.parse(second.device.open(second.key, (await call(link!, '/direct/inbox', { token: second.token })).frame as never)) as { messages: Array<{ text: string }> }
    expect(firstPulled.messages.map(message => message.text)).toEqual(['只给第一台'])
    expect(secondPulled.messages).toEqual([])
    // 手机主动解除：只移除自己，另一台仍可用。
    await expect(call(link!, '/direct/unpair', { token: first.token })).resolves.toMatchObject({ ok: true })
    expect(link!.list().map(peer => peer.id)).toEqual([second.peerId])
    await expect(call(link!, '/direct/inbox', { token: first.token })).resolves.toMatchObject({ ok: false })
    await expect(call(link!, '/direct/inbox', { token: second.token })).resolves.toMatchObject({ ok: true })
    // 已经解除过的令牌再解一次也算成功：手机侧可以放心清本地凭据。
    await expect(call(link!, '/direct/unpair', { token: first.token })).resolves.toMatchObject({ ok: true })
  })

  it('配对后建立 RTC 会话：通道打开前未就绪，信令经 /direct/signal 双向中转，撤销后会话移除', async () => {
    // 本用例需要注入 RTC 工厂：换掉默认实例，用假 PeerConnection 代替 werift。
    await link!.stop()
    const connections: FakePeerConnection[] = []
    const factory: RtcPeerConnectionFactory = {
      create: () => {
        const connection = new FakePeerConnection()
        connections.push(connection)
        return connection
      },
    }
    link = new DirectLink({ name: () => '测试主机', rtc: () => Promise.resolve(factory) })
    await link.start()
    const host = link
    const handleSignal = vi.spyOn(RtcDataChannelTransport.prototype, 'handleSignal')

    const value = await host.code()
    const device = phone()
    const paired = await call(host, '/direct/pair', { code: value.code, publicKey: device.publicKey, name: '小米手机' })
    expect(paired.ok).toBe(true)
    const peerId = String(paired.peerId)
    const token = String(paired.token)
    const key = device.keyFor(String(paired.hostPublicKey), String(paired.hostId), peerId)

    // 配对成功即自动建会话；DataChannel 尚未打开时就绪为 false。
    await until(() => host.statusRtc(peerId).rtc, 'RTC 会话建立')
    expect(host.statusRtc(peerId)).toEqual({ ready: false, rtc: true })
    expect(connections).toHaveLength(1)

    // 手机投递 offer：主机作为应答方把它交给会话，并把 answer 排进 signalsOut。
    await call(host, '/direct/signal', { token, frame: device.seal(key, JSON.stringify({ kind: 'offer', body: JSON.stringify({ type: 'offer', sdp: 'v=0' }) })) })
    let answer: { kind: string; body: string } | undefined
    for (let attempt = 0; attempt < 80 && !answer; attempt += 1) {
      const reply = await call(host, '/direct/signal', { token })
      const delivered = JSON.parse(device.open(key, reply.frame as never)) as { signals: Array<{ kind: string; body: string }> }
      answer = delivered.signals.find(signal => signal.kind === 'answer')
      if (!answer) await new Promise(resolve => setTimeout(resolve, 25))
    }
    expect(answer).toBeDefined()
    expect(JSON.parse(answer!.body)).toMatchObject({ type: 'answer', sdp: 'v=0' })
    expect(connections[0]!.calls).toContain('setRemoteDescription:offer')
    expect(connections[0]!.calls).toContain('setLocalDescription:answer')

    // 通道打开后才就绪。
    connections[0]!.channel.open()
    await until(() => host.rtcReady(peerId), 'DataChannel 打开')

    // 手机投递 answer：信令被泵取出并交给 handleSignal。
    await call(host, '/direct/signal', { token, frame: device.seal(key, JSON.stringify({ kind: 'answer', body: JSON.stringify({ type: 'answer', sdp: 'v=0' }) })) })
    await until(() => handleSignal.mock.calls.some(([signal]) => signal.type === 'answer'), 'answer 交给 handleSignal')
    handleSignal.mockRestore()

    // 撤销设备：会话随之移除。
    expect(await host.revoke(peerId)).toBe(true)
    expect(host.statusRtc(peerId)).toEqual({ ready: false, rtc: false })
  }, 20_000)
})

describe('多手机配对握手', () => {
  /** 配对一台手机并保留完整回执：remoteHost 与 sealed 帧只在这一份回执里。 */
  async function pairWith(
    host: DirectLink,
    input: { name: string; platform: string; deviceCode?: string; clientVersion?: string; capabilities?: string[] },
  ): Promise<{ device: ReturnType<typeof phone>; key: Buffer; reply: Record<string, unknown>; peerId: string; token: string }> {
    const value = await host.code()
    const device = phone()
    const reply = await call(host, '/direct/pair', { code: value.code, publicKey: device.publicKey, ...input })
    expect(reply.ok, JSON.stringify(reply)).toBe(true)
    const peerId = String(reply.peerId)
    const key = device.keyFor(String(reply.hostPublicKey), String(reply.hostId), peerId)
    return { device, key, reply, peerId, token: String(reply.token) }
  }

  it('连续配对两台手机：各自 clientVersion/capabilities 落到 list()，台账与 outbox 互不干扰', async () => {
    const first = await pairWith(link!, { name: '小米手机', platform: 'android', deviceCode: 'ANDROID-01', clientVersion: '1.8.2', capabilities: ['camera', 'notify'] })
    const second = await pairWith(link!, { name: 'Pixel 手机', platform: 'android', deviceCode: 'ANDROID-02', clientVersion: '1.7.9', capabilities: ['notify'] })
    expect(first.peerId).not.toBe(second.peerId)
    expect(first.token).not.toBe(second.token)
    const list = link!.list()
    expect(list).toHaveLength(2)
    expect(list.find(row => row.id === first.peerId)).toMatchObject({
      name: '小米手机', platform: 'android', deviceCode: 'ANDROID-01', clientVersion: '1.8.2', capabilities: ['camera', 'notify'], online: true,
    })
    expect(list.find(row => row.id === second.peerId)).toMatchObject({
      name: 'Pixel 手机', platform: 'android', deviceCode: 'ANDROID-02', clientVersion: '1.7.9', capabilities: ['notify'],
    })
    // 没上报版本与能力的旧版手机：留空而不是串到别人那一行。
    const legacy = await pairWith(link!, { name: '旧版手机', platform: 'android' })
    expect(link!.list().find(row => row.id === legacy.peerId)).toMatchObject({ clientVersion: '', capabilities: [] })
    // 台账按手机分开：给一台排队不动另一台。
    link!.enqueue(first.peerId, '只给第一台')
    expect(link!.list().find(row => row.id === first.peerId)).toMatchObject({ outbox: 1 })
    expect(link!.list().find(row => row.id === second.peerId)).toMatchObject({ outbox: 0 })
    expect(link!.list().find(row => row.id === legacy.peerId)).toMatchObject({ outbox: 0 })
  })

  it('配对应答的 remoteHost 完整，sealed 帧用该手机的会话密钥解出 token 与 remoteHost', async () => {
    const { device, key, reply, token } = await pairWith(link!, { name: '小米手机', platform: 'android' })
    const remoteHost = reply.remoteHost as Record<string, unknown>
    expect(remoteHost).toMatchObject({
      v: 1,
      id: String(reply.hostId),
      name: '测试主机',
      platform: process.platform,
      version: process.env.DSH_APP_VERSION ?? '',
      capabilities: ['command', 'settings', 'workspace', 'tunnel'],
    })
    // 端点与二维码同源：内网地址在前，对外地址在后。
    const endpoints = remoteHost.endpoints as string[]
    expect(endpoints.at(-1)).toBe('https://host.example.com')
    for (const address of lanAddresses()) expect(endpoints.some(entry => entry.startsWith(`http://${address}:`))).toBe(true)
    // sealed 的明文就是这一台手机的令牌与同一份主机信息。
    expect(JSON.parse(device.open(key, reply.sealed as never))).toEqual({ token, remoteHost })
    // 换个手机的会话密钥解不开：同一份回执不能被别的配对复用。
    const other = await pairWith(link!, { name: 'Pixel 手机', platform: 'android' })
    expect(() => other.device.open(other.key, reply.sealed as never)).toThrow()
  })

  it('两台手机的令牌互不可用：各自 inbox 只读自己的 outbox，跨机帧被拒', async () => {
    const first = await pairWith(link!, { name: '小米手机', platform: 'android' })
    const second = await pairWith(link!, { name: 'Pixel 手机', platform: 'android' })
    link!.enqueue(first.peerId, '第一台的')
    link!.enqueue(second.peerId, '第二台的')
    const readInbox = async (paired: typeof first): Promise<string[]> => {
      const reply = await call(link!, '/direct/inbox', { token: paired.token })
      const opened = JSON.parse(paired.device.open(paired.key, reply.frame as never)) as { messages: Array<{ text: string }> }
      return opened.messages.map(message => message.text)
    }
    expect(await readInbox(first)).toEqual(['第一台的'])
    expect(await readInbox(second)).toEqual(['第二台的'])
    // 拿第一台的帧发给第二台的令牌：会话密钥不同，解不开也不入收件箱。
    const crossed = await call(link!, '/direct/send', {
      token: second.token, frame: first.device.seal(first.key, JSON.stringify({ text: '冒充第一台' })),
    })
    expect(crossed.ok).toBe(false)
    expect(link!.messages(second.peerId)).toEqual([])
    expect(link!.messages(first.peerId)).toEqual([])
    // 撤销一台只让它自己的令牌失效。
    expect(await link!.revoke(first.peerId)).toBe(true)
    await expect(call(link!, '/direct/inbox', { token: first.token })).resolves.toMatchObject({ ok: false })
    expect(await readInbox(second)).toEqual(['第二台的'])
  })

  it('每台手机一条 RTC 会话：解除一台只收掉它的会话与监听', async () => {
    await link!.stop()
    const connections: FakePeerConnection[] = []
    const factory: RtcPeerConnectionFactory = {
      create: () => {
        const connection = new FakePeerConnection()
        connections.push(connection)
        return connection
      },
    }
    link = new DirectLink({ name: () => '测试主机', rtc: () => Promise.resolve(factory) })
    await link.start()
    const host = link
    const first = await pairWith(host, { name: '小米手机', platform: 'android' })
    const second = await pairWith(host, { name: 'Pixel 手机', platform: 'android' })
    await until(() => host.statusRtc(first.peerId).rtc && host.statusRtc(second.peerId).rtc, '两台手机的 RTC 会话')
    expect(connections).toHaveLength(2)
    // 每台可挂自己的入站监听；撤销后这一台的监听入口随会话一起关闭。
    expect(host.onRtcMessage(first.peerId, () => undefined)).toBeInstanceOf(Function)
    expect(await host.revoke(first.peerId)).toBe(true)
    expect(host.statusRtc(first.peerId)).toEqual({ ready: false, rtc: false })
    expect(host.statusRtc(second.peerId).rtc).toBe(true)
    expect(() => host.onRtcMessage(first.peerId, () => undefined)).toThrow('该设备的 WebRTC 会话未建立')
    // 只有被撤销那台的 PeerConnection 被关闭。
    expect(connections.filter(connection => connection.calls.includes('close'))).toHaveLength(1)
  }, 20_000)
})

describe('配对应答附带的平台票据（D1）', () => {
  /** 换上带 platformOffer 回调的主机实例：beforeEach 的默认实例没有该回调。 */
  async function offerLink(platformOffer: NonNullable<DirectLinkOptions['platformOffer']>): Promise<DirectLink> {
    await link!.stop()
    link = new DirectLink({ name: () => '测试主机', platformOffer })
    await link.start()
    return link
  }

  it('platformOffer 给出票据时，配对应答带 platformOffer 且回调收到手机身份', async () => {
    const seen: Array<{ peerId: string; name: string; platform: string }> = []
    const offer = { site: 'https://platform.test', claimCode: 'AB12-CD34', expiresAt: '2030-01-01T00:00:00.000Z' }
    const host = await offerLink(async (peer) => { seen.push(peer); return offer })
    const value = await host.code()
    const device = phone()
    const paired = await call(host, '/direct/pair', { code: value.code, publicKey: device.publicKey, name: '小米手机', platform: 'android' })
    expect(paired.ok).toBe(true)
    expect(paired.platformOffer).toEqual(offer)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ peerId: String(paired.peerId), name: '小米手机', platform: 'android' })
  })

  it('platformOffer 返回 null 时配对应答不含该字段', async () => {
    const host = await offerLink(async () => null)
    const value = await host.code()
    const device = phone()
    const paired = await call(host, '/direct/pair', { code: value.code, publicKey: device.publicKey })
    expect(paired.ok).toBe(true)
    expect('platformOffer' in paired).toBe(false)
  })

  it('platformOffer 抛错仍然配对成功且不含该字段', async () => {
    const host = await offerLink(async () => { throw new Error('平台不可达') })
    const value = await host.code()
    const device = phone()
    const paired = await call(host, '/direct/pair', { code: value.code, publicKey: device.publicKey })
    expect(paired.ok).toBe(true)
    expect(String(paired.peerId)).toHaveLength(20)
    expect('platformOffer' in paired).toBe(false)
  })
})

describe('手机递交主机绑定票据（D2）', () => {
  /** 配对一台手机，返回后续封存帧所需的通道材料。 */
  async function pairedDevice(host: DirectLink): Promise<{ device: ReturnType<typeof phone>; token: string; peerId: string; key: Buffer }> {
    const value = await host.code()
    const device = phone()
    const paired = await call(host, '/direct/pair', { code: value.code, publicKey: device.publicKey, name: '小米手机', platform: 'android' })
    const peerId = String(paired.peerId)
    const key = device.keyFor(String(paired.hostPublicKey), String(paired.hostId), peerId)
    return { device, token: String(paired.token), peerId, key }
  }

  /** 按约定封一封 host-claim 帧：明文 {kind, body: JSON.stringify({site, bindCode})}。 */
  function claimFrame(device: ReturnType<typeof phone>, key: Buffer, site: string, bindCode: string) {
    return device.seal(key, JSON.stringify({ kind: 'host-claim', body: JSON.stringify({ site, bindCode }) }))
  }

  it('合法票据进入待确认列表；每台手机一张，读回与丢弃可用', async () => {
    const host = link!
    const { device, token, peerId, key } = await pairedDevice(host)
    const sent = await call(host, '/direct/host-claim', { token, frame: claimFrame(device, key, 'https://platform.test', 'AB12-CD34') })
    expect(sent).toMatchObject({ ok: true })
    expect(host.listClaims()).toEqual([{ id: peerId, site: 'https://platform.test', at: expect.any(String) as unknown }])
    expect(host.claimOf(peerId)).toMatchObject({ bindCode: 'AB12-CD34' })
    // 一机一张：新票据替换旧票据
    await call(host, '/direct/host-claim', { token, frame: claimFrame(device, key, 'https://other.test', 'ZZZZ-9AAA') })
    expect(host.listClaims()).toHaveLength(1)
    expect(host.claimOf(peerId)).toMatchObject({ site: 'https://other.test', bindCode: 'ZZZZ-9AAA' })
    expect(host.dropClaim(peerId)).toBe(true)
    expect(host.listClaims()).toEqual([])
  })

  it('错误帧类型、坏绑定码、非 http 地址与非 JSON 内文一律拒绝且不留待确认', async () => {
    const host = link!
    const { device, token, peerId, key } = await pairedDevice(host)
    const sealed = (plaintext: string) => device.seal(key, plaintext)
    const rejected = await Promise.all([
      call(host, '/direct/host-claim', { token, frame: sealed(JSON.stringify({ kind: 'text', body: '{}' })) }),
      call(host, '/direct/host-claim', { token, frame: sealed(JSON.stringify({ kind: 'host-claim', body: JSON.stringify({ site: 'https://platform.test', bindCode: 'ab12-cd34' }) })) }),
      call(host, '/direct/host-claim', { token, frame: sealed(JSON.stringify({ kind: 'host-claim', body: JSON.stringify({ site: 'platform.test', bindCode: 'AB12-CD34' }) })) }),
      call(host, '/direct/host-claim', { token, frame: sealed(JSON.stringify({ kind: 'host-claim', body: 'not-json' })) }),
      call(host, '/direct/host-claim', { token: 'wrong-token', frame: claimFrame(device, key, 'https://platform.test', 'AB12-CD34') }),
    ])
    for (const response of rejected) expect(response).toMatchObject({ ok: false })
    expect(host.listClaims()).toEqual([])
    // 撤销直连同时清掉该机待确认票据
    await call(host, '/direct/host-claim', { token, frame: claimFrame(device, key, 'https://platform.test', 'AB12-CD34') })
    expect(host.listClaims()).toHaveLength(1)
    expect(await host.revoke(peerId)).toBe(true)
    expect(host.listClaims()).toEqual([])
  })

  it('acceptHostClaim：成功后清票据；终态失败也清票据，暂时性失败保留可重试', async () => {
    const host = link!
    const { device, token, peerId, key } = await pairedDevice(host)
    await call(host, '/direct/host-claim', { token, frame: claimFrame(device, key, 'https://platform.test', 'AB12-CD34') })
    const calls: Array<[unknown, unknown]> = []
    const store = {
      claim: vi.fn(async (site: unknown, code: unknown) => {
        calls.push([site, code])
        return { paired: true, baseUrl: String(site) }
      }),
    }
    const status = await acceptHostClaim(host, store, peerId)
    expect(status).toMatchObject({ paired: true, baseUrl: 'https://platform.test' })
    expect(store.claim).toHaveBeenCalledTimes(1)
    expect(calls).toEqual([['https://platform.test', 'AB12-CD34']])
    expect(host.listClaims()).toEqual([])

    // 账号冲突：绑定码已在平台侧消费，重试同一张票只会继续 409；撤票并提示重新生成。
    await call(host, '/direct/host-claim', { token, frame: claimFrame(device, key, 'https://platform.test', 'AB12-CD34') })
    const conflict = { claim: vi.fn(async () => { throw new Error('PAIRING_ACCOUNT_CONFLICT') }) }
    await expect(acceptHostClaim(host, conflict, peerId)).rejects.toThrow('账号或设备冲突')
    expect(host.listClaims()).toEqual([])

    // 暂时性失败（平台不可达等）保留票据，用户恢复后可以继续点绑定。
    await call(host, '/direct/host-claim', { token, frame: claimFrame(device, key, 'https://platform.test', 'AB12-CD34') })
    const transient = { claim: vi.fn(async () => { throw new Error('BIND_RESOLVE_FAILED 502') }) }
    await expect(acceptHostClaim(host, transient, peerId)).rejects.toThrow('BIND_RESOLVE_FAILED')
    expect(host.listClaims()).toHaveLength(1)
    await expect(acceptHostClaim(host, store, peerId)).resolves.toMatchObject({ paired: true })
    expect(host.listClaims()).toEqual([])

    await expect(acceptHostClaim(host, store, 'nope')).rejects.toThrow('已过期或不存在')
  })
})

describe('一次扫码顺带建立中继配对', () => {
  /** 换上带 relayPairing 回调的主机实例：beforeEach 的默认实例没有该回调。 */
  async function relayLink(relayPairing: NonNullable<DirectLinkOptions['relayPairing']>): Promise<DirectLink> {
    await link!.stop()
    link = new DirectLink({ name: () => '测试主机', relayPairing })
    await link.start()
    return link
  }

  /** 配对一台手机，返回后续封存帧所需的通道材料。 */
  async function pairedDevice(host: DirectLink): Promise<{ device: ReturnType<typeof phone>; token: string; key: Buffer }> {
    const value = await host.code()
    const device = phone()
    const paired = await call(host, '/direct/pair', { code: value.code, publicKey: device.publicKey, name: '小米手机', platform: 'android' })
    expect(paired.ok).toBe(true)
    const key = device.keyFor(String(paired.hostPublicKey), String(paired.hostId), String(paired.peerId))
    return { device, token: String(paired.token), key }
  }

  it('配对应答按回调给出 relay.available：可建立为 true，未提供或回调抛错为 false', async () => {
    const start = async () => ({ pairingText: 'https://platform.test/pair#v1.scan-secret' })
    const confirm = async () => undefined
    // beforeEach 的默认实例没有 relayPairing
    const plainCode = await link!.code()
    const plain = await call(link!, '/direct/pair', { code: plainCode.code, publicKey: phone().publicKey })
    expect(plain.relay).toEqual({ available: false })

    const enabled = await relayLink({ available: () => true, start, confirm })
    const value = await enabled.code()
    const paired = await call(enabled, '/direct/pair', { code: value.code, publicKey: phone().publicKey })
    expect(paired.relay).toEqual({ available: true })

    const broken = await relayLink({ available: () => { throw new Error('Remote 未就绪') }, start, confirm })
    const third = await broken.code()
    const relayOff = await call(broken, '/direct/pair', { code: third.code, publicKey: phone().publicKey })
    expect(relayOff.ok).toBe(true)
    expect(relayOff.relay).toEqual({ available: false })
  })

  it('relay-start 返回封好的配对文本，relay-confirm 把验证码与会话交给回调', async () => {
    const pairingText = 'https://platform.test/pair#v1.scan-secret'
    const started = vi.fn(async () => ({ pairingText }))
    const confirmed: Array<{ sessionId?: string; verificationCode: string }> = []
    const host = await relayLink({
      available: () => true,
      start: started,
      confirm: async (input) => { confirmed.push(input) },
    })
    const { device, token, key } = await pairedDevice(host)

    const startedReply = await call(host, '/direct/relay-start', { token, frame: device.seal(key, '{}') })
    expect(startedReply.ok).toBe(true)
    expect(JSON.parse(device.open(key, startedReply.frame as never))).toEqual({ pairingText })
    expect(started).toHaveBeenCalledTimes(1)

    const sessionId = '6f1d2c3b-4a59-4e7f-8a90-1b2c3d4e5f60'
    const confirmedReply = await call(host, '/direct/relay-confirm', {
      token, frame: device.seal(key, JSON.stringify({ verificationCode: '123456', sessionId })),
    })
    expect(confirmedReply).toEqual({ ok: true })
    expect(confirmed).toEqual([{ sessionId, verificationCode: '123456' }])
    // sessionId 可选：只带验证码也能确认
    await call(host, '/direct/relay-confirm', { token, frame: device.seal(key, JSON.stringify({ verificationCode: '0000' })) })
    expect(confirmed.at(-1)).toEqual({ verificationCode: '0000' })
  })

  it('配对文本超过上限时截断到 8 KiB', async () => {
    const long = 'x'.repeat(9000)
    const host = await relayLink({ available: () => true, start: async () => ({ pairingText: long }), confirm: async () => undefined })
    const { device, token, key } = await pairedDevice(host)
    const reply = await call(host, '/direct/relay-start', { token, frame: device.seal(key, '{}') })
    const opened = JSON.parse(device.open(key, reply.frame as never)) as { pairingText: string }
    expect(opened.pairingText).toHaveLength(8 * 1024)
  })

  it('不可用与失败都走 ok:false：没有回调、会话没起来、抛错、坏验证码、确认失败', async () => {
    // 默认实例没有 relayPairing
    const plain = link!
    const plainDevice = await pairedDevice(plain)
    const unavailable = await call(plain, '/direct/relay-start', { token: plainDevice.token, frame: plainDevice.device.seal(plainDevice.key, '{}') })
    expect(unavailable).toEqual({ ok: false, error: '远程服务不可用' })
    await expect(call(plain, '/direct/relay-confirm', {
      token: plainDevice.token, frame: plainDevice.device.seal(plainDevice.key, JSON.stringify({ verificationCode: '123456' })),
    })).resolves.toEqual({ ok: false, error: '远程服务不可用' })

    // start 返回 null 与抛错
    const noView = await relayLink({ available: () => true, start: async () => null, confirm: async () => undefined })
    const a = await pairedDevice(noView)
    expect(await call(noView, '/direct/relay-start', { token: a.token, frame: a.device.seal(a.key, '{}') }))
      .toEqual({ ok: false, error: '远程服务不可用' })

    const brokenStart = await relayLink({ available: () => true, start: async () => { throw new Error('会话创建失败') }, confirm: async () => undefined })
    const b = await pairedDevice(brokenStart)
    expect(await call(brokenStart, '/direct/relay-start', { token: b.token, frame: b.device.seal(b.key, '{}') }))
      .toEqual({ ok: false, error: '远程服务不可用' })

    // 确认失败：原因截断到 200 字后回给手机
    const failing = await relayLink({
      available: () => true,
      start: async () => ({ pairingText: 'https://platform.test/pair#v1.s' }),
      confirm: async () => { throw new Error('e'.repeat(500)) },
    })
    const c = await pairedDevice(failing)
    const failed = await call(failing, '/direct/relay-confirm', { token: c.token, frame: c.device.seal(c.key, JSON.stringify({ verificationCode: '123456' })) })
    expect(failed.ok).toBe(false)
    expect(String(failed.error)).toHaveLength(200)

    // 验证码格式不对：直接拒绝，不进回调
    const confirmed: string[] = []
    const strict = await relayLink({
      available: () => true,
      start: async () => ({ pairingText: 'https://platform.test/pair#v1.s' }),
      confirm: async ({ verificationCode }) => { confirmed.push(verificationCode) },
    })
    const d = await pairedDevice(strict)
    const bad = await call(strict, '/direct/relay-confirm', { token: d.token, frame: d.device.seal(d.key, JSON.stringify({ verificationCode: '12ab' })) })
    expect(bad.ok).toBe(false)
    expect(confirmed).toEqual([])
  })
})

describe('手机 → 电脑指令与回报（直连）', () => {
  /** 换上带指令回调的主机实例：beforeEach 的默认实例没有这些回调。 */
  async function commandLink(overrides: Partial<DirectLinkOptions> = {}): Promise<DirectLink> {
    await link!.stop()
    link = new DirectLink({
      name: () => '测试主机',
      runCommand: async () => ({ taskId: 'task-1', sessionId: 'session-9' }),
      commandStatus: () => ({ status: 'running', progress: '正在读取报表', taskId: 'task-1', sessionId: 'session-9' }),
      reportTask: () => undefined,
      ...overrides,
    })
    await link.start()
    return link
  }

  it('/direct/command：受理回任务与会话编号，来源与工作区按帧内明文交给执行端', async () => {
    const seen: Array<Record<string, unknown>> = []
    const host = await commandLink({
      runCommand: async (request) => { seen.push({ ...request }); return { taskId: 'task-7', sessionId: 'session-7' } },
    })
    const { device, token, peerId, key } = await pairPhone(host)
    const reply = await call(host, '/direct/command', {
      token,
      frame: device.seal(key, JSON.stringify({ commandId: 'command-0001', text: '把报表汇总', workspaceId: 'ws-1' })),
    })
    expect(reply).toEqual({ ok: true, taskId: 'task-7', sessionId: 'session-7' })
    expect(seen).toEqual([{ peerId, commandId: 'command-0001', text: '把报表汇总', workspaceId: 'ws-1' }])
  })

  it('/direct/command：令牌无效、执行端拒绝都回明确错误，不进执行', async () => {
    const seen: unknown[] = []
    const host = await commandLink({
      runCommand: async (request) => { seen.push(request); throw new Error('工作区不存在：ws-2') },
    })
    const { device, token, key } = await pairPhone(host)
    const denied = await call(host, '/direct/command', {
      token: 'not-a-token', frame: device.seal(key, JSON.stringify({ commandId: 'command-0002', text: '你好' })),
    })
    expect(denied).toEqual({ ok: false, error: '设备令牌无效，请重新配对' })
    const rejected = await call(host, '/direct/command', {
      token,
      frame: device.seal(key, JSON.stringify({ commandId: 'command-0002', text: '你好', workspaceId: 'ws-2' })),
    })
    expect(rejected).toEqual({ ok: false, error: '工作区不存在：ws-2' })
    expect(seen).toHaveLength(1)
    // 帧不完整直接拒
    const broken = await call(host, '/direct/command', { token, frame: { n: '', c: '', t: '' } })
    expect(broken).toEqual({ ok: false, error: '消息帧不完整' })
  })

  it('/direct/command：没有执行回调时明确报未接入', async () => {
    await link!.stop()
    link = new DirectLink({ name: () => '测试主机' })
    await link.start()
    const { device, token, key } = await pairPhone(link)
    const reply = await call(link, '/direct/command', {
      token, frame: device.seal(key, JSON.stringify({ commandId: 'command-0003', text: '你好' })),
    })
    expect(reply).toEqual({ ok: false, error: '本机未接入手机指令执行' })
  })

  it('/direct/command-status：应答仍是加密帧，未知编号回明确错误', async () => {
    const host = await commandLink()
    const { device, token, key } = await pairPhone(host)
    const reply = await call(host, '/direct/command-status', {
      token, frame: device.seal(key, JSON.stringify({ commandId: 'command-0004' })),
    })
    expect(reply.ok).toBe(true)
    expect(JSON.parse(device.open(key, reply.frame as never))).toEqual({
      status: 'running', progress: '正在读取报表', taskId: 'task-1', sessionId: 'session-9',
    })

    // 未知编号：执行端返回 null，路由回可以照做的错误
    const unknown = await commandLink({ commandStatus: () => null })
    const other = await pairPhone(unknown)
    const missing = await call(unknown, '/direct/command-status', {
      token: other.token, frame: other.device.seal(other.key, JSON.stringify({ commandId: 'command-9999' })),
    })
    expect(missing).toEqual({ ok: false, error: '指令不存在或已过期：command-9999' })
    const empty = await call(unknown, '/direct/command-status', { token: other.token, frame: other.device.seal(other.key, '{}') })
    expect(empty).toEqual({ ok: false, error: '缺少指令编号' })
  })

  it('/direct/report：手机回报按明文交给上层，失败在主机日志留痕', async () => {
    const reports: Array<Record<string, unknown>> = []
    const warn = vi.fn<(message: string) => void>()
    const host = await commandLink({ reportTask: (report) => { reports.push({ ...report }) }, logger: { info: vi.fn(), warn } })
    const { device, token, peerId, key } = await pairPhone(host)
    const ack = await call(host, '/direct/report', {
      token, frame: device.seal(key, JSON.stringify({ taskId: 'm-1', status: 'blocked', progress: '等待确认发送' })),
    })
    expect(ack).toEqual({ ok: true })
    expect(reports).toEqual([{ peerId, taskId: 'm-1', status: 'blocked', progress: '等待确认发送' }])
    const failed = await call(host, '/direct/report', {
      token, frame: device.seal(key, JSON.stringify({ taskId: 'm-1', status: 'failed', text: '引擎未启动' })),
    })
    expect(failed).toEqual({ ok: true })
    expect(warn).toHaveBeenCalledWith('手机任务执行失败（m-1）：引擎未启动')
    expect(reports[1]).toEqual({ peerId, taskId: 'm-1', status: 'failed', text: '引擎未启动' })
  })

  it('/direct/report：未知状态、缺任务编号与无效令牌都被拒', async () => {
    const reports: unknown[] = []
    const host = await commandLink({ reportTask: (report) => { reports.push(report) } })
    const { device, token, key } = await pairPhone(host)
    const badStatus = await call(host, '/direct/report', {
      token, frame: device.seal(key, JSON.stringify({ taskId: 'm-2', status: 'queued' })),
    })
    expect(badStatus).toEqual({ ok: false, error: '任务状态无效' })
    const noTask = await call(host, '/direct/report', { token, frame: device.seal(key, JSON.stringify({ status: 'done' })) })
    expect(noTask).toEqual({ ok: false, error: '缺少任务编号' })
    const denied = await call(host, '/direct/report', {
      token: 'nope', frame: device.seal(key, JSON.stringify({ taskId: 'm-2', status: 'done' })),
    })
    expect(denied).toEqual({ ok: false, error: '设备令牌无效，请重新配对' })
    expect(reports).toEqual([])
  })

  it('/direct/report：没有回报回调时明确报未接入', async () => {
    await link!.stop()
    link = new DirectLink({ name: () => '测试主机' })
    await link.start()
    const { device, token, key } = await pairPhone(link)
    const reply = await call(link, '/direct/report', {
      token, frame: device.seal(key, JSON.stringify({ taskId: 'm-3', status: 'done' })),
    })
    expect(reply).toEqual({ ok: false, error: '本机未接入手机任务回报' })
  })
})

describe('手机选择下发目标的工作区列表（直连）', () => {
  /** 换上带工作区回调的主机实例：beforeEach 的默认实例没有这个回调。 */
  async function browseLink(overrides: Partial<DirectLinkOptions> = {}): Promise<DirectLink> {
    await link!.stop()
    link = new DirectLink({
      name: () => '测试主机',
      readWorkspaces: () => [{ id: 'ws-1', title: '企业后台', path: 'C:/work/enterprise' }],
      ...overrides,
    })
    await link.start()
    return link
  }

  it('/direct/workspaces：只带令牌，工作区列表回封好的帧', async () => {
    const host = await browseLink()
    const { device, token, key } = await pairPhone(host)
    const reply = await call(host, '/direct/workspaces', { token })
    expect(reply.ok).toBe(true)
    expect(JSON.parse(device.open(key, reply.frame as never))).toEqual({
      workspaces: [{ id: 'ws-1', title: '企业后台', path: 'C:/work/enterprise' }],
    })
  })

  it('无效令牌回明确错误；没有回调时报未接入', async () => {
    const host = await browseLink()
    await pairPhone(host)
    expect(await call(host, '/direct/workspaces', { token: 'not-a-token' }))
      .toEqual({ ok: false, error: '设备令牌无效，请重新配对' })

    await link!.stop()
    link = new DirectLink({ name: () => '测试主机' })
    await link.start()
    const fresh = await pairPhone(link)
    expect(await call(link, '/direct/workspaces', { token: fresh.token }))
      .toEqual({ ok: false, error: '本机未接入手机只读浏览' })
  })

  it('只读：读取不推进设备最后活跃时间，也不留待发消息', async () => {
    const host = await browseLink()
    const { token, peerId } = await pairPhone(host)
    const seenAt = host.list().find(peer => peer.id === peerId)?.lastSeenAt
    await call(host, '/direct/workspaces', { token })
    const peer = host.list().find(row => row.id === peerId)
    expect(peer?.lastSeenAt).toBe(seenAt)
    expect(peer).toMatchObject({ outbox: 0, inbox: 0 })
  })
})


describe('outbox 拉取与确认', () => {
  /** 配对一台手机，返回 peerId。 */
  async function peerIdOf(host: DirectLink): Promise<string> {
    const value = await host.code()
    const handshake = await call(host, '/direct/pair', { code: value.code, publicKey: phone().publicKey })
    return String(handshake.peerId)
  }

  it('pullOutbox 只读不清空，ackOutbox 清掉确认过的', async () => {
    const peerId = await peerIdOf(link!)
    const first = link!.enqueue(peerId, '第一条')
    const second = link!.enqueue(peerId, '第二条')
    expect(link!.pullOutbox(peerId).map(message => message.id)).toEqual([first.id, second.id])
    // 拉取不清空
    expect(link!.list().find(peer => peer.id === peerId)?.outbox).toBe(2)
    expect(link!.ackOutbox(peerId, [first.id, 'not-there'])).toBe(1)
    expect(link!.pullOutbox(peerId).map(message => message.text)).toEqual(['第二条'])
    expect(link!.ackOutbox(peerId, [])).toBe(0)
  })

  it('pullOutbox 的 limit 取最近若干条，未配对的设备被拒', async () => {
    const peerId = await peerIdOf(link!)
    for (const text of ['一', '二', '三']) link!.enqueue(peerId, text)
    expect(link!.pullOutbox(peerId, 2).map(message => message.text)).toEqual(['二', '三'])
    expect(() => link!.pullOutbox('phone-missing')).toThrow('手机未配对或已解除')
    expect(() => link!.ackOutbox('phone-missing', ['x'])).toThrow('手机未配对或已解除')
  })
})
