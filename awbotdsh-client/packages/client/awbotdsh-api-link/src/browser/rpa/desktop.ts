import {
  RPA_ERROR_CODES,
  RpaError,
  integerField,
  isRecord,
  pixelCoordinate,
  relativeCoordinate,
  textField,
  type RpaAction,
  type RpaObservation,
  type RpaScreenshot,
} from './contracts.ts'
import { requireDesktopTarget } from './policy.ts'

/** Execution facts needed to invoke a private CUA tool through the owning Agent. */
export interface RpaExecutionContext {
  readonly signal: AbortSignal
  readonly agent?: unknown
  readonly callId?: string | undefined
}

/** Narrow adapter around the private DSH `cua` tool. */
export interface CuaToolInvoker {
  available(exec: RpaExecutionContext): boolean
  call(method: string, params: Record<string, unknown>, exec: RpaExecutionContext): Promise<unknown>
}

/** Desktop visual backend consumed by the unified RPA router. */
export interface DesktopRpaBackend {
  available(exec: RpaExecutionContext): boolean
  listApps(exec: RpaExecutionContext): Promise<Record<string, unknown>[]>
  listWindows(app: string, exec: RpaExecutionContext): Promise<Record<string, unknown>[]>
  observe(
    input: { app: string; windowId?: string | undefined; appHandle?: string | undefined; screenshot?: boolean | undefined },
    exec: RpaExecutionContext,
  ): Promise<RpaObservation>
  screenshot(app: string, windowId: string, appHandle: string, exec: RpaExecutionContext): Promise<RpaScreenshot>
  act(action: RpaAction, observation: RpaObservation, exec: RpaExecutionContext): Promise<Record<string, unknown>>
}

interface CuaSession {
  appHandle: string
  windows: Record<string, unknown>[]
  windowId?: string | undefined
  snapshotId?: string | undefined
  screenshot?: RpaScreenshot | undefined
}

function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.filter(isRecord)
}

function arrayField(value: Record<string, unknown>, key: string): Record<string, unknown>[] {
  return records(value[key])
}

function screenshotOf(value: unknown): RpaScreenshot | undefined {
  if (!isRecord(value)) return undefined
  const path = textField(value, 'path')
  const mediaType = textField(value, 'mediaType')
  const bytes = integerField(value, 'bytes')
  if (!path || (mediaType !== 'image/png' && mediaType !== 'image/jpeg' && mediaType !== 'image/webp') || bytes === undefined) {
    return undefined
  }
  const width = integerField(value, 'pixelWidth') ?? integerField(value, 'width')
  const height = integerField(value, 'pixelHeight') ?? integerField(value, 'height')
  const attachment = value.attachment
  return {
    path,
    mediaType,
    bytes,
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(isRecord(attachment) ? { attachment } : {}),
  }
}

function observationOf(
  session: CuaSession,
  input: { app: string; windowId?: string | undefined; appHandle?: string | undefined; screenshot?: boolean | undefined },
  state: unknown,
  shot: unknown,
): RpaObservation {
  const record = isRecord(state) ? state : {}
  const appHandle = textField(record, 'appHandle') || session.appHandle
  const windowId = textField(record, 'windowId') || input.windowId || session.windowId || ''
  const snapshotId = textField(record, 'snapshotId')
  const windows = arrayField(record, 'windows')
  if (windows.length > 0) session.windows = windows
  if (windowId) session.windowId = windowId
  if (snapshotId) session.snapshotId = snapshotId
  const screenshot = screenshotOf(shot)
  if (screenshot !== undefined) session.screenshot = screenshot
  const tree = textField(record, 'tree')
  return {
    channel: 'visual',
    target: { kind: 'desktop', app: input.app, ...(windowId ? { windowId } : {}), appHandle },
    snapshotId: snapshotId || `desktop-${Date.now()}`,
    ...(tree ? { text: tree } : {}),
    appHandle,
    ...(windowId ? { windowId } : {}),
    windows: session.windows,
    ...(input.screenshot === false ? {} : screenshot === undefined ? {} : { screenshot }),
    visualReady: Boolean(appHandle && windowId),
    ...(windowId ? {} : { note: 'Select a window with awbotdsh_rpa_observe before acting.' }),
  }
}

