import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

/** 默认数据根：`$DSH_HOME`，未设置时为 `~/.dsh`；与宿主其它插件同一约定。 */
function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/** 默认根目录：`$DSH_HOME/awbotdsh-vectcut`，项目与草稿都落在这里。 */
export function defaultRoot(): string {
  return join(dshHome(), 'awbotdsh-vectcut')
}

let configured = ''

/**
 * 绑定用户配置的存储根；「创作设置 → 剪辑草稿目录」保存后立即生效，空串回落默认。
 * @param root - 配置的绝对路径，或空串表示用默认目录。
 */
export function bindRoot(root: string): void {
  configured = typeof root === 'string' ? root.trim() : ''
}

/**
 * 当前存储根目录：用户配置优先，否则 `$DSH_HOME/awbotdsh-vectcut`。
 * @returns 绝对路径。
 * @throws 当配置的不是本机绝对路径时（网址或相对路径）。
 */
export function rootDir(): string {
  const text = configured
  if (text === '') return defaultRoot()
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text)) throw new Error('目录只能是本机绝对路径')
  if (!isAbsolute(text)) throw new Error('目录必须是绝对路径')
  return resolve(text)
}
