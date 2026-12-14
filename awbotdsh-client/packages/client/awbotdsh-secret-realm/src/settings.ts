import { homedir } from 'node:os'
import { join } from 'node:path'

/** DSH 数据目录；与宿主其它插件保持同一约定。 */
export function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/** 本插件数据根目录；升级与卸载不碰它。 */
export function pluginRoot(): string {
  return join(dshHome(), 'awbotdsh-secret-realm')
}

/** 本地存档文件。 */
export function realmDbFile(): string {
  return join(pluginRoot(), 'realm.sqlite')
}

/** 游戏自带内容包目录。 */
export function packsDir(): string {
  return join(pluginRoot(), 'packs')
}

/** 应用中心安装目录；只读取，不写入。 */
export function ecosystemAppsDir(): string {
  return join(dshHome(), 'awbotdsh-ecosystem', 'apps')
}
