/**
 * 主机端 WebRTC 工厂：把 werift 收成 `@dsh-remote/webrtc` 的 `RtcPeerConnectionFactory`。
 *
 * 只保留直连手机需要的面：SDP、ICE 候选与一条有序 DataChannel；
 * 统计与诊断按最小可读值返回，不暴露 SDP 或凭据。
 */
import { networkInterfaces } from 'node:os'
import type {
  RtcDataChannel,
  RtcDataChannelInit,
  RtcIceCandidateInit,
  RtcPeerConnection,
  RtcPeerConnectionConfiguration,
  RtcPeerConnectionFactory,
  RtcSessionDescriptionInit,
  RtcStats,
} from '@dsh-remote/webrtc'

interface WeriftIceCandidate {
  toJSON?: () => RtcIceCandidateInit
}

interface WeriftDataChannel {
  label: string
  ordered: boolean
  readyState: string
  bufferedAmount: number
  onopen: (() => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  onmessage: ((event: { data: string | Uint8Array }) => void) | null
  send: (data: string | Buffer) => void
  close: () => void
}

interface WeriftPeerConnection {
  connectionState: string
  iceConnectionState: string
  iceGatheringState: string
  signalingState: string
  onconnectionstatechange: (() => void) | null
  oniceconnectionstatechange: (() => void) | null
  onicegatheringstatechange: (() => void) | null
  onicecandidate: ((event: { candidate?: WeriftIceCandidate }) => void) | null
  ondatachannel: ((event: { channel: WeriftDataChannel }) => void) | null
  createDataChannel: (label: string, options?: { ordered?: boolean }) => WeriftDataChannel
  createOffer: () => Promise<RtcSessionDescriptionInit>
  createAnswer: () => Promise<RtcSessionDescriptionInit>
  setLocalDescription: (description?: RtcSessionDescriptionInit) => Promise<void>
  setRemoteDescription: (description: RtcSessionDescriptionInit) => Promise<void>
  addIceCandidate: (candidate?: RtcIceCandidateInit | null) => Promise<void>
  getStats: () => Promise<unknown>
  close: () => Promise<void> | void
}

interface WeriftModule {
  RTCPeerConnection: new (config?: Record<string, unknown>) => WeriftPeerConnection
}

function toArrayBuffer(data: string | Uint8Array): ArrayBuffer | string {
  if (typeof data === 'string') return data
  // Buffer.slice() 返回共享接收缓冲的视图：按 byteOffset/长度切出本条消息。
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
}

function adaptDataChannel(raw: WeriftDataChannel): RtcDataChannel {
  let onmessage: ((event: { data: ArrayBuffer | string }) => void) | null = null
  return {
    get label(): string { return raw.label },
    get ordered(): boolean { return raw.ordered },
    get readyState() { return raw.readyState as RtcDataChannel['readyState'] },
    get bufferedAmount(): number { return raw.bufferedAmount },
    binaryType: 'arraybuffer',
    set onopen(value: (() => void) | null) { raw.onopen = value },
    get onopen(): (() => void) | null { return raw.onopen },
    set onmessage(value: ((event: { data: ArrayBuffer | string }) => void) | null) {
      onmessage = value
      raw.onmessage = value === null ? null : (event) => { value({ data: toArrayBuffer(event.data) }) }
    },
    get onmessage(): ((event: { data: ArrayBuffer | string }) => void) | null { return onmessage },
    set onclose(value: (() => void) | null) { raw.onclose = value },
    get onclose(): (() => void) | null { return raw.onclose },
    set onerror(value: (() => void) | null) { raw.onerror = value },
    get onerror(): (() => void) | null { return raw.onerror },
    onbufferedamountlow: null,
    send(data: ArrayBuffer | string) {
      raw.send(typeof data === 'string' ? data : Buffer.from(data))
    },
    close() { raw.close() },
  }
}

/**
 * 用已加载的 werft 模块建工厂；局域网候选由主机网卡地址决定。
 * @param werift - werift 的运行时模块。
 * @returns 供 `RtcDataChannelTransport` 使用的工厂。
 */
export function buildWeriftFactory(werift: WeriftModule): RtcPeerConnectionFactory {
  const hostAddresses: string[] = []
  for (const rows of Object.values(networkInterfaces())) {
    for (const row of rows ?? []) if (!row.internal) hostAddresses.push(row.address)
  }
  return {
    create(configuration: RtcPeerConnectionConfiguration): RtcPeerConnection {
      const raw = new werift.RTCPeerConnection({
        iceServers: configuration.iceServers ?? [],
        iceTransportPolicy: configuration.iceTransportPolicy,
        iceUseIpv4: true,
        iceUseIpv6: hostAddresses.some(address => address.includes(':')),
        iceUseLinkLocalAddress: false,
        ...(hostAddresses.length ? { iceAdditionalHostAddresses: hostAddresses } : {}),
      })
      let onIceCandidate: ((event: { candidate: RtcIceCandidateInit | null }) => void) | null = null
      let onDataChannel: ((event: { channel: RtcDataChannel }) => void) | null = null
      raw.onicecandidate = (event) => {
        if (onIceCandidate === null) return
        onIceCandidate({ candidate: event.candidate ? (event.candidate.toJSON?.() ?? null) : null })
      }
      raw.ondatachannel = (event) => {
        if (onDataChannel === null) return
        onDataChannel({ channel: adaptDataChannel(event.channel) })
      }
      return {
        get connectionState(): string { return raw.connectionState },
        get iceConnectionState(): string { return raw.iceConnectionState },
        get iceGatheringState(): string { return raw.iceGatheringState },
        get signalingState(): string { return raw.signalingState },
        set onconnectionstatechange(value) { raw.onconnectionstatechange = value },
        get onconnectionstatechange() { return raw.onconnectionstatechange },
        set oniceconnectionstatechange(value) { raw.oniceconnectionstatechange = value },
        get oniceconnectionstatechange() { return raw.oniceconnectionstatechange },
        set onicegatheringstatechange(value) { raw.onicegatheringstatechange = value },
        get onicegatheringstatechange() { return raw.onicegatheringstatechange },
        set onicecandidate(value) { onIceCandidate = value },
        get onicecandidate() { return onIceCandidate },
        set ondatachannel(value) { onDataChannel = value },
        get ondatachannel() { return onDataChannel },
        createDataChannel(label: string, options?: RtcDataChannelInit) {
          return adaptDataChannel(raw.createDataChannel(label, { ordered: options?.ordered ?? true }))
        },
        createOffer() { return raw.createOffer() },
        createAnswer() { return raw.createAnswer() },
        setLocalDescription(description) { return raw.setLocalDescription(description).then(() => undefined) },
        setRemoteDescription(description) { return raw.setRemoteDescription(description) },
        addIceCandidate(candidate) { return raw.addIceCandidate(candidate) },
        async getStats(): Promise<RtcStats> {
          const stats = await raw.getStats().catch(() => undefined)
          return (stats ?? {}) as RtcStats
        },
        close() { void raw.close() },
      }
    },
  }
}

/** 惰性加载 werift；桌面运行时已随包安装，缺失时返回 undefined 让上层回退 HTTP 通道。 */
export async function loadWeriftFactory(): Promise<RtcPeerConnectionFactory | undefined> {
  try {
    const werift = (await import('werift')) as unknown as WeriftModule
    return buildWeriftFactory(werift)
  } catch {
    return undefined
  }
}
