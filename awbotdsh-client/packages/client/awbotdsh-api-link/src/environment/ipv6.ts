import { execFile } from 'node:child_process'
import { promises as dns } from 'node:dns'
import { mkdir, writeFile } from 'node:fs/promises'
import { networkInterfaces as osNetworkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { join } from 'node:path'
import { dshHome } from './probe.js'
import type { BilingualText, Ipv6Check, Ipv6EnableOutcome, Ipv6Gate, Ipv6InterfaceReport, Ipv6Step } from './types.js'
import { strOf } from '../core/json.js'


const DNS_PROBE_HOST = 'ipv6.icanhazip.com'
const OUTBOUND_PROBE_URL = 'https://ipv6.icanhazip.com'

interface CommandReply {
  ok: boolean
  stdout: string
  stderr: string
}

export interface Ipv6ScanOptions {
  platform?: NodeJS.Platform
  run?: (command: string, args: string[], timeoutMs?: number) => Promise<CommandReply>
  interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>
  resolve6?: (host: string) => Promise<string[]>
  fetchText?: (url: string, timeoutMs: number) => Promise<string>
}

function text(zh: string, en: string): BilingualText {
  return { zh, en }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function execReply(command: string, args: string[], timeoutMs = 8000): Promise<CommandReply> {
  return new Promise((resolve) => {
    execFile(command, args, {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    }, (error, stdout, stderr) => {
      resolve({ ok: error === null, stdout: strOf(stdout), stderr: strOf(stderr) })
    })
  })
}

async function resolve6WithTimeout(host: string, timeoutMs = 3000): Promise<string[]> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      dns.resolve6(host),
      new Promise<string[]>((_resolve, reject) => {
        timer = setTimeout(() => { reject(new Error('AAAA 查询超时')) }, timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function fetchText(url: string, timeoutMs = 4000): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return (await response.text()).trim()
}

/** Global unicast is 2000::/3; link-local, ULA, loopback, multicast and v4-mapped are not. */
export function isGlobalIpv6(address: string): boolean {
  const value = strOf(address).toLowerCase().split('%')[0] || ''
  if (!value.includes(':')) return false
  if (value === '::1' || value === '::') return false
  if (/^fe[89ab][0-9a-f]:/.test(value)) return false
  if (/^f[cd][0-9a-f]{2}:/.test(value)) return false
  if (/^ff/.test(value)) return false
  if (/^::ffff:/.test(value)) return false
  return /^[23][0-9a-f]{3}:/.test(value)
}

export function collectIpv6Interfaces(source: NodeJS.Dict<NetworkInterfaceInfo[]>): Ipv6InterfaceReport[] {
  const rows: Ipv6InterfaceReport[] = []
  for (const [name, infos] of Object.entries(source)) {
    for (const info of infos ?? []) {
      const family = strOf((info as { family?: unknown }).family)
      if (family !== 'IPv6' && family !== '6') continue
      const address = strOf(info.address)
      const scopeid = (info as { scopeid?: unknown }).scopeid
      rows.push({
        name,
        address,
        cidr: strOf((info as { cidr?: unknown }).cidr),
        ...(typeof scopeid === 'number' ? { scopeid } : {}),
        internal: info.internal,
        global: isGlobalIpv6(address),
      })
    }
  }
  return rows
}

function preferredOf(addresses: string[]): string | null {
  return addresses.find(address => !/^2001:db8:/i.test(address)) ?? addresses[0] ?? null
}

function disabledValue(raw: string): string {
  const match = /DisabledComponents\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)/i.exec(raw)
  return match?.[1] ?? ''
}

function isZeroDisabled(value: string): boolean {
  if (!value) return true
  const normalized = value.toLowerCase()
  return normalized === '0' || /^0x0+$/.test(normalized)
}

function stepsFor(platform: NodeJS.Platform, input: {
  stackEnabled: boolean | null
  hasGlobal: boolean
  defaultRoute: boolean | null
  dnsOk: boolean | null
  outboundOk: boolean | null
}): Ipv6Step[] {
  const steps: Ipv6Step[] = []
  if (platform === 'win32') {
    steps.push({
      id: 'windows-registry',
      title: text('开启系统 IPv6 组件', 'Enable the Windows IPv6 stack'),
      detail: text('把 Tcpip6 的 DisabledComponents 重置为 0，恢复 IPv6 协议栈。', 'Reset Tcpip6 DisabledComponents to 0 to restore the IPv6 stack.'),
      command: 'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip6\\Parameters" /v DisabledComponents /t REG_DWORD /d 0 /f',
      requiresAdmin: true,
    })
    steps.push({
      id: 'windows-binding',
      title: text('启用网卡 IPv6 绑定', 'Enable the IPv6 adapter binding'),
      detail: text('为所有物理网卡启用 ms_tcpip6 绑定。', 'Enable the ms_tcpip6 binding on every physical adapter.'),
      command: 'Get-NetAdapter -Physical | ForEach-Object { Enable-NetAdapterBinding -Name $_.Name -ComponentID ms_tcpip6 -ErrorAction SilentlyContinue }',
      requiresAdmin: true,
    })
    steps.push({
      id: 'flush-dns',
      title: text('刷新 DNS 缓存', 'Flush the DNS cache'),
      detail: text('清空旧的 AAAA 解析结果后重新检测。', 'Clear cached AAAA answers before rescanning.'),
      command: 'ipconfig /flushdns',
    })
  } else if (platform === 'darwin') {
    steps.push({
      id: 'macos-v6',
      title: text('开启网络服务的 IPv6', 'Enable IPv6 for the network service'),
      detail: text('对当前网络服务执行 networksetup -setv6automatic。', 'Run networksetup -setv6automatic for the active network service.'),
      command: 'sudo networksetup -setv6automatic "Wi-Fi"',
      requiresAdmin: true,
    })
  } else {
    steps.push({
      id: 'linux-v6',
      title: text('开启内核 IPv6', 'Enable kernel IPv6'),
      detail: text('把 sysctl 的 disable_ipv6 置 0，并确认网卡接受路由通告。', 'Set sysctl disable_ipv6 to 0 and confirm the interface accepts router advertisements.'),
      command: 'sudo sysctl -w net.ipv6.conf.all.disable_ipv6=0 && sudo sysctl -w net.ipv6.conf.default.disable_ipv6=0',
      requiresAdmin: true,
    })
  }
  if (!input.hasGlobal) {
    steps.push({
      id: 'router',
      title: text('确认路由器下发 IPv6 前缀', 'Confirm the router advertises an IPv6 prefix'),
      detail: text('在路由器开启 IPv6（DHCPv6/路由通告）；仍无地址时联系运营商确认线路支持 IPv6。', 'Enable IPv6 (DHCPv6/router advertisement) on the router; contact the ISP when an address still does not appear.'),
    })
  }
  if (input.defaultRoute === false) {
    steps.push({
      id: 'route',
      title: text('检查 IPv6 默认路由', 'Check the IPv6 default route'),
      detail: text('确认网卡已收到 ::/0 路由；可断开并重新连接网络或重启路由器。', 'Confirm the adapter receives a ::/0 route; reconnect the network or restart the router.'),
    })
  }
  if (input.dnsOk === false) {
    steps.push({
      id: 'dns',
      title: text('检查 DNS 的 AAAA 解析', 'Check AAAA resolution'),
      detail: text('把 DNS 改为运营商或公共 IPv6 DNS 后再检测。', 'Switch to an ISP or public IPv6-capable DNS server and rescan.'),
    })
  }
  if (input.outboundOk === false && input.hasGlobal) {
    steps.push({
      id: 'firewall',
      title: text('检查防火墙与代理', 'Check firewall and proxy'),
      detail: text('确认防火墙、代理或 VPN 没有拦截 IPv6 出站。', 'Confirm the firewall, proxy or VPN does not block IPv6 egress.'),
    })
  }
  steps.push({
    id: 'reconnect',
    title: text('重新连接网络', 'Reconnect the network'),
    detail: text('修改后断开并重新连接网络（必要时重启客户端）再检测。', 'Disconnect and reconnect the network (restart the client when needed) before rescanning.'),
  })
  return steps
}

export async function scanIpv6(options: Ipv6ScanOptions = {}): Promise<Ipv6Check> {
  const platform = options.platform ?? process.platform
  const run = options.run ?? execReply
  const interfaces = options.interfaces ?? osNetworkInterfaces
  const resolve6 = options.resolve6 ?? (host => resolve6WithTimeout(host))
  const fetchView = options.fetchText ?? fetchText

  const rows = collectIpv6Interfaces(interfaces())
  const globalAddresses = rows.filter(row => row.global && !row.internal).map(row => row.address)
  let stackEnabled: boolean | null = null
  let disabledComponents = ''
  let defaultRoute: boolean | null = null

  if (platform === 'win32') {
    const [registry, listed, route] = await Promise.all([
      run('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip6\\Parameters', '/v', 'DisabledComponents'], 6000),
      run('netsh', ['interface', 'ipv6', 'show', 'interfaces'], 8000),
      run('netsh', ['interface', 'ipv6', 'show', 'route'], 8000),
    ])
    if (registry.ok) disabledComponents = disabledValue(registry.stdout)
    if (listed.ok) {
      const rowsListed = listed.stdout.split(/\r?\n/).filter(line => /^\s*\d+\s+\d+\s+\d+/.test(line))
      stackEnabled = rowsListed.length > 0
    }
    if (disabledComponents && !isZeroDisabled(disabledComponents)) stackEnabled = false
    if (route.ok) defaultRoute = /(^|\s)::\/0(\s|$)/m.test(route.stdout)
  }

  const dnsProbe = { ok: null as boolean | null, addresses: [] as string[], error: '' }
  try {
    const addresses = await resolve6(DNS_PROBE_HOST)
    dnsProbe.ok = addresses.length > 0
    dnsProbe.addresses = addresses
  } catch (error) {
    dnsProbe.ok = false
    dnsProbe.error = messageOf(error)
  }

  const outbound = { ok: null as boolean | null, address: '', error: '' }
  try {
    const value = await fetchView(OUTBOUND_PROBE_URL, 4000)
    if (value.includes(':') && /^[0-9a-f:.]+$/i.test(value)) {
      outbound.ok = true
      outbound.address = value
    } else {
      outbound.ok = false
      outbound.error = '返回内容不是 IPv6 地址'
    }
  } catch (error) {
    outbound.ok = false
    outbound.error = messageOf(error)
  }

  const hasGlobal = globalAddresses.length > 0
  let overall: Ipv6Check['overall']
  if (stackEnabled === false) overall = 'warn'
  else if (!hasGlobal) overall = 'info'
  else if (defaultRoute === false || ! outbound.ok) overall = 'warn'
  else overall = 'ok'
  const summary: BilingualText = overall === 'ok'
    ? text('IPv6 已就绪：可获取全局地址并通过 IPv6 出站。', 'IPv6 is ready: a global address is present and IPv6 egress works.')
    : overall === 'warn'
      ? text('IPv6 需要处理：本机已启用但地址、路由或出口不完整。', 'IPv6 needs attention: the stack is on but address, route or egress is incomplete.')
      : text('未检测到可用的全局 IPv6 地址。', 'No usable global IPv6 address was detected.')

  return {
    checkedAt: new Date().toISOString(),
    platform,
    stackEnabled,
    disabledComponents,
    interfaces: rows,
    globalAddresses,
    preferredAddress: preferredOf(globalAddresses),
    defaultRoute,
    dns: dnsProbe,
    outbound,
    overall,
    summary,
    steps: stepsFor(platform, {
      stackEnabled,
      hasGlobal,
      defaultRoute,
      dnsOk: dnsProbe.ok,
      outboundOk: outbound.ok,
    }),
    canAutoEnable: platform === 'win32',
  }
}

/** Collapse a full check into the shared readiness gate other plugins consume. */
export function gateOfIpv6(check: Ipv6Check): Ipv6Gate {
  const ready = check.stackEnabled !== false && check.globalAddresses.length > 0 && check.defaultRoute !== false
  const reason: Ipv6Gate['reason'] = ready
    ? 'ready'
    : check.stackEnabled === false
      ? 'stack-disabled'
      : check.globalAddresses.length === 0
        ? 'no-global-address'
        : check.defaultRoute === false
          ? 'no-default-route'
          : 'unknown'
  const message: BilingualText = ready
    ? text('IPv6 已就绪，可以进行共享数据与小世界联网。', 'IPv6 is ready for shared data and Small World networking.')
    : reason === 'stack-disabled'
      ? text('本机 IPv6 协议栈未启用，需先开通。', 'The local IPv6 stack is disabled; enable it first.')
      : reason === 'no-global-address'
        ? text('未获取到全局 IPv6 地址，需先开通 IPv6。', 'No global IPv6 address is available; enable IPv6 first.')
        : reason === 'no-default-route'
          ? text('缺少 IPv6 默认路由，需先修复网络再使用。', 'The IPv6 default route is missing; repair the network first.')
          : text('无法确认 IPv6 状态，请先在环境监测里诊断。', 'IPv6 readiness is unknown; diagnose it in Environment check first.')
  return {
    ready,
    reason,
    message,
    steps: check.steps,
    checkedAt: check.checkedAt,
    preferredAddress: check.preferredAddress,
    globalAddresses: check.globalAddresses,
    canAutoEnable: check.canAutoEnable,
  }
}

const ENABLE_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  'reg add "HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip6\\Parameters" /v DisabledComponents /t REG_DWORD /d 0 /f | Out-Null',
  'Get-NetAdapter -Physical | ForEach-Object { Enable-NetAdapterBinding -Name $_.Name -ComponentID ms_tcpip6 -ErrorAction SilentlyContinue }',
  'ipconfig /flushdns | Out-Null',
  'exit 0',
  '',
].join('\r\n')

async function isElevated(run: NonNullable<Ipv6ScanOptions['run']>): Promise<boolean> {
  const who = await run('whoami', ['/groups'], 5000)
  if (who.ok) return /S-1-16-12288|S-1-16-16384/.test(who.stdout)
  const session = await run('net', ['session'], 5000)
  return session.ok
}

/**
 * Enable IPv6 on this machine. Windows writes a fixed script under the plugin
 * data directory and runs it; without administrator rights it launches an
 * elevated PowerShell and waits for the UAC prompt. Other platforms return
 * manual steps because the Host has no sanctioned sudo channel.
 * @param options - Injectable platform and command runner; defaults to the host.
 * @returns Whether the platform script ran, whether elevation was requested, and the steps shown to the user.
 */
export async function enableIpv6(options: Ipv6ScanOptions = {}): Promise<Ipv6EnableOutcome> {
  const platform = options.platform ?? process.platform
  const run = options.run ?? execReply
  const steps = stepsFor(platform, { stackEnabled: null, hasGlobal: false, defaultRoute: null, dnsOk: null, outboundOk: null })
  if (platform !== 'win32') {
    return {
      ok: false,
      platform,
      elevated: false,
      canceled: false,
      applied: false,
      message: text('当前平台不提供自动开通，请按下列步骤手动配置 IPv6。', 'Automatic enablement is not offered on this platform; follow the steps below.'),
      steps,
    }
  }

  let elevated = false
  if (!(await isElevated(run))) {
    elevated = true
    const directory = join(dshHome(), 'awbotdsh-link')
    const script = join(directory, 'ipv6-enable.ps1')
    await mkdir(directory, { recursive: true })
    await writeFile(script, ENABLE_SCRIPT, 'utf8')
    const escaped = script.replace(/'/g, "''")
    const command = [
      '$p = Start-Process -FilePath \'powershell.exe\'',
      `-ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','${escaped}')`,
      '-Verb RunAs -Wait -PassThru;',
      'exit $p.ExitCode',
    ].join(' ')
    const result = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], 180_000)
    const canceled = !result.ok && /1223|cancel|canceled|cancelled|取消/i.test(`${result.stderr} ${result.stdout}`)
    return {
      ok: result.ok,
      platform,
      elevated,
      canceled,
      applied: result.ok,
      message: canceled
        ? text('用户取消了 UAC 提权，没有修改系统设置。', 'The user canceled the UAC prompt; nothing was changed.')
        : result.ok
          ? text('已通过提权窗口执行 IPv6 开通脚本，请重新检测。', 'The elevated IPv6 enablement script ran; rescan to verify.')
          : text(`提权执行失败：${result.stderr || result.stdout || '未知错误'}`, `Elevated execution failed: ${result.stderr || result.stdout || 'unknown error'}`),
      steps,
    }
  }

  const applied = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ENABLE_SCRIPT.replace(/\r\n/g, '; ')], 180_000)
  return {
    ok: applied.ok,
    platform,
    elevated,
    canceled: false,
    applied: applied.ok,
    message: applied.ok
      ? text('已在本机执行 IPv6 开通脚本，请重新检测。', 'The IPv6 enablement script ran; rescan to verify.')
      : text(`开通失败：${applied.stderr || applied.stdout || '未知错误'}`, `Enablement failed: ${applied.stderr || applied.stdout || 'unknown error'}`),
    steps,
  }
}
