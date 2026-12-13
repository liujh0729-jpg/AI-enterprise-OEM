import { networkInterfaces } from 'node:os'
import { inspectAddresses } from './network.js'

export function inspectIPv6(routes = null) {
  const addresses = []
  for (const entries of Object.values(networkInterfaces())) for (const item of entries || []) if (item.family === 'IPv6') addresses.push(item.address)
  const report = inspectAddresses(addresses, routes || [])
  return { ...report, usable: routes === null ? null : report.usable, defaultRoute: routes === null ? null : report.defaultRoute, addresses, firewall: 'unknown', portConflict: 'unknown', routeSource: routes === null ? 'host adapter required' : 'adapter' }
}

export function previewRepair(plan, platform = process.platform) {
  if (!plan || !['enable_ipv6', 'prefer_ipv6', 'allow_tcp_port', 'restart_small_world'].includes(plan.action)) throw new Error('unsupported structured action')
  const actions = {
    enable_ipv6: { command: 'netsh interface ipv6 set interface "AWBotDSH" enabled=yes', requiresAdmin: true, rollback: 'netsh interface ipv6 set interface "AWBotDSH" disabled=yes', impact: '启用指定适配器 IPv6；可能短暂中断该适配器网络。' },
    prefer_ipv6: { command: 'netsh interface ipv6 set prefixpolicy ::/0 60 3', requiresAdmin: true, rollback: 'netsh interface ipv6 set prefixpolicy ::/0 50 1', impact: '调整全局 IPv6 默认前缀策略；回滚恢复常见默认值，精确旧值需宿主检查结果。' },
    allow_tcp_port: { command: `netsh advfirewall firewall add rule name="AWBotDSH Small World" dir=in action=allow protocol=TCP localport=${Number(plan.port)}`, requiresAdmin: true, rollback: 'netsh advfirewall firewall delete rule name="AWBotDSH Small World"', impact: `仅允许 TCP ${plan.port} 入站；不会关闭防火墙。` },
    restart_small_world: { command: null, requiresAdmin: false, rollback: '启动小世界服务', impact: '只重启小世界，不重启整个客户端。' },
  }
  if (platform !== 'win32' && plan.action !== 'restart_small_world') throw new Error('该平台修复动作尚未实现；请使用宿主结构化动作适配器')
  if (plan.action === 'allow_tcp_port' && (!Number.isInteger(Number(plan.port)) || Number(plan.port) < 1 || Number(plan.port) > 65535)) throw new Error('invalid port')
  return { action: plan.action, previewOnly: true, confirmationRequired: true, ...actions[plan.action] }
}

export async function applyRepair(plan, adapter, confirmation) {
  const preview = previewRepair(plan)
  if (confirmation !== preview.command && !(plan.action === 'restart_small_world' && confirmation === 'restart_small_world')) throw new Error('explicit confirmation of this exact preview is required')
  if (typeof adapter?.executeStructuredAction !== 'function') throw new Error('宿主结构化动作适配器未接入；未执行任何修复，也未提权')
  const result = await adapter.executeStructuredAction({ action: plan.action, port: plan.port, preview, confirmed: true })
  if (!result?.ok) {
    const rollback = await adapter.executeStructuredAction({ action: 'rollback', target: plan.action, confirmed: true }).catch(() => null)
    throw new Error(`${result?.message || 'structured repair failed'}; automatic rollback ${rollback?.ok ? 'succeeded' : 'failed or unavailable'}`)
  }
  return { ok: true, action: plan.action, hostExecuted: true, rollback: preview.rollback }
}

export async function rollbackRepair(record, adapter, confirmation) {
  if (!record?.action || confirmation !== 'ROLLBACK') throw new Error('explicit rollback confirmation required')
  if (typeof adapter?.executeStructuredAction !== 'function') throw new Error('宿主结构化动作适配器未接入')
  const result = await adapter.executeStructuredAction({ action: 'rollback', target: record.action, confirmed: true })
  if (!result?.ok) throw new Error(result?.message || 'rollback failed')
  return { ok: true, action: record.action, hostExecuted: true }
}
