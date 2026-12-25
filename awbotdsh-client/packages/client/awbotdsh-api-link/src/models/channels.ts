/**
 * Platform model settings → local DSH model providers.
 *
 * Keys go only to the credential store; the DSH model configuration keeps a
 * credential reference. Removed or disabled channels unset both the provider
 * and its credential. Other plugins read the resulting default models through
 * the `awbotdshPlatformModel` service.
 *
 * The single `aipdd` row is the platform's AIPDD channel and the workbench
 * grant when that grant is AIPDD: the grant contributes its key and model to
 * this row instead of a separate `awbotdsh-platform` provider.
 */
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { SettingsPathOp } from '@deepseek-ai/dsh-settings'
import type { AccountStore, PlatformJson } from '../account/store.ts'
import { AIPDD_KEY_REF, PLATFORM_KEY_REF, platformChannelKeyRef } from '../core/credentials.ts'
import { readJsonFile, statePath, writeJson0600 } from '../core/fs.ts'
import { isRecord, recordOf, stringOf } from '../core/json.ts'
import { apiRoot, originOf } from '../core/platform-url.ts'
import { modelDefaultsOf, type PlatformModelDefaults, type PlatformModelSyncStatus } from './types.ts'

const AIPDD_DEFAULT_BASE_URL = 'https://api.aipdd.work/v1'
const AIPDD_PROVIDER_ID = 'aipdd'
const AIPDD_DISPLAY_NAME = 'AIPDD（AIworkin）'
const PLATFORM_PROVIDER_ID = 'awbotdsh-platform'
const PLATFORM_MODEL_PROVIDER_PREFIX = 'awbotdsh-platform'
const MODEL_SYNC_MIN_INTERVAL_MS = 5 * 60_000

function modelProvidersFile(): string {
  return statePath('awbotdsh-link', 'model-providers.json')
}

function modelGrantFile(): string {
  return statePath('awbotdsh-link', 'model.json')
}

function platformProviderId(channelKey: string): string {
  return `${PLATFORM_MODEL_PROVIDER_PREFIX}-${channelKey}`
}

/** A platform channel whose upstream is AIPDD carries the built-in AIPDD key. */
function isAipddChannel(channelKey: string, baseUrl: string): boolean {
  if (channelKey.toLowerCase() === AIPDD_PROVIDER_ID) return true
  const origin = originOf(baseUrl)
  return origin !== '' && origin === originOf(process.env.AIPDD_BASE_URL || AIPDD_DEFAULT_BASE_URL)
}

/** Provider profiles already configured in the effective pi-ai layer. */
function readPiAiProfiles(host: Context): Map<string, Record<string, unknown>> {
  const descriptor = host.settings.describe().find(row => row.ns === 'llm-pi-ai')
  const providers = recordOf(recordOf(descriptor?.value).providers)
  return new Map(Object.entries(providers).map(([id, raw]) => [id, recordOf(raw)]))
}

/**
 * 平台下发的模型细节 → pi-ai 模型条目字段。
 * 只保留 pi-ai 认识且有值的字段：展示名、上下文、输出上限、输入模态。
 */
function modelEntryOf(id: string, detail: Record<string, unknown> | undefined): Record<string, unknown> {
  const entry: Record<string, unknown> = { id, name: stringOf(detail?.displayName).trim() || id }
  const context = Number(detail?.contextWindow)
  if (Number.isFinite(context) && context > 0) entry.contextWindow = Math.floor(context)
  const maxTokens = Number(detail?.maxOutputTokens)
  if (Number.isFinite(maxTokens) && maxTokens > 0) entry.maxTokens = Math.floor(maxTokens)
  const rawModalities = recordOf(detail?.modalities).input
  const input = (Array.isArray(rawModalities) ? rawModalities : [])
    .map(item => stringOf(item).trim())
    .filter(item => item === 'text' || item === 'image')
  if (input.length) entry.input = [...new Set(input)]
  return entry
}

