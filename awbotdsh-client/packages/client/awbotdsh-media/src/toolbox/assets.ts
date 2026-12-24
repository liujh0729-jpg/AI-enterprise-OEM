import { createWriteStream } from 'node:fs'
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, relative } from 'node:path'
import type { IncomingMessage } from 'node:http'
import { formatUploadLimit } from '../assets/files.js'
import { projectDir } from '../store.js'

const UPLOAD_DIR = 'toolbox/uploads'
const ASSET_DIR = 'toolbox/assets'

/** Panel URL for a project-relative toolbox file. */
export function assetUrl(projectId: string, relativePath: string): string {
  const clean = relativePath.split('\\').join('/')
  return `/drama-media/${encodeURIComponent(projectId)}/${clean}`
}

function safeName(raw: string): string {
  const base = (raw || '').trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/\s+/g, '-')
  const ext = extname(base).slice(0, 12)
  const stem = (ext ? base.slice(0, -ext.length) : base).slice(0, 80) || 'upload'
  return `${Date.now().toString(36)}-${stem}${ext}`
}

/** Directory holding uploaded source media for one project. */
export function uploadDir(workspaceDir: string, projectId: string): string {
  return join(projectDir(workspaceDir, projectId), UPLOAD_DIR)
}

/** Directory holding generated toolbox artifacts for one project. */
export function assetDir(workspaceDir: string, projectId: string): string {
  return join(projectDir(workspaceDir, projectId), ASSET_DIR)
}

/** Project-relative path for a toolbox artifact name. */
export function assetRelative(name: string, kind: 'uploads' | 'assets'): string {
  return `toolbox/${kind}/${name}`
}

/**
 * Stream one upload body to the project's toolbox upload directory.
 * @throws when the body exceeds `maxBytes` or the destination is not writable.
 */
export async function saveUpload(
  req: IncomingMessage,
  workspaceDir: string,
  projectId: string,
  rawName: string,
  maxBytes: number,
): Promise<{ relative: string; url: string; name: string; bytes: number; absolutePath: string }> {
  const name = safeName(rawName)
  const dir = uploadDir(workspaceDir, projectId)
  await mkdir(dir, { recursive: true })
  const target = join(dir, name)
  const out = createWriteStream(target)
  let bytes = 0
  try {
    for await (const chunk of req) {
      const piece: Buffer = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array)
      bytes += piece.byteLength
      if (bytes > maxBytes) throw new Error(`上传文件超过 ${formatUploadLimit(maxBytes)}`)
      if (!out.write(piece)) await new Promise<void>(resolve => out.once('drain', resolve))
    }
  } catch (error) {
    out.destroy()
    throw error
  } finally {
    await new Promise<void>(resolve => out.end(resolve))
  }
  const relativePath = relative(projectDir(workspaceDir, projectId), target).split('\\').join('/')
  return { relative: relativePath, url: assetUrl(projectId, relativePath), name, bytes, absolutePath: target }
}

/** Copy one local file into the project's toolbox upload directory for Agent calls. */
export async function importLocalFile(
  workspaceDir: string,
  projectId: string,
  localPath: string,
): Promise<{ relative: string; url: string; name: string; bytes: number }> {
  const info = await stat(localPath)
  if (!info.isFile()) throw new Error(`不是文件：${localPath}`)
  const dir = uploadDir(workspaceDir, projectId)
  await mkdir(dir, { recursive: true })
  const name = safeName(basename(localPath))
  const target = join(dir, name)
  await copyFile(localPath, target)
  const relativePath = relative(projectDir(workspaceDir, projectId), target).split('\\').join('/')
  return { relative: relativePath, url: assetUrl(projectId, relativePath), name: basename(localPath), bytes: info.size }
}

/** Save an in-memory artifact under the project toolbox asset directory. */
export async function saveAssetBytes(
  workspaceDir: string,
  projectId: string,
  name: string,
  bytes: Uint8Array,
): Promise<{ relative: string; url: string; path: string }> {
  const dir = assetDir(workspaceDir, projectId)
  await mkdir(dir, { recursive: true })
  const target = join(dir, safeName(name))
  await writeFile(target, bytes)
  const relativePath = relative(projectDir(workspaceDir, projectId), target).split('\\').join('/')
  return { relative: relativePath, url: assetUrl(projectId, relativePath), path: target }
}

/** Preserve one fixed-name artifact so later tool stages can find it again. */
export async function saveNamedAssetBytes(
  workspaceDir: string,
  projectId: string,
  name: string,
  bytes: Uint8Array,
): Promise<{ relative: string; url: string; path: string }> {
  const clean = basename((name || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')).trim()
  if (!clean) throw new Error('固定素材名不能为空')
  const dir = assetDir(workspaceDir, projectId)
  await mkdir(dir, { recursive: true })
  const target = join(dir, clean)
  await writeFile(target, bytes)
  const relativePath = relative(projectDir(workspaceDir, projectId), target).split('\\').join('/')
  return { relative: relativePath, url: assetUrl(projectId, relativePath), path: target }
}

/** Absolute path of a downloaded artifact inside the project asset directory. */
export async function newAssetPath(
  workspaceDir: string,
  projectId: string,
  name: string,
): Promise<{ relative: string; url: string; path: string }> {
  const dir = assetDir(workspaceDir, projectId)
  await mkdir(dir, { recursive: true })
  const target = join(dir, safeName(name))
  const relativePath = relative(projectDir(workspaceDir, projectId), target).split('\\').join('/')
  return { relative: relativePath, url: assetUrl(projectId, relativePath), path: target }
}

