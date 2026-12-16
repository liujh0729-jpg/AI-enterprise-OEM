import { randomUUID } from 'node:crypto'
import { mkdir, appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  RPA_ERROR_CODES,
  RpaError,
  integerField,
  isRecord,
  textField,
  type RpaAction,
  type RpaActionName,
  type RpaBrowserKind,
  type RpaObservation,
  type RpaScreenshot,
  type RpaTarget,
} from './contracts.ts'
import { CuaToolDesktopBackend, type DesktopRpaBackend, type RpaExecutionContext } from './desktop.ts'
import { allowsVisualFallback, chooseChannel, isSensitiveAction, requireCurrentSnapshot } from './policy.ts'

export interface RpaBrowserBackend {
  capabilities(): Record<string, unknown>
  tabs(profileId?: unknown, signal?: AbortSignal): Promise<Record<string, unknown>>
  read(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
  act(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
  screenshot(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
}

export interface RpaConfirmation {
  (message: string, exec: RpaExecutionContext): Promise<boolean>
}

export interface RpaImageStore {
  saveImage(input: { data: Uint8Array; mediaType: 'image/png' | 'image/jpeg' | 'image/webp' }): Promise<Record<string, unknown>>
}

export interface RpaServiceDeps {
  readonly browser: RpaBrowserBackend
  readonly desktop: DesktopRpaBackend
  readonly dataDir: string
  readonly imageStore?: RpaImageStore | undefined
  readonly confirmSensitive?: RpaConfirmation | undefined
}

interface StoredObservation {
  readonly observation: RpaObservation
  readonly at: number
}

const ACTION_NAMES: readonly RpaActionName[] = ['click', 'type', 'press', 'scroll', 'drag', 'select', 'check', 'wait']
const MAX_OBSERVATION_AGE_MS = 5 * 60_000
const MAX_ELEMENTS = 200

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function integerArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key]
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
}

function booleanArg(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key]
  return typeof value === 'boolean' ? value : undefined
}

function actionFrom(args: Record<string, unknown>): RpaAction {
  const action = stringArg(args, 'action')
  const name = action as RpaActionName
  if (action === undefined || !ACTION_NAMES.includes(name)) {
    throw new RpaError(`Unsupported RPA action "${action ?? ''}".`, RPA_ERROR_CODES.unsupported)
  }
  return {
    name,
    ...(stringArg(args, 'selector') === undefined ? {} : { selector: stringArg(args, 'selector') }),
    ...(stringArg(args, 'elementId') === undefined ? {} : { elementId: stringArg(args, 'elementId') }),
    ...(integerArg(args, 'elementIndex') === undefined ? {} : { elementIndex: integerArg(args, 'elementIndex') }),
    ...(typeof args.x === 'number' ? { x: args.x } : {}),
    ...(typeof args.y === 'number' ? { y: args.y } : {}),
    ...(booleanArg(args, 'relative') === undefined ? {} : { relative: booleanArg(args, 'relative') }),
    ...(stringArg(args, 'text') === undefined ? {} : { text: stringArg(args, 'text') }),
    ...(stringArg(args, 'text') === undefined && stringArg(args, 'value') !== undefined ? { text: stringArg(args, 'value') } : {}),
    ...(stringArg(args, 'key') === undefined ? {} : { key: stringArg(args, 'key') }),
    ...(args.direction === 'up' || args.direction === 'down' || args.direction === 'left' || args.direction === 'right'
      ? { direction: args.direction }
      : {}),
    ...(typeof args.amount === 'number' ? { amount: args.amount } : {}),
    ...(typeof args.fromX === 'number' ? { fromX: args.fromX } : {}),
    ...(typeof args.fromY === 'number' ? { fromY: args.fromY } : {}),
    ...(typeof args.toX === 'number' ? { toX: args.toX } : {}),
    ...(typeof args.toY === 'number' ? { toY: args.toY } : {}),
    ...(stringArg(args, 'snapshotId') === undefined ? {} : { snapshotId: stringArg(args, 'snapshotId') }),
    ...(booleanArg(args, 'checked') === undefined ? {} : { checked: booleanArg(args, 'checked') }),
    ...(booleanArg(args, 'pressEnter') === undefined ? {} : { pressEnter: booleanArg(args, 'pressEnter') }),
    ...(booleanArg(args, 'clearFirst') === undefined ? {} : { clearFirst: booleanArg(args, 'clearFirst') }),
    ...(booleanArg(args, 'gone') === undefined ? {} : { gone: booleanArg(args, 'gone') }),
    ...(booleanArg(args, 'visible') === undefined ? {} : { visible: booleanArg(args, 'visible') }),
    ...(integerArg(args, 'timeoutMs') === undefined ? {} : { timeoutMs: integerArg(args, 'timeoutMs') }),
    ...(booleanArg(args, 'sensitive') === undefined ? {} : { sensitive: booleanArg(args, 'sensitive') }),
  }
}