/**
 * Native DSH Computer Use backend.
 * The plugin does not mount a second CUA provider; it calls the Agent's private
 * `cua` tool through the normal tool executor so consent and cancellation stay
 * owned by the existing provider.
 */
export class CuaToolDesktopBackend implements DesktopRpaBackend {
  private readonly sessions = new Map<string, CuaSession>()

  constructor(private readonly invoker: CuaToolInvoker) {}

  available(exec: RpaExecutionContext): boolean {
    return this.invoker.available(exec)
  }

  async listApps(exec: RpaExecutionContext): Promise<Record<string, unknown>[]> {
    return records(await this.invoker.call('listApps', {}, exec))
  }

  async listWindows(app: string, exec: RpaExecutionContext): Promise<Record<string, unknown>[]> {
    const session = await this.session(app, exec)
    return records(await this.invoker.call('listWindows', { appHandle: session.appHandle }, exec))
  }

  async observe(
    input: { app: string; windowId?: string | undefined; appHandle?: string | undefined; screenshot?: boolean | undefined },
    exec: RpaExecutionContext,
  ): Promise<RpaObservation> {
    if (!this.available(exec)) {
      throw new RpaError(
        'Desktop visual control is not available. Enable Computer use in DSH Plugins, then retry.',
        RPA_ERROR_CODES.channelUnavailable,
      )
    }
    const session = await this.session(input.app, exec, input.appHandle)
    const windows = records(await this.invoker.call('listWindows', { appHandle: session.appHandle }, exec))
    session.windows = windows
    const requestedWindow = input.windowId || session.windowId
    const firstWindow = windows.length === 1 ? textField(windows[0] ?? {}, 'windowId') : ''
    const windowId = requestedWindow || firstWindow
    const state = await this.invoker.call('getState', {
      appHandle: session.appHandle,
      ...(windowId ? { windowId } : {}),
    }, exec)
    const shot = input.screenshot === false || !windowId
      ? undefined
      : await this.invoker.call('screenshot', { appHandle: session.appHandle, windowId }, exec)
    return observationOf(session, input, state, shot)
  }

  async screenshot(app: string, windowId: string, appHandle: string, exec: RpaExecutionContext): Promise<RpaScreenshot> {
    const session = await this.session(app, exec, appHandle)
    const shot = await this.invoker.call('screenshot', { appHandle: session.appHandle, windowId }, exec)
    const screenshot = screenshotOf(shot)
    if (screenshot === undefined) {
      throw new RpaError('Computer Use returned no usable screenshot.', RPA_ERROR_CODES.actionFailed)
    }
    session.windowId = windowId
    session.screenshot = screenshot
    return screenshot
  }

