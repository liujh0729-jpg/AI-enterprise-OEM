/**
 * Platform model-channel read model: what the platform's model settings became
 * on this machine, plus the per-capability default model keys.
 */
import { recordOf, stringOf } from '../core/json.ts'

/** Per-capability default model keys configured on the platform. */
export type PlatformModelDefaults = Partial<Record<'text' | 'vision' | 'image' | 'video' | 'asr' | 'audio', string>>

export interface PlatformModelSyncStatus {
  paired: boolean
  syncedAt: string
  providers: Array<{ id: string; key: string; name: string; models: string[] }>
  /** Platform model settings, grouped by capability. */
  defaults: PlatformModelDefaults
  /** Platform says only the compute it hands out (model plaza) may be used. */
  platformComputeOnly: boolean
  error: string
}

/** Host service consumed by other plugins that need the platform default models. */
export interface PlatformModelService {
  sync(force?: boolean): Promise<PlatformModelSyncStatus>
  status(): PlatformModelSyncStatus
  defaults(): PlatformModelDefaults
  /** Whether the platform restricts this host to platform-issued compute. */
  platformComputeOnly(): boolean
}

/** Every category default key published by 设置 → 模型. */
export const MODEL_DEFAULT_KINDS = [
  'text', 'vision', 'image', 'video', 'audio', 'asr', 'music', 'repair', 'embedding', 'enhance', 'threeD',
] as const

export type ModelDefaultKind = typeof MODEL_DEFAULT_KINDS[number]

/** One category default: the provider (channel) and the model id. */
export interface ModelDefaultRef {
  readonly provider: string
  readonly model: string
}

/** Read-only category defaults service consumed by awbotdsh-media. */
export interface ModelDefaultsService {
  /** @param kind - category key; invalid keys have no default. */
  get(kind: string): ModelDefaultRef | null
  /** Snapshot of every configured category default. */
  describe(): Record<string, ModelDefaultRef>
}

export function modelDefaultsOf(value: unknown): PlatformModelDefaults {
  const raw = recordOf(value)
  const out: PlatformModelDefaults = {}
  for (const key of ['text', 'vision', 'image', 'video', 'asr', 'audio'] as const) {
    const model = stringOf(raw[key]).trim()
    if (model) out[key] = model
  }
  return out
}
