/**
 * 「向手机发指令」客户端弹窗：电脑 Agent 的 + → 指令里选它，输入内容后发到
 * 已配对的手机执行。目标是多选：一台电脑可以连接多台手机，勾选一台或多台即可。
 * 直连手机直接送达，平台手机走平台下发接口。
 *
 * 用原生 DOM 而不是 React：这是命令菜单的一次性动作，不占用页面槽位。
 */

import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { LinkKey } from '../locales.ts'

type Row = Record<string, unknown>

/** 弹窗的文案键类型：注册命令的插件把绑定好的 t 传进来。 */
type TranslateLink = Translate<LinkKey>

function recordOf(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Row : {}
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

async function call(t: TranslateLink, action: string, payload: Row = {}): Promise<Row> {
  const response = await fetch('/api/platform/link/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: action, ...payload }),
  })
  const data: unknown = await response.json().catch((): null => null)
  const fields = recordOf(data)
  if (!data || fields.error) throw new Error(textOf(fields.error) || t('account.requestFailed'))
  return fields
}

interface Target {
  key: string
  kind: 'direct' | 'platform'
  id: string
  label: string
}

async function loadTargets(t: TranslateLink): Promise<Target[]> {
  const targets: Target[] = []
  try {
    const data = await call(t, 'direct-peers')
    const list = Array.isArray(data.list) ? data.list.map(recordOf) : []
    for (const peer of list) {
      const id = textOf(peer.id)
      if (!id) continue
      const name = textOf(peer.name) || t('account.phone.deviceDefault', { id })
      const online = peer.online === true ? t('account.dialog.online') : t('account.dialog.offline')
      targets.push({ key: `direct:${id}`, kind: 'direct', id, label: t('account.dialog.directLine', { name, state: online }) })
    }
  } catch {
    // 直连读不到：仍有平台手机可选。
  }
  try {
    const data = await call(t, 'phones')
    const list = Array.isArray(data.list) ? data.list.map(recordOf) : []
    for (const phone of list) {
      const id = Number(phone.id) || 0
      if (id <= 0) continue
      const name = textOf(phone.name) || t('account.phone.deviceDefault', { id: String(id) })
      targets.push({ key: `platform:${String(id)}`, kind: 'platform', id: String(id), label: t('account.dialog.platformLine', { name }) })
    }
  } catch {
    // 平台手机需要设备绑定；失败时只留直连目标。
  }
  return targets
}

const checkboxRowStyle = 'display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;cursor:pointer;'
const listStyle = 'display:flex;flex-direction:column;gap:2px;max-height:210px;overflow:auto;border:1px solid var(--dsw-alias-border-l2,#d1d5db);border-radius:8px;padding:4px;'