function targetFrom(args: Record<string, unknown>): RpaTarget {
  const kind = stringArg(args, 'target') ?? stringArg(args, 'kind') ?? 'browser'
  if (kind === 'desktop') {
    const app = stringArg(args, 'app')
    if (!app) throw new RpaError('Desktop targets require app.', RPA_ERROR_CODES.targetMissing)
    return {
      kind: 'desktop',
      app,
      ...(stringArg(args, 'windowId') === undefined ? {} : { windowId: stringArg(args, 'windowId') }),
      ...(stringArg(args, 'appHandle') === undefined ? {} : { appHandle: stringArg(args, 'appHandle') }),
    }
  }
  const browser = stringArg(args, 'browser') ?? 'auto'
  const browserValue: RpaBrowserKind | 'auto' = browser === 'managed' ? 'managed' : 'auto'
  return {
    kind: 'browser',
    browser: browserValue,
    ...(stringArg(args, 'profileId') === undefined ? {} : { profileId: stringArg(args, 'profileId') }),
    ...(stringArg(args, 'targetId') === undefined ? {} : { targetId: stringArg(args, 'targetId') }),
  }
}

function targetKey(target: RpaTarget): string {
  if (target.kind === 'desktop') {
    return `desktop:${target.appHandle || target.app}:${target.windowId || ''}`
  }
  return `browser:${target.browser}:${target.profileId || ''}:${target.targetId || ''}`
}

function pageFields(value: Record<string, unknown>): { url?: string; title?: string; text?: string; truncated?: boolean } {
  const page = isRecord(value.page) ? value.page : {}
  const url = textField(page, 'url') || textField(value, 'url')
  const title = textField(page, 'title') || textField(value, 'title')
  const text = textField(page, 'text') || textField(value, 'text')
  return {
    ...(url ? { url } : {}),
    ...(title ? { title } : {}),
    ...(text ? { text: text.slice(0, 20_000) } : {}),
    ...(value.truncated === true ? { truncated: true } : {}),
  }
}

function elementsOf(value: Record<string, unknown>): RpaObservation['elements'] {
  const raw = value.elements
  if (!Array.isArray(raw)) return undefined
  const items = raw.filter(isRecord).slice(0, MAX_ELEMENTS).map((item, index) => ({
    index: integerField(item, 'index') ?? index,
    tag: textField(item, 'tag') || 'element',
    ...(textField(item, 'type') ? { type: textField(item, 'type') } : {}),
    ...(textField(item, 'text') ? { text: textField(item, 'text').slice(0, 300) } : {}),
    selector: textField(item, 'selector'),
    ...(textField(item, 'placeholder') ? { placeholder: textField(item, 'placeholder') } : {}),
    ...(textField(item, 'ariaLabel') ? { ariaLabel: textField(item, 'ariaLabel') } : {}),
    ...(textField(item, 'href') ? { href: textField(item, 'href') } : {}),
    ...(textField(item, 'value') ? { value: textField(item, 'value').slice(0, 300) } : {}),
    ...(item.checked === true ? { checked: true } : {}),
    ...(item.disabled === true ? { disabled: true } : {}),
  })).filter(item => item.selector !== '')
  return items.length ? items : undefined
}

