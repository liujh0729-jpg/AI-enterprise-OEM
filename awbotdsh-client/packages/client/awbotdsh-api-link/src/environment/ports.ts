import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runCommand, type CommandRunner } from './probe.js'

export interface PortRuntimeState {
  kind: 'backend' | 'renderer'
  port: number
  url: string
  pid: number | null
  updatedAt: string
}

export interface PortUsage {
  port: number
  address: string
  pid: number | null
  process: string
  role: string
}

export interface PreferredPort {
  id: 'hyperframes' | 'chrome-cdp'
  port: number
  inUse: boolean
  process?: string
  role?: string
}

export interface PortReport {
  checkedAt: string
  ports: PortUsage[]
  preferred: PreferredPort[]
  runtime: PortRuntimeState[]
}

const PREFERRED = [
  { id: 'hyperframes' as const, port: 9847 },
  { id: 'chrome-cdp' as const, port: 9222 },
]

/** Parse Windows `netstat -ano -p tcp` LISTENING rows. */
export function parseNetstat(stdout: string): Array<{ port: number; address: string; pid: number | null }> {
  const rows: Array<{ port: number; address: string; pid: number | null }> = []
  for (const line of stdout.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 5 || parts[0]?.toUpperCase() !== 'TCP') continue
    if (!/^LISTEN/i.test(parts[3] || '')) continue
    const address = parts[1] || ''
    const index = address.lastIndexOf(':')
    const port = Number(address.slice(index + 1))
    const pid = Number(parts[parts.length - 1])
    if (!Number.isInteger(port) || port <= 0) continue
    rows.push({ port, address, pid: Number.isInteger(pid) && pid > 0 ? pid : null })
  }
  return rows
}

/** Parse `tasklist /FO CSV /NH` output into a PID -> image-name map. */
export function parseTasklist(stdout: string): Map<number, string> {
  const names = new Map<number, string>()
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^"([^"]*)","(\d+)"/.exec(line.trim())
    if (match) names.set(Number(match[2]), match[1] || '')
  }
  return names
}

/** Parse `lsof -nP -iTCP -sTCP:LISTEN` output. */
export function parseLsof(stdout: string): Array<{ port: number; address: string; pid: number | null; process: string }> {
  const rows: Array<{ port: number; address: string; pid: number | null; process: string }> = []
  for (const line of stdout.split(/\r?\n/).slice(1)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 9) continue
    const name = [...parts].reverse().find(part => /:\d+$/.test(part)) || ''
    const index = name.lastIndexOf(':')
    const port = Number(name.slice(index + 1))
    const pid = Number(parts[1])
    if (!Number.isInteger(port) || port <= 0) continue
    rows.push({ port, address: name.slice(0, index), pid: Number.isInteger(pid) && pid > 0 ? pid : null, process: parts[0] || '' })
  }
  return rows
}

async function collect(
  run: CommandRunner,
  platform: NodeJS.Platform,
): Promise<Array<{ port: number; address: string; pid: number | null; process: string }>> {
  if (platform === 'win32') {
    const [netstat, tasklist] = await Promise.all([
      run('netstat', ['-ano', '-p', 'tcp'], { timeoutMs: 8000 }),
      run('tasklist', ['/FO', 'CSV', '/NH'], { timeoutMs: 8000 }),
    ])
    if (!netstat.ok) throw new Error(netstat.error || 'netstat 失败')
    const names = tasklist.ok ? parseTasklist(tasklist.stdout) : new Map<number, string>()
    return parseNetstat(netstat.stdout).map(row => ({ ...row, process: row.pid === null ? '' : names.get(row.pid) || '' }))
  }
  const lsof = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], { timeoutMs: 8000 })
  if (lsof.ok) return parseLsof(lsof.stdout)
  const ss = await run('ss', ['-ltnp'], { timeoutMs: 8000 })
  if (!ss.ok) throw new Error(lsof.error || ss.error || '无法枚举监听端口')
  const rows: Array<{ port: number; address: string; pid: number | null; process: string }> = []
  for (const line of ss.stdout.split(/\r?\n/).slice(1)) {
    const parts = line.trim().split(/\s+/)
    const local = parts[3] || ''
    const index = local.lastIndexOf(':')
    const port = Number(local.slice(index + 1))
    if (!Number.isInteger(port) || port <= 0) continue
    const owner = /users:\(\("([^"]+)",pid=(\d+)/.exec(line)
    rows.push({ port, address: local.slice(0, index), pid: owner ? Number(owner[2]) : null, process: owner?.[1] || '' })
  }
  return rows
}

export async function readRuntimePorts(dshHome: string): Promise<PortRuntimeState[]> {
  const states: PortRuntimeState[] = []
  for (const kind of ['backend', 'renderer'] as const) {
    try {
      const raw = JSON.parse(await readFile(join(dshHome, 'awbotdsh-media', 'ports', `${kind}.json`), 'utf8')) as PortRuntimeState | null
      if (raw && raw.kind === kind && Number.isInteger(raw.port) && raw.port > 0) states.push(raw)
    } catch {
      // 未启动过的插件没有端口状态文件
    }
  }
  return states
}

export async function listPorts(
  dshHome: string,
  run: CommandRunner = runCommand,
  platform: NodeJS.Platform = process.platform,
): Promise<PortReport> {
  const runtime = await readRuntimePorts(dshHome)
  const rows = await collect(run, platform)
  const merged = new Map<string, PortUsage>()
  for (const row of rows) {
    const kind = runtime.find(state => state.port === row.port)?.kind
    const role = kind === 'renderer' ? 'hyperframes' : 'other'
    const key = `${row.address}:${row.port}:${row.pid ?? 0}`
    if (!merged.has(key)) merged.set(key, { ...row, role })
  }
  const ports = [...merged.values()].sort((left, right) => left.port - right.port || left.address.localeCompare(right.address))
  const preferred = PREFERRED.map((entry) => {
    const hit = ports.find(row => row.port === entry.port)
    return {
      ...entry,
      inUse: Boolean(hit),
      ...(hit ? { process: hit.process, role: hit.role } : {}),
    }
  })
  return { checkedAt: new Date().toISOString(), ports, preferred, runtime }
}