/** Merge model rows into a profile's list without dropping its declared settings. */
function mergedModels(
  profile: Record<string, unknown> | undefined,
  ids: readonly string[],
  details: ReadonlyMap<string, Record<string, unknown>> = new Map(),
): Record<string, unknown>[] {
  const existing = Array.isArray(profile?.models)
    ? profile.models.filter((item): item is Record<string, unknown> => isRecord(item)).map(item => ({ ...item }))
    : []
  const seen = new Set(existing.map(item => stringOf(item.id).trim()).filter(Boolean))
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    existing.push(modelEntryOf(id, details.get(id)))
  }
  return existing.slice(0, 200)
}

async function readModelProviderManifest(): Promise<PlatformModelSyncStatus> {
  const raw = recordOf(await readJsonFile(modelProvidersFile()))
  const providers = Array.isArray(raw.providers) ? raw.providers : []
  return {
    paired: false,
    syncedAt: stringOf(raw.syncedAt),
    providers: providers.flatMap((item) => {
      const row = recordOf(item)
      const id = stringOf(row.id).trim()
      const key = stringOf(row.key).trim()
      if (!id || !key) return []
      return [{
        id,
        key,
        name: stringOf(row.name) || key,
        models: Array.isArray(row.models) ? row.models.map(model => stringOf(model)) : [],
      }]
    }),
    defaults: modelDefaultsOf(raw.defaults),
    platformComputeOnly: raw.platformComputeOnly === true,
    error: '',
  }
}

async function writeModelProviderManifest(payload: {
  syncedAt: string
  providers: PlatformModelSyncStatus['providers']
  defaults?: PlatformModelDefaults
  platformComputeOnly?: boolean
}): Promise<void> {
  await writeJson0600(modelProvidersFile(), { platformComputeOnly: false, ...payload })
}

/** Mirror `platformComputeOnly` into this plugin's settings namespace (only on change). */
async function mirrorPlatformComputeOnly(host: Context, value: boolean): Promise<void> {
  try {
    const descriptor = host.settings.describe().find(row => row.ns === 'awbotdsh-api-link')
    if (recordOf(descriptor?.value).platformComputeOnly === value) return
    await host.settings.mutate('awbotdsh-api-link', [{ op: 'set', path: ['platformComputeOnly'], value }])
  } catch {
    /* Settings not ready: the next sync retries. */
  }
}

/** First fill wins: an existing AIPDD key is never overwritten. */
async function fillAipddKey(host: Context, apiKey: string): Promise<void> {
  const value = apiKey.trim()
  if (!value) return
  const described = await host.credentials.describe(credentialRef(AIPDD_KEY_REF)).catch(() => null)
  if (described === null || described.configured) return
  await host.credentials.set(credentialRef(AIPDD_KEY_REF), value).catch(() => undefined)
}

/** Move a saved default off the retired workbench row or an unusable route to a bound provider. */
const RETIRED_DEFAULT_PROVIDER = 'deepseek-account'
const DEEPSEEK_OFFICIAL_PROVIDER = 'deepseek-official'
const MEDIA_MODEL_PATTERN = /(?:^|[-_.])(?:image|img|vision|video|tts|asr|audio|speech|embed|embedding|rerank|seedream|nano|wan|lyrics|music|voice|indextts|seedance)(?:$|[-_.0-9])/i

function textModelOf(profile: Record<string, unknown>, preferred?: string): string | undefined {
  const models = Array.isArray(profile.models)
    ? profile.models.map(item => stringOf(recordOf(item).id)).filter(Boolean)
    : []
  if (preferred && models.includes(preferred)) return preferred
  return models.find(id => !MEDIA_MODEL_PATTERN.test(id)) ?? models[0]
}

async function credentialConfigured(host: Context, ref: string): Promise<boolean> {
  if (!ref) return false
  const described = await host.credentials.describe(credentialRef(ref)).catch(() => null)
  return described?.configured === true
}

