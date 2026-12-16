import {
  RPA_ERROR_CODES,
  RpaError,
  isRecord,
  pixelCoordinate,
  relativeCoordinate,
  type RpaAction,
  type RpaObservation,
  type RpaScreenshot,
} from './contracts.ts'
import type { CuaToolInvoker, DesktopRpaBackend, RpaExecutionContext } from './desktop.ts'

/** Run one generated CUA TypeScript program through the Agent's `cua_run_code` tool. */
export interface CuaProgramInvoker {
  available(exec: RpaExecutionContext): boolean
  run(code: string, exec: RpaExecutionContext): Promise<unknown>
}

function literal(value: unknown): string {
  return JSON.stringify(value)
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function parse(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      return isRecord(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }
  return {}
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed
  } catch {
    return undefined
  }
}

function screenshot(value: unknown): RpaScreenshot | undefined {
  const record = parse(value)
  const path = text(record.path)
  const bytes = number(record.bytes) ?? 0
  const width = number(record.width)
  const height = number(record.height)
  if (!path) return undefined
  return {
    path,
    mediaType: 'image/png',
    bytes,
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
  }
}

function windowCode(app: string, windowId?: string): string {
  return `
const app = await cua.getApp(${literal(app)});
const windows = await app.getWindows();
const selected = ${windowId === undefined ? 'windows[0]?.windowId' : literal(windowId)};
if (!selected) return JSON.stringify({ appHandle: app.appHandle, windows, tree: '', screenshot: null });
const win = await app.getWindow(selected);
const tree = await win.getAccessibilityTree();
`
}

function resultCode(): string {
  return `
const shot = await win.getScreenshot();
inspect(shot);
return JSON.stringify({
  appHandle: app.appHandle,
  windowId: win.windowId,
  windows,
  tree,
  screenshot: { path: shot.path, width: shot.width, height: shot.height, attachmentId: shot.attachmentId }
});
}`
}

/**
 * Standard-preset CUA adapter. Program-mode Agents receive `cua_run_code`, not
 * the raw `cua` tool, so each operation is one generated program that resolves
 * the app, reads a fresh accessibility tree, performs the action, and captures
 * a post-action screenshot. The program is built only from enumerated actions
 * and JSON-escaped model values.
 */
export class CuaProgramDesktopBackend implements DesktopRpaBackend {
  constructor(private readonly invoker: CuaProgramInvoker) {}

  available(exec: RpaExecutionContext): boolean {
    return this.invoker.available(exec)
  }

  async listApps(exec: RpaExecutionContext): Promise<Record<string, unknown>[]> {
    const value = await this.run('return JSON.stringify(await cua.listApps());', exec)
    const parsed = parseJson(value)
    return Array.isArray(parsed) ? parsed.filter(isRecord) : []
  }

  async listWindows(app: string, exec: RpaExecutionContext): Promise<Record<string, unknown>[]> {
    const value = await this.run(`const app=await cua.getApp(${literal(app)}); return JSON.stringify(await app.getWindows());`, exec)
    const parsed = parseJson(value)
    return Array.isArray(parsed) ? parsed.filter(isRecord) : []
  }

  async observe(
    input: { app: string; windowId?: string | undefined; appHandle?: string | undefined; screenshot?: boolean | undefined },
    exec: RpaExecutionContext,
  ): Promise<RpaObservation> {
    const value = await this.run(`${windowCode(input.app, input.windowId)}${resultCode()}`, exec)
    const result = parse(value)
    const windows = Array.isArray(result.windows) ? result.windows.filter(isRecord) : []
    const windowId = text(result.windowId)
    const appHandle = text(result.appHandle)
    const shot = screenshot(result.screenshot)
    return {
      channel: 'visual',
      target: { kind: 'desktop', app: input.app, ...(windowId ? { windowId } : {}), ...(appHandle ? { appHandle } : {}) },
      snapshotId: `desktop-${Date.now()}`,
      ...(appHandle ? { appHandle } : {}),
      ...(windowId ? { windowId } : {}),
      windows,
      ...(text(result.tree) ? { text: text(result.tree) } : {}),
      ...(input.screenshot === false || shot === undefined ? {} : { screenshot: shot }),
      visualReady: Boolean(appHandle && windowId),
      ...(windowId ? {} : { note: 'Select a desktop window with awbotdsh_rpa_observe before acting.' }),
    }
  }

  async screenshot(app: string, windowId: string, appHandle: string, exec: RpaExecutionContext): Promise<RpaScreenshot> {
    void appHandle
    const value = await this.run(`${windowCode(app, windowId)}const shot = await win.getScreenshot(); inspect(shot); return JSON.stringify({ path: shot.path, width: shot.width, height: shot.height });`, exec)
    const shot = screenshot(value)
    if (shot === undefined) throw new RpaError('Computer Use returned no usable screenshot.', RPA_ERROR_CODES.actionFailed)
    return shot
  }

  async act(action: RpaAction, observation: RpaObservation, exec: RpaExecutionContext): Promise<Record<string, unknown>> {
    if (observation.target.kind !== 'desktop') throw new RpaError('Desktop action lost its application.', RPA_ERROR_CODES.targetInvalid)
    const app = observation.target.app
    const windowId = observation.windowId
    if (!windowId) throw new RpaError('Desktop actions require an observed window.', RPA_ERROR_CODES.channelUnavailable)
    const actionCode = this.actionCode(action, observation)
    const value = await this.run(`${windowCode(app, windowId)}${actionCode}${resultCode()}`, exec)
    const result = parse(value)
    return {
      dispatched: true,
      ...(text(result.windowId) ? { windowId: text(result.windowId) } : {}),
      ...(screenshot(result.screenshot) === undefined ? {} : { screenshot: screenshot(result.screenshot) }),
    }
  }

