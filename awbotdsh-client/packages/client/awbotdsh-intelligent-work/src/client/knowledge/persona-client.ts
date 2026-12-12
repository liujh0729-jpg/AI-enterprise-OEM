/**
 * 数字分身（Client 半）：应用设置 → 通用设置 → 数字分身，只做卡片不设独立菜单。
 * 本机人设库：名称、说明、系统提示词；供 Agent 读取并采用。
 */
import { createElement as h, useEffect, useState, type ChangeEvent } from 'react'
import { IconPersonalizationOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'

/** 本机数字分身记录。 */
type Persona = { id: string; name: string; description: string; prompt: string }

/** /api/persona 的 JSON 应答，按接口填充所需字段。 */
interface PersonaResponse {
  error?: string
  items?: Persona[]
  personaId?: string
}

/** 把未知异常转成可展示的文案，兜底与后端提示一致。 */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : '请求失败'
}

async function api(action: string, payload: Record<string, unknown> = {}): Promise<PersonaResponse> {
  const res = await fetch('/api/persona/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: action, ...payload }),
  })
  const data = (await res.json().catch(() => null)) as PersonaResponse | null
  if (!data || data.error) throw new Error((data && data.error) || '请求失败')
  return data
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** 输入行左侧控件位，条目与宿主 ui-conversation 的声明一致；本包类型面未引用该插件，故在此合并。 */
    'conversation.input.left': { kind: 'list'; scope: 'session' }
  }
}

function Panel(): ReturnType<typeof h> {
  const [items, setItems] = useState<Persona[]>([])
  const [form, setForm] = useState<Persona>({ id: '', name: '', description: '', prompt: '' })
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  const load = async (): Promise<void> => {
    try {
      setItems((await api('list')).items || [])
    } catch (error) {
      setMessage(errorText(error))
    }
  }
  useEffect(() => {
    void load()
  }, [])

  const save = async (): Promise<void> => {
    setBusy(true)
    setMessage('')
    try {
      await api('save', form)
      setForm({ id: '', name: '', description: '', prompt: '' })
      setMessage('已保存')
      await load()
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  const remove = async (id: string): Promise<void> => {
    if (!window.confirm('删除这个数字分身？')) return
    try {
      await api('remove', { id })
      await load()
    } catch (error) {
      setMessage(errorText(error))
    }
  }

  const row = { display: 'flex', gap: 8, alignItems: 'center' as const, flexWrap: 'wrap' as const }
  const input = {
    flex: 1, minWidth: 0, borderRadius: 8, padding: '7px 10px', font: 'inherit', fontSize: 13,
    border: '1px solid var(--dsw-alias-border-l2,#d1d5db)',
    background: 'var(--dsw-alias-bg-layer-3,#fff)', color: 'inherit',
  }
  const area = { ...input, minHeight: 120, resize: 'vertical' as const }
  const button = {
    border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)',
    color: 'inherit', borderRadius: 8, padding: '6px 12px', font: 'inherit', fontSize: 13, cursor: 'pointer',
  }
  const primary = {
    ...button, background: 'var(--dsw-alias-button-primary-fill,#111827)',
    color: 'var(--dsw-alias-label-primary-inverted,#fff)', borderColor: 'transparent',
  }

  return h(
    'div',
    {
      style: {
        display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 760, padding: 16, borderRadius: 12,
        border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-2,#fff)',
      },
    },
    h('div', { style: row }, h('strong', { style: { fontSize: 16 } }, '数字分身'), h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '本机人设与提示词，Agent 可按需读取')),
    h('div', { style: row }, h('input', { style: input, placeholder: '名称', value: form.name, onChange: (e: ChangeEvent<HTMLInputElement>) =>{  setForm({ ...form, name: e.target.value }) } })),
    h('div', { style: row }, h('input', { style: input, placeholder: '一句话说明', value: form.description, onChange: (e: ChangeEvent<HTMLInputElement>) =>{  setForm({ ...form, description: e.target.value }) } })),
    h('textarea', { style: area, placeholder: '系统提示词：身份、语气、边界、输出格式…', value: form.prompt, onChange: (e: ChangeEvent<HTMLTextAreaElement>) =>{  setForm({ ...form, prompt: e.target.value }) } }),
    h('div', { style: row },
      h('button', { style: primary, disabled: busy || !form.name.trim(), onClick: () => void save() }, form.id ? '更新' : '新建'),
      form.id ? h('button', { style: button, onClick: () =>{  setForm({ id: '', name: '', description: '', prompt: '' }) } }, '取消') : null,
      h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, message),
    ),
    ...items.map(item =>
      h('div', { key: item.id, style: { border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', borderRadius: 10, padding: 10, display: 'flex', gap: 8, alignItems: 'center', background: 'var(--dsw-alias-bg-layer-3,#fff)' } },
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { style: { fontWeight: 600, fontSize: 13 } }, item.name),
          h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, item.description || ''),
          h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-caption,#9ca3af)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, item.prompt),
        ),
        h('button', { style: button, onClick: () =>{  setForm(item) } }, '编辑'),
        h('button', { style: button, onClick: () => void remove(item.id) }, '删除'),
      ),
    ),
  )
}

function PersonaPicker({ sessionId }: { sessionId: string }): ReturnType<typeof h> | null {
  const [items, setItems] = useState<Persona[]>([])
  const [activeId, setActiveId] = useState('')
  useEffect(() => {
    if (!sessionId) return
    // 用对象持有存活标记：闭包外置 false 的写入对局部变量窄化不可见，会误导无类型边界的检查。
    const alive = { value: true }
    void (async () => {
      try {
        const list = (await api('list')).items || []
        const current = await api('active', { sessionId })
        if (!alive.value) return
        setItems(list)
        setActiveId(current.personaId || '')
      } catch {
        /* 人设库不可读时不显示控件 */
      }
    })()
    return () => { alive.value = false }
  }, [sessionId])
  if (!items.length) return null
  return h('label', {
    title: '选择本会话使用的数字分身',
    style: { display: 'inline-flex', alignItems: 'center', gap: 4, height: 24, padding: '0 6px', borderRadius: 6, color: 'var(--dsw-alias-label-secondary)', fontSize: 12, maxWidth: 180 },
  },
  h(IconPersonalizationOutlineRegular, { size: 14 }),
  h('select', {
    value: activeId,
    onChange: (event: ChangeEvent<HTMLSelectElement>) => {
      const id = event.target.value
      setActiveId(id)
      void api('active', { sessionId, id })
    },
    style: { border: 0, background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 12, maxWidth: 140, outline: 'none', cursor: 'pointer' },
  },
  h('option', { value: '' }, '不使用分身'),
  ...items.map(item => h('option', { key: item.id, value: item.id }, item.name)),
  ),
  )
}

export function applyPersonaClient(ctx: Context): void {
  ctx.slots.inject('settings.app.general', () =>
    ctx.slots.register({ name: 'settings.app.general', id: 'awbotdsh-persona', order: 3, label: '数字分身' }, Panel),
  )
  ctx.slots.inject('conversation.input.left', () =>
    ctx.slots.register({ name: 'conversation.input.left', id: 'awbotdsh-persona-picker', order: 20, inject: (sessionId: string) => ({ sessionId }) }, PersonaPicker),
  )
}