/**
 * 默认模型不能继续停在 DeepSeek 账号或没有有效凭据的路由上：
 * 选择用户已绑定的渠道（AIPDD 优先，其次平台渠道，再其次其它已配置的 pi-ai 供应商）写入默认模型。
 */
export async function repairDefaultModel(host: Context): Promise<void> {
  try {
    const defaults = host.get('agentDefaultModel') as unknown as {
      currentSelection?: () => { provider?: string; model?: string; reasoningEffort?: string }
      saveSelection?: (selection: { provider: string; model: string; reasoningEffort?: string }) => Promise<void>
    } | undefined
    const current = defaults?.currentSelection?.()
    if (!defaults?.saveSelection || !current?.provider || !current?.model) return
    const profiles = readPiAiProfiles(host)
    if (current.provider === RETIRED_DEFAULT_PROVIDER) {
      // 已移除的 DeepSeek 账号路由：必须迁走。
    } else if (current.provider === DEEPSEEK_OFFICIAL_PROVIDER) {
      if (await credentialConfigured(host, 'DEEPSEEK_API_KEY')) return
    } else if (current.provider === PLATFORM_PROVIDER_ID && profiles.has(AIPDD_PROVIDER_ID)) {
      // 旧工作台行并入 AIPDD 行，保留原模型（若 AIPDD 列表中有）。
    } else if (profiles.has(current.provider)) {
      const ref = stringOf(profiles.get(current.provider)?.apiKeyEnv)
      if (ref === '' || await credentialConfigured(host, ref)) return
    } else {
      return
    }
    const ordered = [...profiles.keys()].sort((left, right) => {
      const rank = (id: string): number => id === AIPDD_PROVIDER_ID ? 0
        : id === PLATFORM_PROVIDER_ID ? 1
          : id.startsWith(PLATFORM_MODEL_PROVIDER_PREFIX) ? 2 : 3
      return rank(left) - rank(right) || left.localeCompare(right)
    })
    for (const id of ordered) {
      if (id === current.provider) continue
      const profile = profiles.get(id)
      if (profile === undefined) continue
      const ref = stringOf(profile.apiKeyEnv)
      if (ref === '' || !(await credentialConfigured(host, ref))) continue
      const model = textModelOf(profile, current.model)
      if (model === undefined) continue
      await defaults.saveSelection({ provider: id, model })
      return
    }
  } catch {
    /* Without the default-model service or its editor the saved choice stays. */
  }
}

