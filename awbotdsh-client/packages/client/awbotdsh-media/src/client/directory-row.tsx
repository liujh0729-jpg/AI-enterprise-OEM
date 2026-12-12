/**
 * 「目录设置」里的创作目录行：显示并修改本插件的项目目录（workspaceDir）。
 *
 * 值只存在于创作插件自己的 settings.json 里；这一行只是同一份值的第二个视图，
 * 读走 `/api/drama/state`，写走 `settings` 动作，不另存。
 */
import { createElement as h, type ChangeEvent, type CSSProperties, useEffect, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS } from './locales.js'

/** 目录行注入面：读写本插件的目录，并可打开系统目录选择器。 */
export interface DirectoryRowInjected {
  read: () => Promise<string>
  write: (path: string) => Promise<void>
  pick: () => Promise<string | null>
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** 各工具在「目录设置」里注册的一行项目目录。 */
    'settings.app.directories': {
      kind: 'list'
      scope: 'root'
      owner: Record<string, never>
    }
  }
}

const INPUT: CSSProperties = { flex: '1 1 260px', minWidth: 200, fontSize: 12, padding: '6px 8px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-primary,#d5d9e0)', background: 'var(--dsw-alias-bg-surface-primary,#fff)', color: 'var(--dsw-alias-label-primary,#1f2328)' }
const BUTTON: CSSProperties = { fontSize: 12, padding: '6px 10px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-primary,#d5d9e0)', background: 'var(--dsw-alias-bg-surface-primary,#fff)', color: 'var(--dsw-alias-label-primary,#1f2328)', cursor: 'pointer' }

/** 读取当前项目目录。 */
export function readWorkspaceDir(): Promise<{ directory: string }> {
  return call('state').then((data) => {
    const directory = data !== null && typeof data === 'object' && 'workspaceDir' in data && typeof data.workspaceDir === 'string' ? data.workspaceDir : ''
    return { directory }
  })
}

/** 保存新的项目目录；空串由宿主恢复默认。 */
export async function writeWorkspaceDir(path: string): Promise<void> {
  await call('settings', { workspaceDir: path })
}

/** 打开系统目录选择器。 */
export async function pickDirectory(ctx: Context): Promise<string | null> {
  return ctx.uiWorkspace.pickDirectory()
}

async function call(action: string, payload: Record<string, unknown> = {}): Promise<unknown> {
  const response = await fetch('/api/drama/' + action, {
    method: action === 'state' ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    ...(action === 'state' ? {} : { body: JSON.stringify(payload) }),
  })
  const data: unknown = await response.json().catch(() => null)
  if (!response.ok || (data !== null && typeof data === 'object' && 'error' in data && data.error)) throw new Error(errorText(data))
  return data
}

function errorText(data: unknown): string {
  if (data !== null && typeof data === 'object' && 'error' in data && typeof data.error === 'string' && data.error) return data.error
  return '请求失败'
}

/**
 * 渲染一行目录设置：输入框加保存/恢复默认/选择目录。
 * @param props - 注入的读写/选择能力与 locale 面。
 * @returns 目录设置行。
 */
export function DirectoryRow({ t, read, write, pick }: PropsLocale<typeof NS> & DirectoryRowInjected) {
  const [value, setValue] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void read().then(setValue, () => undefined)
  }, [read])
  const save = async (path: string): Promise<void> => {
    setBusy(true)
    setMessage('')
    try {
      await write(path)
      setValue(path)
      setMessage(t('directoryRow.saved'))
    } catch (error: unknown) {
      setMessage(t('directoryRow.failed') + '：' + (error instanceof Error ? error.message : String(error)))
    }
    setBusy(false)
  }
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
    h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#6b7280)' } }, t('directoryRow.label')),
    h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' } },
      h('input', { style: INPUT, value, placeholder: t('directoryRow.default'), disabled: busy, onChange: (event: ChangeEvent<HTMLInputElement>) =>{  setValue(event.target.value) } }),
      h('button', { type: 'button', style: BUTTON, disabled: busy, onClick: () => void save(value) }, t('directoryRow.save')),
      h('button', { type: 'button', style: BUTTON, disabled: busy, onClick: () => void save('') }, t('directoryRow.reset')),
      h('button', { type: 'button', style: BUTTON, disabled: busy, onClick: () => void pick().then((path) =>{  if (path) void save(path) }, () =>{  setMessage(t('directoryRow.failed')) }) }, t('directoryRow.browse'))),
    message ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, message) : null)
}
