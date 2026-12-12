import { existsSync } from 'node:fs'
import { cp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import type { EditorTarget, InstalledDraft, VectCutProfile } from './vectcut-types.js'

interface EditorDefinition {
  readonly id: 'jianying' | 'capcut'
  readonly name: string
  readonly paths: readonly string[]
}

function editorDefinitions(): EditorDefinition[] {
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    return [
      {
        id: 'jianying',
        name: '剪映专业版',
        paths: [join(local, 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft')],
      },
      {
        id: 'capcut',
        name: 'CapCut',
        paths: [join(local, 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft')],
      },
    ]
  }
  if (process.platform === 'darwin') {
    return [
      {
        id: 'jianying',
        name: '剪映专业版',
        paths: [join(homedir(), 'Library', 'Containers', 'com.lemon.lvpro', 'Data', 'Documents', 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft')],
      },
      {
        id: 'capcut',
        name: 'CapCut',
        paths: [join(homedir(), 'Movies', 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft')],
      },
    ]
  }
  return []
}

export function editorTargets(): EditorTarget[] {
  return editorDefinitions().flatMap((definition) => {
    const draftDir = definition.paths.find(path => existsSync(path))
    return draftDir === undefined ? [] : [{
      id: definition.id,
      name: definition.name,
      draftDir,
      profiles: definition.id === 'capcut' ? ['capcut_legacy'] : ['jianying_pro_10', 'jianying_legacy'],
      exists: true,
    }]
  })
}

async function rewritePaths(directory: string, sourceRoot: string, destinationRoot: string): Promise<void> {
  const escapedSource = JSON.stringify(sourceRoot).slice(1, -1)
  const escapedDestination = JSON.stringify(destinationRoot).slice(1, -1)
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      await rewritePaths(path, sourceRoot, destinationRoot)
      continue
    }
    if (!/\.(?:json|tmp|bak)$/i.test(entry.name)) continue
    const text = await readFile(path, 'utf8')
    if (!text.includes(escapedSource)) continue
    await writeFile(path, text.split(escapedSource).join(escapedDestination), 'utf8')
  }
}

export interface InstallOptions {
  readonly editor?: 'auto' | 'jianying' | 'capcut' | undefined
  readonly overwrite?: boolean | undefined
  readonly profile?: VectCutProfile | undefined
}

export async function installSavedDraft(sourceDraftDir: string, options: InstallOptions = {}): Promise<InstalledDraft> {
  const raw = (sourceDraftDir || '').trim()
  if (!raw) throw new Error('请提供已保存草稿的绝对路径')
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw)) throw new Error('草稿目录必须是本机绝对路径')
  if (!isAbsolute(raw)) throw new Error('草稿目录必须是绝对路径')
  const source = resolve(raw)
  const info = await stat(source).catch(() => undefined)
  if (info === undefined || !info.isDirectory()) throw new Error('待安装草稿目录不存在')
  const targets = editorTargets()
  if (targets.length === 0) {
    throw new Error('没有找到本机剪映/CapCut 草稿目录；请先安装并启动一次剪映或 CapCut，或使用 save_draft 的 outputDir 指定位置')
  }
  const requested = options.editor ?? 'auto'
  const requestedProfile = options.profile
  const compatible = requestedProfile === undefined ? targets : targets.filter(item => item.profiles.includes(requestedProfile))
  const target = requested === 'auto' ? compatible[0] : compatible.find(item => item.id === requested)
  if (target === undefined) throw new Error(`没有找到兼容当前草稿格式的 ${requested === 'jianying' ? '剪映' : requested === 'capcut' ? 'CapCut' : '剪映/CapCut'} 草稿目录`)
  const name = basename(source)
  const destination = join(target.draftDir, name)
  if (existsSync(destination)) {
    if (options.overwrite !== true) throw new Error(`本地编辑器里已有同名草稿 ${name}；需要覆盖时显式设置 overwrite`)
    await rm(destination, { recursive: true, force: true })
  }
  await cp(source, destination, { recursive: true })
  await rewritePaths(destination, source, destination)
  return { editor: target, draftDir: destination, name }
}