/** Apply a workbench grant: an AIPDD grant lands on the shared AIPDD row. */
async function ensurePlatformProvider(
  host: Context,
  account: AccountStore,
  grant?: PlatformJson,
  platformComputeOnly = false,
): Promise<void> {
  const session = account.session()
  const grantedBaseUrl = stringOf(grant?.baseUrl).trim()
  const grantedModel = stringOf(grant?.model).trim()
  // Login/claim clears the grant before the heartbeat carries the real one.
  if (!grantedBaseUrl && !grantedModel) return
  const baseURL = grantedBaseUrl || apiRoot(session.baseUrl)
  if (!baseURL) return
  const model = grantedModel || 'deepseek-chat'
  const aipdd = Number(grant?.channelId) === 0
  const profiles = readPiAiProfiles(host)
  const ops: SettingsPathOp[] = []
  // Platform-only compute: the AIPDD row is neither registered nor kept, but
  // the saved AIPDD credential stays untouched.
  if (aipdd && platformComputeOnly) {
    ops.push({ op: 'unset', path: ['providers', AIPDD_PROVIDER_ID] })
    ops.push({ op: 'unset', path: ['providers', PLATFORM_PROVIDER_ID] })
    try {
      await host.settings.mutate('llm-pi-ai', ops)
    } catch {
      /* Settings not ready: the next heartbeat retries. */
    }
    return
  }
  if (aipdd) {
    const existing = profiles.get(AIPDD_PROVIDER_ID)
    const sameUpstream = existing !== undefined
      && (stringOf(existing.apiKeyEnv) === AIPDD_KEY_REF
        || originOf(stringOf(existing.baseURL)) === originOf(baseURL))
    ops.push({
      op: 'set',
      path: ['providers', AIPDD_PROVIDER_ID],
      value: {
        displayName: AIPDD_DISPLAY_NAME,
        apiKeyEnv: AIPDD_KEY_REF,
        api: 'openai-completions',
        baseURL,
        models: mergedModels(sameUpstream ? existing : undefined, [model]),
      },
    })
    // Older builds also kept a workbench row for the same AIPDD key.
    ops.push({ op: 'unset', path: ['providers', PLATFORM_PROVIDER_ID] })
  } else {
    const existing = profiles.get(PLATFORM_PROVIDER_ID)
    const sameUpstream = existing !== undefined
      && stringOf(existing.apiKeyEnv) === PLATFORM_KEY_REF
      && originOf(stringOf(existing.baseURL)) === originOf(baseURL)
    const contextWindow = Number(process.env.AWBOTDSH_PLATFORM_CONTEXT_WINDOW) || 128_000
    ops.push({
      op: 'set',
      path: ['providers', PLATFORM_PROVIDER_ID],
      value: {
        displayName: session.siteName || session.username || '平台',
        apiKeyEnv: PLATFORM_KEY_REF,
        api: 'openai-completions',
        baseURL,
        models: mergedModels(sameUpstream ? existing : undefined, [model])
          .map(item => ({ ...item, contextWindow, maxTokens: 8192 })),
      },
    })
  }
  try {
    await host.settings.mutate('llm-pi-ai', ops)
  } catch {
    /* Settings not ready: the next heartbeat retries. */
  }
  if (aipdd) await repairDefaultModel(host)
  const apiKey = stringOf(grant?.apiKey)
  if (!apiKey) return
  try {
    await host.credentials.set(credentialRef(PLATFORM_KEY_REF), apiKey)
  } catch {
    /* The user can fill it on the model page. */
  }
  if (aipdd) await fillAipddKey(host, apiKey)
}

export interface ModelChannelSyncOptions {
  account: AccountStore
  /** Context that carries settings/credentials; null before injection completes. */
  services: () => Context | null
  logger: { warn(message: string): void }
}

export class ModelChannelSync {
  private state: PlatformModelSyncStatus = { paired: false, syncedAt: '', providers: [], defaults: {}, platformComputeOnly: false, error: '' }
  private lastSyncAt = 0

  constructor(private readonly options: ModelChannelSyncOptions) {}

