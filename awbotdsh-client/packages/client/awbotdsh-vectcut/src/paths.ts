import type { Volatile } from '@deepseek-ai/cordis'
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

let configured: Volatile<string> | undefined

/**
 * 绑定用户配置的存储根；`root` 是 volatile 实时引用，目录设置里修改后下一次读取即生效。
 * @param root - Config 的 `root` 字段。
 */
export function bindRoot(root: Volatile<string> | undefined): void {
  configured = root
}

/**
 * 当前存储根目录：用户配置优先，否则 `$DSH_HOME/awbotdsh-vectcut`。
 * @returns 绝对路径。
 * @throws 当配置的不是本机绝对路径时（网址或相对路径）。
 */
export function rootDir(): string {
  const text = (configured?.get() ?? '').trim()
  if (text === '') return defaultRoot()
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text)) throw new Error('目录只能是本机绝对路径')
  if (!isAbsolute(text)) throw new Error('目录必须是绝对路径')
  return resolve(text)
}
