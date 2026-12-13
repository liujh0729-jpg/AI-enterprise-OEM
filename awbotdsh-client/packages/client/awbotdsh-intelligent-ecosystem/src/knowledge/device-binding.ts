/**
 * 设备绑定的只读视图：统一从 awbotdsh-link 的配对档案读取平台地址与会话令牌。
 *
 * 知识中心、线上知识库与云端多维表格共用同一凭据，
 * 不再各自保存账号密码或平台令牌。
 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { record, strOf } from './narrow.js'

export interface DeviceBinding {
  baseUrl: string
  /** 平台用户会话令牌；调后端接口时作为 Bearer。 */
  userToken: string
  username: string
  siteName: string
  /** 主机配对令牌；只代表本机已配对，不代表用户已登录。 */
  hostToken: string
}

const EMPTY: DeviceBinding = { baseUrl: '', userToken: '', username: '', siteName: '', hostToken: '' }

function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function linkFile(): string {
  return join(dshHome(), 'awbotdsh-link', 'link.json')
}

/**
 * 读 link.json 的当前绑定。顶层字段是 active 服务器档案的投影；
 * 旧档案缺少顶层字段时回退到 servers[active]。
 */
export async function readDeviceBinding(): Promise<DeviceBinding> {
  let raw: Record<string, unknown> = {}
  try {
    raw = record(JSON.parse(await readFile(linkFile(), 'utf8')))
  } catch {
    return EMPTY
  }
  const servers = record(raw.servers)
  const active = strOf(raw.active) || strOf(raw.baseUrl)
  const row = active ? record(servers[active]) : {}
  const pick = (key: keyof DeviceBinding): string => strOf(raw[key]) || strOf(row[key])
  const baseUrl = pick('baseUrl').replace(/\/+$/, '')
  if (!baseUrl) return EMPTY
  return {
    baseUrl,
    userToken: pick('userToken'),
    username: pick('username'),
    siteName: pick('siteName'),
    hostToken: pick('hostToken') || strOf(raw.token) || strOf(row.token),
  }
}

/** 已完成设备绑定且用户已登录平台。 */
export function isBound(binding: DeviceBinding): boolean {
  return Boolean(binding.baseUrl && binding.userToken)
}