  /** Sync platform channels; a missing settings service is a retryable timing gap, not an error. */
  async sync(force: boolean = false): Promise<PlatformModelSyncStatus> {
    const session = this.options.account.session()
    if (!session.hostToken) {
      this.state = { paired: false, syncedAt: '', providers: [], defaults: {}, platformComputeOnly: false, error: '' }
      return this.state
    }
    if (!force && Date.now() - this.lastSyncAt < MODEL_SYNC_MIN_INTERVAL_MS) return this.state
    const host = this.options.services()
    if (!host) {
      this.lastSyncAt = 0
      return this.state
    }
    this.lastSyncAt = Date.now()
    try {
      const data = await this.options.account.botCall('/api/public/awbotdsh/model-config')
      const raw: unknown[] = Array.isArray(data.channels) ? data.channels : []
      const platformComputeOnly = data.platformComputeOnly === true
      const previous = await readModelProviderManifest()
      const grant = await this.readGrant()
      const grantIsAipdd = grant !== null && Number(grant.channelId) === 0
      // A platform-only host keeps no AIPDD row, but the saved AIPDD key stays.
      const keepAipddRow = grantIsAipdd && !platformComputeOnly
      // The saved AIPDD grant owns the AIPDD row even when this list omits the channel.
      if (grantIsAipdd) await ensurePlatformProvider(host, this.options.account, grant, platformComputeOnly)
      let localProviders: Map<string, Record<string, unknown>>
      try {
        localProviders = readPiAiProfiles(host)
      } catch {
        localProviders = new Map()
      }
      const next: PlatformModelSyncStatus['providers'] = []
      const ops: SettingsPathOp[] = []
      for (const item of raw) {
        const channel = recordOf(item)
        const key = stringOf(channel.key).trim()
        const baseUrl = stringOf(channel.baseUrl).trim()
        const apiKey = stringOf(channel.apiKey).trim()
        const models: string[] = Array.isArray(channel.models)
          ? channel.models.map(model => stringOf(model).trim()).filter(Boolean).slice(0, 200)
          : []
        // 平台为每个模型附带的细节（展示名、上下文、输出上限、模态）；旧平台没有这段时为空。
        const modelDetails = new Map<string, Record<string, unknown>>()
        for (const detail of Array.isArray(channel.modelDetails) ? channel.modelDetails : []) {
          const row = recordOf(detail)
          const id = stringOf(row.id).trim()
          if (id) modelDetails.set(id, row)
        }
        if (!key || !baseUrl || !apiKey) continue
        if (isAipddChannel(key, baseUrl)) {
          // Platform-only compute: no AIPDD row and no key write; the saved key stays.
          if (platformComputeOnly) continue
          await fillAipddKey(host, apiKey)
          if (!models.length) continue
          const grantModel = grantIsAipdd ? stringOf(grant.model).trim() : ''
          const merged = mergedModels(
            localProviders.get(AIPDD_PROVIDER_ID),
            grantModel ? [...models, grantModel] : models,
            modelDetails,
          )
          ops.push({
            op: 'set',
            path: ['providers', AIPDD_PROVIDER_ID],
            value: {
              displayName: AIPDD_DISPLAY_NAME,
              apiKeyEnv: AIPDD_KEY_REF,
              api: channel.protocol === 'anthropic' ? 'anthropic-messages' : 'openai-completions',
              baseURL: baseUrl,
              models: merged,
            },
          })
          next.push({
            id: AIPDD_PROVIDER_ID,
            key,
            name: AIPDD_DISPLAY_NAME,
            models: merged.map(item => stringOf(item.id)).filter(Boolean),
          })
          continue
        }
        if (!models.length) continue
        const ref = platformChannelKeyRef(key)
        try {
          await host.credentials.set(credentialRef(ref), apiKey)
        } catch (error) {
          // The key stays unwritten, so the provider row would be unusable: skip
          // this channel, but say which one so a broken credential store is visible.
          console.warn(`awbotdsh-api-link: could not store the key for channel ${key}, skipping it:`, error)
          continue
        }
        const id = platformProviderId(key)
        ops.push({
          op: 'set',
          path: ['providers', id],
          value: {
            displayName: `平台 · ${stringOf(channel.name) || key}`,
            apiKeyEnv: ref,
            api: channel.protocol === 'anthropic' ? 'anthropic-messages' : 'openai-completions',
            baseURL: baseUrl,
            models: models.map(model => modelEntryOf(model, modelDetails.get(model))),
          },
        })
        next.push({ id, key, name: stringOf(channel.name) || key, models })
      }
      // Keep the AIPDD grant row in the sync status even when its channel is absent.
      if (keepAipddRow && !next.some(row => row.id === AIPDD_PROVIDER_ID)) {
        const grantModel = stringOf(grant.model).trim()
        const models = mergedModels(
          localProviders.get(AIPDD_PROVIDER_ID),
          grantModel ? [grantModel] : [],
        ).map(item => stringOf(item.id)).filter(Boolean)
        if (models.length) {
          next.push({ id: AIPDD_PROVIDER_ID, key: AIPDD_PROVIDER_ID, name: AIPDD_DISPLAY_NAME, models })
        }
      }
      const nextIds = new Set(next.map(row => row.id))
      for (const old of previous.providers) {
        // The AIPDD grant keeps that row even when this list omits its channel.
        if (old.id === AIPDD_PROVIDER_ID && keepAipddRow) continue
        if (!nextIds.has(old.id)) ops.push({ op: 'unset', path: ['providers', old.id] })
      }
      // An AIPDD workbench grant never needs a second row.
      if (grantIsAipdd) ops.push({ op: 'unset', path: ['providers', PLATFORM_PROVIDER_ID] })
      if (ops.length) await host.settings.mutate('llm-pi-ai', ops)
      await repairDefaultModel(host)
      const staleRefs = previous.providers
        .filter(row => !(row.id === AIPDD_PROVIDER_ID && keepAipddRow) && !nextIds.has(row.id))
        .map(row => platformChannelKeyRef(row.key))
      for (const ref of staleRefs) {
        // Platform-only compute keeps the user's saved AIPDD credential.
        if (ref === AIPDD_KEY_REF) continue
        await host.credentials.unset(credentialRef(ref)).catch(() => undefined)
      }
      const syncedAt = new Date().toISOString()
      const defaults = modelDefaultsOf(data.defaults)
      await writeModelProviderManifest({ syncedAt, providers: next, defaults, platformComputeOnly })
      await mirrorPlatformComputeOnly(host, platformComputeOnly)
      this.state = { paired: true, syncedAt, providers: next, defaults, platformComputeOnly, error: '' }
    } catch (error: unknown) {
      this.state = {
        ...this.state,
        paired: true,
        error: stringOf(error instanceof Error ? error.message : error) || '同步失败',
      }
      this.options.logger.warn(`平台模型配置同步失败：${this.state.error}`)
    }
    return this.state
  }