/** 打开一次「向手机发指令」弹窗；已打开时不重复创建。 */
export function openSendToPhoneDialog(t: TranslateLink): void {
  if (document.querySelector('[data-awbotdsh-send-to-phone]')) return
  const overlay = document.createElement('div')
  overlay.setAttribute('data-awbotdsh-send-to-phone', '')
  overlay.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgb(0 0 0 / 32%);display:flex;align-items:center;justify-content:center;padding:24px;'
  const card = document.createElement('div')
  card.style.cssText = 'width:min(520px,100%);border-radius:12px;background:var(--dsw-alias-bg-layer-1,#fff);color:inherit;box-shadow:0 18px 50px rgb(0 0 0 / 24%);padding:18px;display:flex;flex-direction:column;gap:12px;font:14px/1.5 system-ui,sans-serif;'
  card.addEventListener('click', (event) => { event.stopPropagation() })
  overlay.addEventListener('click', () => { overlay.remove() })

  const title = document.createElement('strong')
  title.textContent = t('account.dialog.title')
  title.style.fontSize = '16px'
  const hint = document.createElement('div')
  hint.textContent = t('account.dialog.hint')
  hint.style.cssText = 'font-size:12px;color:var(--dsw-alias-label-tertiary,#6b7280);'

  const targetHeader = document.createElement('div')
  targetHeader.style.cssText = 'display:flex;align-items:center;justify-content:space-between;font-size:12px;color:var(--dsw-alias-label-tertiary,#6b7280);'
  const targetLabel = document.createElement('span')
  targetLabel.textContent = t('account.dialog.targets')
  const toggleAll = document.createElement('button')
  toggleAll.type = 'button'
  toggleAll.textContent = t('account.dialog.selectAll')
  toggleAll.style.cssText = 'border:0;background:transparent;color:var(--dsw-alias-label-secondary,#374151);font:inherit;cursor:pointer;padding:0;'
  targetHeader.append(targetLabel, toggleAll)

  const list = document.createElement('div')
  list.style.cssText = listStyle
  const empty = document.createElement('div')
  empty.textContent = t('account.dialog.loading')
  empty.style.cssText = 'padding:8px;font-size:12px;color:var(--dsw-alias-label-tertiary,#6b7280);'
  list.append(empty)

  const input = document.createElement('textarea')
  input.placeholder = t('account.dialog.placeholder')
  input.rows = 4
  input.style.cssText = 'resize:vertical;min-height:88px;padding:9px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#d1d5db);background:transparent;color:inherit;font:inherit;'
  const error = document.createElement('div')
  error.style.cssText = 'display:none;font-size:12px;color:var(--dsw-alias-state-error-primary,#b91c1c);white-space:pre-wrap;'
  const actions = document.createElement('div')
  actions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.textContent = t('account.dialog.cancel')
  const send = document.createElement('button')
  send.type = 'button'
  send.textContent = t('account.dialog.send')
  const baseButton = 'padding:7px 14px;border-radius:8px;font:inherit;cursor:pointer;border:1px solid var(--dsw-alias-border-l2,#d1d5db);background:transparent;color:inherit;'
  cancel.style.cssText = baseButton
  send.style.cssText = `${baseButton}background:var(--dsw-alias-button-primary-fill,#111827);color:var(--dsw-alias-label-primary-inverted,#fff);border-color:transparent;`
  actions.append(cancel, send)
  card.append(title, hint, targetHeader, list, input, error, actions)
  overlay.append(card)
  document.body.append(overlay)
  input.focus()

  const boxes = new Map<string, HTMLInputElement>()
  const boxesOf = (): HTMLInputElement[] => [...boxes.values()]
  const refreshToggle = (): void => {
    const all = boxesOf()
    toggleAll.textContent = all.length > 0 && all.every(box => box.checked) ? t('account.dialog.deselectAll') : t('account.dialog.selectAll')
  }
  const addRow = (target: Target): void => {
    const row = document.createElement('label')
    row.style.cssText = checkboxRowStyle
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.addEventListener('change', refreshToggle)
    const text = document.createElement('span')
    text.textContent = target.label
    text.style.cssText = 'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'
    row.append(box, text)
    list.append(row)
    boxes.set(target.key, box)
  }

  const showError = (message: string): void => {
    error.textContent = message
    error.style.display = message ? 'block' : 'none'
  }

  let targets: Target[] = []
  void loadTargets(t).then((rows) => {
    targets = rows
    list.replaceChildren()
    boxes.clear()
    if (!rows.length) {
      empty.textContent = t('account.dialog.empty')
      list.append(empty)
      return
    }
    for (const row of rows) addRow(row)
    refreshToggle()
  }).catch((reason: unknown) => {
    list.replaceChildren()
    empty.textContent = reason instanceof Error ? reason.message : String(reason)
    list.append(empty)
  })

  toggleAll.addEventListener('click', () => {
    const all = boxesOf()
    if (!all.length) return
    const next = !all.every(box => box.checked)
    for (const box of all) box.checked = next
    refreshToggle()
  })
  cancel.addEventListener('click', () => { overlay.remove() })
  send.addEventListener('click', () => {
    const content = input.value.trim()
    if (!content) { showError(t('account.dialog.needContent')); input.focus(); return }
    const selected = targets.filter(row => boxes.get(row.key)?.checked === true)
    if (!selected.length) { showError(t('account.dialog.needTarget')); return }
    send.disabled = true
    send.textContent = t('account.dialog.sending')
    showError('')
    void (async () => {
      const failures: string[] = []
      for (const target of selected) {
        try {
          if (target.kind === 'direct') await call(t, 'direct-send', { id: target.id, text: content })
          else await call(t, 'phone-send', { hostId: Number(target.id), text: content })
        } catch (reason) {
          failures.push(`${target.label}：${reason instanceof Error ? reason.message : String(reason)}`)
        }
      }
      if (!failures.length) {
        overlay.remove()
        return
      }
      send.disabled = false
      send.textContent = t('account.dialog.send')
      showError(t('account.dialog.partial', { failures: failures.join('\n') }))
    })()
  })
}