function screenshotFrom(value: Record<string, unknown>): RpaScreenshot | undefined {
  const path = textField(value, 'path')
  const mediaType = textField(value, 'mediaType')
  const bytes = integerField(value, 'bytes')
  if (!path || bytes === undefined || (mediaType !== 'image/png' && mediaType !== 'image/jpeg' && mediaType !== 'image/webp')) return undefined
  const width = integerField(value, 'width') ?? integerField(value, 'pixelWidth')
  const height = integerField(value, 'height') ?? integerField(value, 'pixelHeight')
  return {
    path,
    mediaType,
    bytes,
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(isRecord(value.attachment) ? { attachment: value.attachment } : {}),
  }
}

/**
 * 等待指定毫秒；取消信号触发时立即拒绝。
 * @param ms - 等待时长（毫秒）。
 * @param signal - 取消信号。
 * @returns 等待完成的 Promise；取消时以 `ABORTED` 拒绝。
 */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new RpaError('The RPA operation was cancelled.', 'ABORTED'))
      return
    }
    const timer = setTimeout(resolve, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new RpaError('The RPA operation was cancelled.', 'ABORTED'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    void timer
  })
}

/**
 * Unified RPA service over managed Chromium and the native Computer Use
 * provider. Observations carry the snapshot identity used by subsequent
 * actions; the service never silently retries an unknown result.
 */
export class RpaService {
  private readonly observations = new Map<string, StoredObservation>()

  constructor(private readonly deps: RpaServiceDeps) {}

  async observe(args: Record<string, unknown>, exec: RpaExecutionContext): Promise<Record<string, unknown>> {
    const target = targetFrom(args)
    if (target.kind === 'browser' && stringArg(args, 'channel') === 'visual') {
      const visual = await this.observeDesktopForBrowser(args, exec, this.current(target))
      if (visual !== undefined) {
        const observation = await this.attachObservation(visual)
        this.remember(observation)
        this.audit({ event: 'observe', channel: 'visual', target: observation.target, elements: 0 })
        return { observation }
      }
    }
    const observation = await this.attachObservation(await this.observeTarget(args, exec))
    this.remember(observation)
    this.audit({ event: 'observe', channel: observation.channel, target: observation.target, elements: observation.elements?.length ?? 0 })
    return { observation }
  }