  status(): PlatformModelSyncStatus {
    // Older builds cached a cold-start timing gap as a persistent error.
    if (this.state.error === '本地模型配置服务未就绪' && this.options.services()) {
      this.state = { ...this.state, error: '' }
    }
    return structuredClone(this.state)
  }

  /** Unbind/logout: remove every provider and credential this plugin created. */
  async clear(): Promise<void> {
    const previous = await readModelProviderManifest()
    const host = this.options.services()
    if (host && previous.providers.length) {
      const ops = previous.providers.map(row => ({ op: 'unset' as const, path: ['providers', row.id] }))
      await host.settings.mutate('llm-pi-ai', ops).catch(() => undefined)
      for (const row of previous.providers) {
        await host.credentials.unset(credentialRef(platformChannelKeyRef(row.key))).catch(() => undefined)
      }
    }
    await writeModelProviderManifest({ syncedAt: '', providers: [], defaults: {}, platformComputeOnly: false }).catch(() => undefined)
    this.state = { paired: false, syncedAt: '', providers: [], defaults: {}, platformComputeOnly: false, error: '' }
    this.lastSyncAt = 0
  }

  /** Ensure the single platform provider row exists for a workbench grant. */
  async applyGrant(grant: PlatformJson): Promise<void> {
    const host = this.options.services()
    if (host) await ensurePlatformProvider(host, this.options.account, grant, this.state.platformComputeOnly)
  }

  /** Heartbeat model grant (`model.json`), used by the phone settings endpoint. */
  async currentGrant(): Promise<{ baseUrl: string; protocol: string; apiKey: string; model: string } | null> {
    const grant = await this.readGrant()
    const baseUrl = stringOf(grant?.baseUrl).trim()
    const model = stringOf(grant?.model).trim()
    if (!baseUrl || !model) return null
    return { baseUrl, protocol: stringOf(grant?.protocol), apiKey: stringOf(grant?.apiKey), model }
  }

  /** Persist the heartbeat model grant. */
  async saveGrant(grant: PlatformJson): Promise<void> {
    await writeJson0600(modelGrantFile(), grant)
  }

  private async readGrant(): Promise<PlatformJson | null> {
    const parsed = await readJsonFile(modelGrantFile())
    return isRecord(parsed) ? parsed : null
  }
}