  async act(action: RpaAction, observation: RpaObservation, exec: RpaExecutionContext): Promise<Record<string, unknown>> {
    requireDesktopTarget(action)
    const appHandle = observation.appHandle
    const windowId = observation.windowId
    if (!appHandle || !windowId) {
      throw new RpaError('Desktop actions require an observed app and window.', RPA_ERROR_CODES.channelUnavailable)
    }
    const element = action.elementId === undefined ? {} : { elementId: action.elementId }
    const pointX = action.x === undefined ? undefined : action.relative === true ? relativeCoordinate(action.x) : pixelCoordinate(action.x)
    const pointY = action.y === undefined ? undefined : action.relative === true ? relativeCoordinate(action.y) : pixelCoordinate(action.y)
    const snapshot = action.snapshotId || observation.snapshotId
    const coordinate = pointX === undefined || pointY === undefined ? {} : {
      x: pointX,
      y: pointY,
      ...(action.relative === true ? { relative: true } : {}),
      ...(observation.snapshotId ? { snapshotId: snapshot } : {}),
    }
    if (action.name === 'click' || action.name === 'check') {
      const result = await this.invoker.call('click', {
        appHandle,
        windowId,
        ...element,
        ...(action.elementId === undefined ? {} : { snapshotId: snapshot }),
        ...coordinate,
        ...(action.name === 'check' ? { clickCount: 1 } : {}),
      }, exec)
      return isRecord(result) ? result : { dispatched: true }
    }
    if (action.name === 'type') {
      const text = (action.text ?? '').slice(0, 20_000)
      const result = await this.invoker.call('typeText', { appHandle, windowId, text }, exec)
      if (action.pressEnter === true) {
        await this.invoker.call('pressKey', { appHandle, windowId, key: 'Return' }, exec)
      }
      return isRecord(result) ? result : { dispatched: true }
    }
    if (action.name === 'press') {
      const result = await this.invoker.call('pressKey', {
        appHandle,
        windowId,
        key: (action.key || 'Return').slice(0, 80),
      }, exec)
      return isRecord(result) ? result : { dispatched: true }
    }
    if (action.name === 'select') {
      if (!action.elementId) {
        throw new RpaError('Selecting a value requires elementId.', RPA_ERROR_CODES.targetMissing)
      }
      const result = await this.invoker.call('setValue', {
        appHandle,
        windowId,
        elementId: action.elementId,
        snapshotId: snapshot,
        value: action.text ?? '',
      }, exec)
      return isRecord(result) ? result : { dispatched: true }
    }
    if (action.name === 'scroll') {
      const direction = action.direction ?? 'down'
      const amount = Math.max(1, Math.min(10, Math.round(Number(action.amount) || 3)))
      const x = pointX ?? Math.round((observation.screenshot?.width ?? 1) / 2)
      const y = pointY ?? Math.round((observation.screenshot?.height ?? 1) / 2)
      const result = await this.invoker.call('scroll', {
        appHandle,
        windowId,
        x,
        y,
        ...(action.relative === true ? { relative: true } : {}),
        deltaLinesX: direction === 'left' ? -amount : direction === 'right' ? amount : 0,
        deltaLinesY: direction === 'up' ? -amount : direction === 'down' ? amount : 0,
      }, exec)
      return isRecord(result) ? result : { dispatched: true }
    }
    if (action.name === 'drag') {
      const fromX = action.relative === true ? relativeCoordinate(action.fromX) : pixelCoordinate(action.fromX)
      const fromY = action.relative === true ? relativeCoordinate(action.fromY) : pixelCoordinate(action.fromY)
      const toX = action.relative === true ? relativeCoordinate(action.toX) : pixelCoordinate(action.toX)
      const toY = action.relative === true ? relativeCoordinate(action.toY) : pixelCoordinate(action.toY)
      if (fromX === undefined || fromY === undefined || toX === undefined || toY === undefined) {
        throw new RpaError('Drag requires fromX/fromY and toX/toY.', RPA_ERROR_CODES.targetInvalid)
      }
      const result = await this.invoker.call('drag', {
        appHandle,
        windowId,
        fromX,
        fromY,
        toX,
        toY,
        ...(action.relative === true ? { relative: true } : {}),
      }, exec)
      return isRecord(result) ? result : { dispatched: true }
    }
    {
      const ms = Math.max(100, Math.min(20_000, Math.round(Number(action.timeoutMs) || 1000)))
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ms)
        const onAbort = (): void => {
          clearTimeout(timer)
          reject(new RpaError('The wait was cancelled.', 'ABORTED'))
        }
        if (exec.signal.aborted) onAbort()
        else exec.signal.addEventListener('abort', onAbort, { once: true })
      })
      return { waitedMs: ms }
    }
  }

  private async session(app: string, exec: RpaExecutionContext, appHandle?: string): Promise<CuaSession> {
    if (appHandle) {
      const existing = this.sessions.get(appHandle)
      if (existing) return existing
      const direct: CuaSession = { appHandle, windows: [] }
      this.sessions.set(app, direct)
      this.sessions.set(appHandle, direct)
      return direct
    }
    const key = app
    const existing = this.sessions.get(key)
    if (existing) return existing
    const selected = await this.invoker.call('getApp', { selector: app }, exec)
    const record = isRecord(selected) ? selected : {}
    const resolved = textField(record, 'appHandle')
    if (!resolved) throw new RpaError('Computer Use did not return an appHandle.', RPA_ERROR_CODES.actionFailed)
    const session: CuaSession = { appHandle: resolved, windows: [] }
    this.sessions.set(key, session)
    this.sessions.set(resolved, session)
    return session
  }
}