  async act(args: Record<string, unknown>, exec: RpaExecutionContext): Promise<Record<string, unknown>> {
    const action = actionFrom(args)
    const requested = stringArg(args, 'channel') ?? 'auto'
    if (requested !== 'auto' && requested !== 'dom' && requested !== 'visual') {
      throw new RpaError(`Unknown RPA channel "${requested}".`, RPA_ERROR_CODES.unsupported)
    }
    const target = targetFrom(args)
    const sensitive = isSensitiveAction(action, this.current(target))
    if (sensitive && this.deps.confirmSensitive !== undefined) {
      const allowed = await this.deps.confirmSensitive(
        `Allow this ${action.name} action on ${target.kind === 'desktop' ? target.app : 'the browser'}? It changes page or desktop state.`,
        exec,
      )
      if (!allowed) throw new RpaError('The user declined the sensitive RPA action.', RPA_ERROR_CODES.confirmationRequired)
    } else if (sensitive) {
      throw new RpaError(
        'This action is sensitive and requires explicit user authorization. Confirm it with the user, then retry with sensitive=true.',
        RPA_ERROR_CODES.confirmationRequired,
      )
    }

    const initial = await this.ensureObservation(args, target, exec)
    const activeTarget = initial.target
    const channel = chooseChannel({
      requested,
      targetKind: activeTarget.kind,
      domElements: initial.elements?.length ?? 0,
      desktopAvailable: this.deps.desktop.available(exec),
      sensitive,
    })
    this.audit({ event: 'act', action: action.name, channel, target: activeTarget, sensitive })

    if (channel === 'visual') {
      const resolvedVisual = activeTarget.kind === 'desktop'
        ? initial
        : await this.observeDesktopForBrowser(args, exec, initial)
      const visual = resolvedVisual === undefined ? undefined : await this.attachObservation(resolvedVisual)
      if (visual === undefined) {
        return {
          channel: 'visual',
          target,
          action: action.name,
          fallback: 'visual-required',
          observation: initial,
          note: 'The page has no usable DOM target. Call awbotdsh_rpa_observe with target="desktop", app, and windowId, then retry.',
        }
      }
      const result = await this.deps.desktop.act(action, visual, exec)
      const observation = booleanArg(args, 'observeAfter') === false
        ? undefined
        : await this.attachObservation(await this.deps.desktop.observe({ app: visual.target.kind === 'desktop' ? visual.target.app : String(args.app), windowId: visual.windowId, appHandle: visual.appHandle }, exec))
      if (observation !== undefined) this.remember(observation)
      return { channel: 'visual', target: visual.target, action: action.name, result, ...(observation === undefined ? {} : { observation }) }
    }

    if (activeTarget.kind !== 'browser') throw new RpaError('DOM actions require a browser target.', RPA_ERROR_CODES.targetInvalid)
    try {
      requireCurrentSnapshot(action, initial)
      const selector = action.elementIndex === undefined
        ? action.selector
        : initial.elements?.find(item => item.index === action.elementIndex)?.selector
      const browserAction = requestedBrowserAction(action, selector)
      const result = await this.managedAct(activeTarget, browserAction, exec)
      const observation = booleanArg(args, 'observeAfter') === false
        ? undefined
        : await this.attachObservation(await this.observeTarget(args, exec))
      if (observation !== undefined) this.remember(observation)
      return {
        channel: 'dom',
        target: activeTarget,
        action: action.name,
        result: isRecord(result) ? result : {},
        ...(observation === undefined ? {} : { observation }),
      }
    } catch (error) {
      const code = error instanceof RpaError ? error.code : RPA_ERROR_CODES.actionFailed
      if (requested !== 'auto' || sensitive || !allowsVisualFallback(code, sensitive)) throw error
      const resolvedVisual = await this.observeDesktopForBrowser(args, exec, initial)
      const visual = resolvedVisual === undefined ? undefined : await this.attachObservation(resolvedVisual).catch(() => undefined)
      if (visual === undefined) {
        return {
          channel: 'dom',
          target,
          action: action.name,
          fallback: 'visual-required',
          observation: initial,
          note: 'DOM action did not match; visual fallback needs target="desktop" with app and windowId.',
        }
      }
      const result = await this.deps.desktop.act(action, visual, exec)
      const observation = await this.attachObservation(await this.deps.desktop.observe({
        app: visual.target.kind === 'desktop' ? visual.target.app : String(args.app),
        windowId: visual.windowId,
        appHandle: visual.appHandle,
      }, exec))
      this.remember(observation)
      return { channel: 'visual', target: visual.target, action: action.name, result, observation, note: 'DOM action failed; visual fallback executed.' }
    }
  }

  async screenshot(args: Record<string, unknown>, exec: RpaExecutionContext): Promise<Record<string, unknown>> {
    const target = targetFrom(args)
    if (target.kind === 'desktop') {
      const app = target.app
      const windowId = target.windowId || this.current(target)?.windowId || ''
      const appHandle = target.appHandle || this.current(target)?.appHandle || ''
      if (!windowId || !appHandle) throw new RpaError('Desktop screenshots require an observed window.', RPA_ERROR_CODES.channelUnavailable)
      const screenshot = await this.deps.desktop.screenshot(app, windowId, appHandle, exec)
      const observation = await this.attachObservation({
        channel: 'visual',
        target,
        snapshotId: `desktop-${Date.now()}`,
        screenshot,
      })
      this.audit({ event: 'screenshot', channel: 'visual', target, bytes: observation.screenshot?.bytes ?? screenshot.bytes })
      return { channel: 'visual', target, screenshot: observation.screenshot, observation }
    }
    const observation = await this.attachObservation(await this.managedObserve(args, target, exec, true))
    this.remember(observation)
    this.audit({ event: 'screenshot', channel: observation.channel, target: observation.target, bytes: observation.screenshot?.bytes ?? 0 })
    return { observation }
  }

