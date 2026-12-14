/**
 * "Recent project images" shortcut for the editor's asset section.
 *
 * Listing reuses the existing project-assets endpoints. The only state this
 * module owns is which project the user opened last, kept in localStorage so
 * reopening the editor lands on the same library; storage failures are
 * best-effort and never block editing.
 */

import type { ProjectAssetImage } from './project-assets.js'

/** How many thumbnails the quick entry shows. */
export const RECENT_ASSET_LIMIT = 8

/** localStorage key remembering the last project opened in the editor. */
export const RECENT_PROJECT_KEY = 'awbotdsh.image-editor.recent-project'

/**
 * Take the newest images from the parsed asset list.
 * `/api/drama/assets` returns the library newest-first (upsert prepends), ahead
 * of the media rows, so the head of the list is the most recent upload.
 * @param rows - images parsed from the project asset response.
 * @param limit - maximum thumbnails; non-positive returns none.
 */
export function recentAssetImages(
  rows: readonly ProjectAssetImage[],
  limit = RECENT_ASSET_LIMIT,
): ProjectAssetImage[] {
  if (limit <= 0) return []
  return rows.slice(0, limit)
}

/** Minimal storage surface so tests can pass a map instead of localStorage. */
export interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface RecentProjectStore {
  /** Last project id, or an empty string when nothing was remembered. */
  read(): string
  /** Remember a project id; empty ids and storage failures are ignored. */
  write(projectId: string): void
}

/**
 * Create the last-project store.
 * @param storage - explicit storage for tests; omit to use window.localStorage
 *   when the browser exposes it (private mode and SSR read as empty).
 */
export function recentProjectStore(storage?: KeyValueStorage | null): RecentProjectStore {
  const resolve = (): KeyValueStorage | null => {
    if (storage !== undefined) return storage
    try {
      return typeof window !== 'undefined' ? window.localStorage : null
    } catch {
      return null
    }
  }
  return {
    read: () => {
      try {
        return (resolve()?.getItem(RECENT_PROJECT_KEY) ?? '').trim()
      } catch {
        return ''
      }
    },
    write: (projectId: string) => {
      const value = projectId.trim()
      if (!value) return
      try {
        resolve()?.setItem(RECENT_PROJECT_KEY, value)
      } catch {
        // Quota or disabled storage: remembering is a convenience, not a requirement.
      }
    },
  }
}

/** What the quick-entry block should show. */
export interface RecentAssetsState {
  readonly kind: 'no-project' | 'loading' | 'error' | 'empty' | 'ready'
  readonly zh: string
  readonly en: string
}

/**
 * Pick the message for the recent-images block.
 * @param input - current project, loading flag, last fetch error and image count.
 */
export function recentAssetsState(input: {
  projectId: string
  loading: boolean
  error: string
  count: number
}): RecentAssetsState {
  const error = input.error.trim()
  if (!input.projectId.trim()) {
    return { kind: 'no-project', zh: '选择项目后显示最近图片', en: 'Choose a project to see recent images' }
  }
  if (error) {
    return {
      kind: 'error',
      zh: `最近图片读取失败：${error}`,
      en: `Could not read recent images: ${error}`,
    }
  }
  if (input.loading) {
    return { kind: 'loading', zh: '正在读取最近图片…', en: 'Loading recent images…' }
  }
  if (input.count <= 0) {
    return { kind: 'empty', zh: '该项目资产库还没有图片', en: 'No images in this project yet' }
  }
  return { kind: 'ready', zh: `${input.count} 张最近图片`, en: `${input.count} recent images` }
}
