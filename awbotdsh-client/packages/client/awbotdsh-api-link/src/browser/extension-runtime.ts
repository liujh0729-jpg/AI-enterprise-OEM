import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { BrowserServiceDeps, BrowserSession } from './browser-service.ts'
import { records, record, strOf, type JsonObject } from './narrow.ts'

class ExtensionRuntimeError extends HarnessError {
  constructor(message: string, code: string) {
    super(message, code)
    this.name = 'ExtensionRuntimeError'
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ExtensionRuntimeError('The browser operation was cancelled.', 'ABORTED')
}

function parseResult(raw: unknown): Record<string, unknown> {
  let value = raw
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      throw new ExtensionRuntimeError('The browser extension returned invalid JSON.', 'BROWSER_EXTENSION_PROTOCOL')
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ExtensionRuntimeError('The browser extension returned an invalid response.', 'BROWSER_EXTENSION_PROTOCOL')
  }
  return value as Record<string, unknown>
}

async function evaluate(session: BrowserSession, expression: string, signal?: AbortSignal): Promise<unknown> {
  throwIfAborted(signal)
  const result = await session.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, 25_000, signal)
  throwIfAborted(signal)
  if (result.exceptionDetails) throw new ExtensionRuntimeError('The browser extension page failed to execute.', 'BROWSER_EXTENSION_PROTOCOL')
  return record(result.result).value
}

/** Call a bundled extension from one of its own pages, never from a web page. */
export async function callExtension(
  deps: BrowserServiceDeps,
  profileId: string,
  extensionId: string,
  page: string,
  message: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  throwIfAborted(signal)
  if (!/^[a-p]{32}$/.test(extensionId) || !/^[a-z0-9_-]+\.html$/i.test(page)) {
    throw new ExtensionRuntimeError('The browser extension endpoint is invalid.', 'BROWSER_EXTENSION_PROTOCOL')
  }
  const alreadyOpen = deps.launch.listOpen().some(item => item.profileId === profileId)
  const opened = await deps.launch.open(profileId, signal)
  if (signal?.aborted) {
    if (!alreadyOpen) await deps.launch.close(profileId).catch(() => undefined)
    throw new ExtensionRuntimeError('The browser operation was cancelled.', 'ABORTED')
  }
  const port = opened.cdpPort || 0
  if (!port) throw new ExtensionRuntimeError('The browser window has no CDP endpoint.', 'BROWSER_NOT_READY')
  deps.profiles.markOpened(profileId)

  const discovery = await deps.wsClient.browserSession(port, 10_000, '', signal)
  let createdTargetId = ''
  let sender: BrowserSession | undefined
  try {
    const targets = await discovery.browserCall('Target.getTargets', {}, 10_000, signal)
    const infos = records(targets.targetInfos)
    const prefix = `chrome-extension://${extensionId}/`
    let target: JsonObject | undefined = infos.find(item => item.type === 'page' && strOf(item.url).startsWith(prefix))
    if (target === undefined) {
      const created = await discovery.browserCall('Target.createTarget', { url: prefix + page }, 15_000, signal)
      createdTargetId = strOf(created.targetId)
      target = { targetId: createdTargetId, type: 'page', url: prefix + page }
    }
    if (!target.targetId) throw new ExtensionRuntimeError('The browser extension page could not be opened.', 'BROWSER_EXTENSION_MISSING')
    discovery.close()
    sender = await deps.wsClient.browserSession(port, 10_000, strOf(target.targetId), signal)
    const expression = `new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(${JSON.stringify(message)}, (response) => resolve(JSON.stringify({
          response: response === undefined ? null : response,
          error: chrome.runtime.lastError ? String(chrome.runtime.lastError.message) : ""
        })));
      } catch (error) {
        resolve(JSON.stringify({ response: null, error: String((error && error.message) || error) }));
      }
    })`
    const envelope = parseResult(await evaluate(sender, expression, signal))
    if (envelope.error) throw new ExtensionRuntimeError(strOf(envelope.error).slice(0, 500), 'BROWSER_EXTENSION_PROTOCOL')
    if (!envelope.response) throw new ExtensionRuntimeError('The browser extension did not respond.', 'BROWSER_EXTENSION_PROTOCOL')
    return parseResult(envelope.response)
  } finally {
    sender?.close()
    discovery.close()
    if (createdTargetId) {
      const cleanup = await deps.wsClient.browserSession(port, 5000, '', AbortSignal.timeout(5000)).catch(() => null)
      if (cleanup) {
        await cleanup.browserCall('Target.closeTarget', { targetId: createdTargetId }, 3000, AbortSignal.timeout(3000)).catch(() => undefined)
        cleanup.close()
      }
    }
  }
}