  async windows(args: Record<string, unknown>, exec: RpaExecutionContext): Promise<Record<string, unknown>> {
    const target = targetFrom(args)
    const managed = (() => {
      try {
        const capabilities = this.deps.browser.capabilities()
        return {
          available: true,
          kernelReady: capabilities.kernelReady === true,
          profiles: Array.isArray(capabilities.profiles) ? capabilities.profiles : [],
        }
      } catch (error) {
        return { available: false, error: error instanceof Error ? error.message : String(error) }
      }
    })()
    const desktopAvailable = this.deps.desktop.available(exec)
    const desktopApps = target.kind === 'desktop' && desktopAvailable
      ? await this.deps.desktop.listApps(exec)
      : []
    const desktopWindows = target.kind === 'desktop' && target.app && desktopAvailable
      ? await this.deps.desktop.listWindows(target.app, exec)
      : []
    return {
      channels: {
        managed,
        desktop: { available: desktopAvailable, apps: desktopApps, ...(desktopWindows.length ? { windows: desktopWindows } : {}) },
      },
    }
  }

  private current(target: RpaTarget): RpaObservation | undefined {
    const stored = this.observations.get(targetKey(target))
    if (stored === undefined || Date.now() - stored.at > MAX_OBSERVATION_AGE_MS) return undefined
    return stored.observation
  }

  private remember(observation: RpaObservation): void {
    const stored = { observation, at: Date.now() }
    this.observations.set(targetKey(observation.target), stored)
    if (observation.target.kind === 'browser') {
      this.observations.set(targetKey({ ...observation.target, browser: 'auto' }), stored)
    }
  }

  private audit(event: Record<string, unknown>): void {
    const directory = join(this.deps.dataDir, 'audit')
    const file = join(directory, 'rpa.jsonl')
    const record = JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n'
    void mkdir(directory, { recursive: true })
      .then(() => appendFile(file, record, 'utf8'))
      .catch(() => undefined)
  }

  private async attachObservation(observation: RpaObservation): Promise<RpaObservation> {
    const screenshot = observation.screenshot
    if (screenshot === undefined || screenshot.attachment !== undefined || this.deps.imageStore === undefined) return observation
    try {
      const bytes = await readFile(screenshot.path)
      const attachment = await this.deps.imageStore.saveImage({ data: bytes, mediaType: screenshot.mediaType })
      return { ...observation, screenshot: { ...screenshot, bytes: bytes.length, attachment } }
    } catch {
      return observation
    }
  }

  private async ensureObservation(args: Record<string, unknown>, target: RpaTarget, exec: RpaExecutionContext): Promise<RpaObservation> {
    const current = this.current(target)
    if (current !== undefined && (args.snapshotId === undefined || args.snapshotId === current.snapshotId)) return current
    return this.observeTarget(args, exec)
  }

  private async observeTarget(args: Record<string, unknown>, exec: RpaExecutionContext): Promise<RpaObservation> {
    const target = targetFrom(args)
    if (target.kind === 'desktop') {
      return this.deps.desktop.observe({
        app: target.app,
        ...(target.windowId === undefined ? {} : { windowId: target.windowId }),
        ...(target.appHandle === undefined ? {} : { appHandle: target.appHandle }),
        ...(booleanArg(args, 'screenshot') === undefined ? {} : { screenshot: booleanArg(args, 'screenshot') }),
      }, exec)
    }
    return this.managedObserve(args, target, exec, booleanArg(args, 'screenshot') === true)
  }

  private async managedObserve(args: Record<string, unknown>, target: RpaTarget & { kind: 'browser' }, exec: RpaExecutionContext, includeScreenshot: boolean): Promise<RpaObservation> {
    const read = await this.deps.browser.read({
      mode: 'snapshot',
      ...(target.profileId === undefined ? {} : { profileId: target.profileId }),
      ...(target.targetId === undefined ? {} : { targetId: target.targetId }),
      selector: stringArg(args, 'selector') || 'body',
      maxChars: integerArg(args, 'maxChars') ?? 12_000,
    }, exec.signal)
    const profileId = textField(read, 'profileId')
    const targetId = textField(read, 'targetId')
    const resolved: RpaTarget = {
      kind: 'browser',
      browser: 'managed',
      ...(profileId ? { profileId } : {}),
      ...(targetId ? { targetId } : {}),
    }
    const shot = includeScreenshot
      ? await this.deps.browser.screenshot({ ...(profileId ? { profileId } : {}), ...(targetId ? { targetId } : {}) }, exec.signal)
      : undefined
    const elements = elementsOf(read)
    return {
      channel: 'dom',
      target: resolved,
      snapshotId: randomUUID(),
      ...pageFields(read),
      ...(elements === undefined ? {} : { elements }),
      ...(shot === undefined ? {} : screenshotFrom(shot) === undefined ? {} : { screenshot: screenshotFrom(shot) }),
      visualReady: this.deps.desktop.available(exec),
      ...(elements === undefined ? { note: 'No DOM elements matched. Use target="desktop" for a visual fallback if the page is canvas/WebGL.' } : {}),
    }
  }

