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
  error: string
}

/** Host service consumed by other plugins that need the platform default models. */
export interface PlatformModelService {
  sync(force?: boolean): Promise<PlatformModelSyncStatus>
  status(): PlatformModelSyncStatus
  defaults(): PlatformModelDefaults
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