  private actionCode(action: RpaAction, observation: RpaObservation): string {
    const element = action.elementId === undefined ? 'undefined' : literal(action.elementId)
    if (action.name === 'click' || action.name === 'check') {
      if (action.elementId !== undefined) return `await win.click(${element});`
      const x = action.relative === true ? relativeCoordinate(action.x) : pixelCoordinate(action.x)
      const y = action.relative === true ? relativeCoordinate(action.y) : pixelCoordinate(action.y)
      if (x === undefined || y === undefined) throw new RpaError('Desktop click requires elementId or x/y.', RPA_ERROR_CODES.targetMissing)
      return `await win.click([${x}, ${y}], { relative: ${action.relative === true} });`
    }
    if (action.name === 'type') {
      return `await win.typeText(${literal((action.text ?? '').slice(0, 20_000))});${action.pressEnter === true ? " await win.pressKey('Return');" : ''}`
    }
    if (action.name === 'press') return `await win.pressKey(${literal((action.key || 'Return').slice(0, 80))});`
    if (action.name === 'select') {
      if (action.elementId === undefined) throw new RpaError('Selecting a value requires elementId.', RPA_ERROR_CODES.targetMissing)
      return `await win.setValue(${element}, ${literal(action.text ?? '')});`
    }
    if (action.name === 'scroll') {
      const x = action.relative === true
        ? relativeCoordinate(action.x)
        : pixelCoordinate(action.x) ?? Math.round((observation.screenshot?.width ?? 1) / 2)
      const y = action.relative === true
        ? relativeCoordinate(action.y)
        : pixelCoordinate(action.y) ?? Math.round((observation.screenshot?.height ?? 1) / 2)
      const amount = Math.max(1, Math.min(10, Math.round(Number(action.amount) || 3)))
      const direction = action.direction ?? 'down'
      const dx = direction === 'left' ? -amount : direction === 'right' ? amount : 0
      const dy = direction === 'up' ? -amount : direction === 'down' ? amount : 0
      return `await win.scroll({ x: ${x ?? 0}, y: ${y ?? 0}, deltaLinesX: ${dx}, deltaLinesY: ${dy}${action.relative === true ? ', relative: true' : ''} });`
    }
    if (action.name === 'drag') {
      const fromX = action.relative === true ? relativeCoordinate(action.fromX) : pixelCoordinate(action.fromX)
      const fromY = action.relative === true ? relativeCoordinate(action.fromY) : pixelCoordinate(action.fromY)
      const toX = action.relative === true ? relativeCoordinate(action.toX) : pixelCoordinate(action.toX)
      const toY = action.relative === true ? relativeCoordinate(action.toY) : pixelCoordinate(action.toY)
      if (fromX === undefined || fromY === undefined || toX === undefined || toY === undefined) {
        throw new RpaError('Drag requires fromX/fromY and toX/toY.', RPA_ERROR_CODES.targetInvalid)
      }
      return `await win.drag([${fromX}, ${fromY}], [${toX}, ${toY}]${action.relative === true ? ', { relative: true }' : ''});`
    }
    {
      const ms = Math.max(100, Math.min(20_000, Math.round(Number(action.timeoutMs) || 1000)))
      return `await new Promise((resolve) => setTimeout(resolve, ${ms}));`
    }
  }

  private async run(code: string, exec: RpaExecutionContext): Promise<unknown> {
    return this.invoker.run(code, exec)
  }
}

/** Select raw CUA when the Agent has the private tool, otherwise the program tool. */
export class AdaptiveDesktopBackend implements DesktopRpaBackend {
  constructor(
    private readonly raw: DesktopRpaBackend,
    private readonly program: DesktopRpaBackend,
  ) {}

  available(exec: RpaExecutionContext): boolean {
    return this.raw.available(exec) || this.program.available(exec)
  }

  private choose(exec: RpaExecutionContext): DesktopRpaBackend {
    if (this.raw.available(exec)) return this.raw
    if (this.program.available(exec)) return this.program
    throw new RpaError(
      'Desktop visual control is not available. Enable Computer use in DSH Plugins, then retry.',
      RPA_ERROR_CODES.channelUnavailable,
    )
  }

  listApps(exec: RpaExecutionContext): Promise<Record<string, unknown>[]> {
    return this.choose(exec).listApps(exec)
  }

  listWindows(app: string, exec: RpaExecutionContext): Promise<Record<string, unknown>[]> {
    return this.choose(exec).listWindows(app, exec)
  }

  observe(
    input: { app: string; windowId?: string | undefined; appHandle?: string | undefined; screenshot?: boolean | undefined },
    exec: RpaExecutionContext,
  ): Promise<RpaObservation> {
    return this.choose(exec).observe(input, exec)
  }

  screenshot(app: string, windowId: string, appHandle: string, exec: RpaExecutionContext): Promise<RpaScreenshot> {
    return this.choose(exec).screenshot(app, windowId, appHandle, exec)
  }

  act(action: RpaAction, observation: RpaObservation, exec: RpaExecutionContext): Promise<Record<string, unknown>> {
    return this.choose(exec).act(action, observation, exec)
  }
}

export type { CuaToolInvoker }