  private async observeDesktopForBrowser(
    args: Record<string, unknown>,
    exec: RpaExecutionContext,
    source?: RpaObservation,
  ): Promise<RpaObservation | undefined> {
    if (!this.deps.desktop.available(exec)) return undefined
    const app = stringArg(args, 'app')
    const requestedWindow = stringArg(args, 'windowId')
    const requestedHandle = stringArg(args, 'appHandle')
    if (app) {
      return this.deps.desktop.observe({
        app,
        ...(requestedWindow === undefined ? {} : { windowId: requestedWindow }),
        ...(requestedHandle === undefined ? {} : { appHandle: requestedHandle }),
        screenshot: true,
      }, exec)
    }
    if (requestedHandle) return undefined

    const identifier = (record: Record<string, unknown>, key: string): string => {
      const value = record[key]
      return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
    }
    const apps = await this.deps.desktop.listApps(exec).catch(() => [])
    const candidates = apps.filter((item) => {
      const label = [identifier(item, 'displayName'), identifier(item, 'name'), identifier(item, 'id')].join(' ').toLowerCase()
      return /chrome|chromium|edge|awbot/u.test(label)
    })
    const pageTitle = (source?.title ?? '').toLowerCase()
    for (const item of candidates) {
      const selector = identifier(item, 'displayName') || identifier(item, 'name') || identifier(item, 'id')
      if (!selector) continue
      const windows = await this.deps.desktop.listWindows(selector, exec).catch(() => [])
      const withIds = windows.map(window => ({
        windowId: identifier(window, 'windowId'),
        title: identifier(window, 'title').toLowerCase(),
      })).filter(window => window.windowId !== '')
      const selected = withIds.find(window => pageTitle !== ''
        && (window.title.includes(pageTitle) || pageTitle.includes(window.title)))
        ?? (withIds.length === 1 ? withIds[0] : undefined)
      const windowId = requestedWindow || selected?.windowId
      if (windowId === undefined || windowId === '') continue
      return this.deps.desktop.observe({ app: selector, windowId, screenshot: true }, exec)
    }
    return undefined
  }

  private async managedAct(target: RpaTarget & { kind: 'browser' }, action: Record<string, unknown>, exec: RpaExecutionContext): Promise<Record<string, unknown>> {
    return this.deps.browser.act({
      ...action,
      ...(target.profileId === undefined ? {} : { profileId: target.profileId }),
      ...(target.targetId === undefined ? {} : { targetId: target.targetId }),
    }, exec.signal)
  }
}

function requestedBrowserAction(action: RpaAction, selector?: string): Record<string, unknown> {
  const common = selector === undefined ? {} : { selector }
  if (action.name === 'click') return { action: 'click', ...common }
  if (action.name === 'type') return { action: 'fill', ...common, value: (action.text ?? '').slice(0, 20_000) }
  if (action.name === 'press') return { action: 'press', ...common, key: (action.key || 'Enter').slice(0, 80) }
  if (action.name === 'scroll') return { action: 'scroll', direction: action.direction === 'up' ? 'up' : 'down' }
  if (action.name === 'select') return { action: 'select', ...common, value: action.text ?? '' }
  if (action.name === 'check') return { action: 'check', ...common, checked: action.checked !== false }
  if (action.name === 'wait') {
    return {
      action: 'wait',
      ...common,
      gone: action.gone === true,
      visible: action.visible !== false,
      timeoutMs: action.timeoutMs ?? 10_000,
    }
  }
  throw new RpaError('DOM drag is not supported; use a desktop visual target for drag.', RPA_ERROR_CODES.unsupported)
}

export { CuaToolDesktopBackend, sleep }
export type { DesktopRpaBackend, RpaExecutionContext }
