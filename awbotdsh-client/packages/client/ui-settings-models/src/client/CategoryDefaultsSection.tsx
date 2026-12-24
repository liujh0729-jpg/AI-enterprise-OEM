/**
 * Per-category model defaults editor, rendered in the Models page footer.
 *
 * The eleven categories are fixed: ten carry a default the user can set or
 * restore, and `other` only shows what the remaining capabilities fall back to.
 * The available models come from the page store's own provider rows: each
 * row's directory entry names its provider and display name, and the settings
 * namespace view behind it holds that route's profile, whose `models` list names
 * the models it serves. They are listed grouped by provider.
 *
 * Writes go through the `awbotdsh-api-link` settings form: `modelDefaults` is one
 * volatile field, so a change rewrites the whole record, and restoring a
 * category either writes the remainder or clears the field when none is left.
 */

import { useCallback, useId, useState } from 'react'
import type { ReactNode } from 'react'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import type { CategoryDefaultsKey } from './category-defaults-locales.ts'
import type { ModelsSettingsState, ProviderRow } from './store.ts'
import css from './CategoryDefaultsSection.module.css'

/** The `modelDefaults` field of the api-link settings namespace. */
export const MODEL_DEFAULTS_FIELD = 'modelDefaults'

/** One category default: the provider route and the model it serves. */
export interface ModelDefaultRef {
  readonly provider: string
  readonly model: string
}

/** The api-link section fields this editor reads and writes. */
export interface ModelDefaultsSettings {
  modelDefaults?: Record<string, ModelDefaultRef> | undefined
}

/**
 * The fixed category order. The last entry (`other`) is a display-only bucket
 * for capabilities no category covers.
 */
export const CATEGORY_KINDS = [
  'image', 'video', 'audio', 'music', 'text', 'vision', 'repair', 'embedding', 'enhance', 'threeD', 'other',
] as const

/** One listed category kind. */
export type CategoryKind = typeof CATEGORY_KINDS[number]

/**
 * Whether a kind can hold a default; `other` is display only.
 * @param kind - one listed category.
 * @returns false for the display-only bucket.
 */
export function kindHasDefault(kind: CategoryKind): boolean {
  return kind !== 'other'
}

/**
 * Exhaustiveness guard for the closed category union.
 * @param value - the unmatched discriminant.
 * @returns never; the union had no remaining member.
 */
function assertNever(value: never): never {
  throw new Error(`unhandled category kind: ${String(value)}`)
}

/**
 * Dictionary key naming one category.
 * @param kind - one listed category.
 * @returns the copy key of its label.
 */
export function kindLabelKey(kind: CategoryKind): CategoryDefaultsKey {
  switch (kind) {
    case 'image': return 'kindImage'
    case 'video': return 'kindVideo'
    case 'audio': return 'kindAudio'
    case 'music': return 'kindMusic'
    case 'text': return 'kindText'
    case 'vision': return 'kindVision'
    case 'repair': return 'kindRepair'
    case 'embedding': return 'kindEmbedding'
    case 'enhance': return 'kindEnhance'
    case 'threeD': return 'kindThreeD'
    case 'other': return 'other'
    default: return assertNever(kind)
  }
}

/** One provider group of the picker: the route, its display name, and its models. */
export interface ProviderModelGroup {
  readonly provider: string
  readonly displayName: string
  readonly models: readonly string[]
}

/** The capability a model id names; `other` is the fallback for unknown ids. */
export type ModelCapability = 'image' | 'video' | 'audio' | 'music' | 'asr' | 'vision' | 'text' | 'embedding' | 'enhance' | 'threeD' | 'other'

/**
 * Classify one model id into a capability by its name only (the catalog has no
 * modality field). Order matters: embedding ids often contain "text",
 * enhancement models may be image or video based, and 3D models often carry
 * "image" in their name, so all three are read first.
 * @param id - model id as the provider advertises it.
 * @returns the capability, or `other` when the id says nothing.
 */
export function capabilityOfModelId(id: string): ModelCapability {
  if (/embed|rerank/i.test(id)) return 'embedding'
  if (/upscale|super[-_ ]?res|enhance|martencode|topaz|seedvr|esrgan/i.test(id)) return 'enhance'
  // 3D model families (Hy3D / Hunyuan3D / Tripo / Meshy / …), read before the
  // image and video rules because 3D ids often contain "image". Never a bare
  // "3d" match: that is too broad, and the backend `kindFromName` agrees.
  if (/hy3d|hunyuan3d|tripo|meshy|trellis|rodin|sf3d|stable[-_ ]?fast[-_ ]?3d|image[-_ ]?to[-_ ]?3d/i.test(id)) return 'threeD'
  if (/whisper|transcrib|\basr\b/i.test(id)) return 'asr'
  if (/image|dall|flux|seedream|imagen|t2i/i.test(id)) return 'image'
  if (/video|veo|sora|kling|seedance|t2v|i2v/i.test(id)) return 'video'
  if (/music|suno|udio/i.test(id)) return 'music'
  if (/tts|speech|audio/i.test(id)) return 'audio'
  if (/chat|llm|gpt|gemini|claude|deepseek|qwen|glm|kimi|doubao|hunyuan/i.test(id)) {
    return /vision|vl|omni|multimodal|gpt-4o|gemini/i.test(id) ? 'vision' : 'text'
  }
  return 'other'
}

/**
 * Keep the groups whose models belong to one tab.
 * @param groups - the full provider groups.
 * @param kind - the open tab.
 * @returns groups restricted to that tab's capability; empty groups are dropped.
 */
export function groupsForKind(groups: readonly ProviderModelGroup[], kind: CategoryKind): ProviderModelGroup[] {
  if (kind === 'other') return [...groups]
  return groups.flatMap((group) => {
    const models = group.models.filter(model => capabilityOfModelId(model) === kind)
    return models.length === 0 ? [] : [{ ...group, models }]
  })
}

/** One model entry as a profile may spell it: an id string, or an object with an id. */
type ProfileModelEntry = string | { id?: string; name?: string }

/**
 * Read the models a profile lists: entries are id strings or objects carrying
 * an id, and a nameless entry is shown by its id. Blank ids are dropped.
 * @param value - the profile's `models` value, whatever the schema accepted.
 * @returns model ids in declaration order, without duplicates.
 */
export function profileModelIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const ids: string[] = []
  for (const entry of value as ProfileModelEntry[]) {
    const id = typeof entry === 'string' ? entry : entry.id
    if (typeof id !== 'string' || id.length === 0 || ids.includes(id)) continue
    ids.push(id)
  }
  return ids
}

/** The value at a path inside a namespace section, or undefined when the path breaks. */
function valueAtPath(value: unknown, path: readonly string[]): unknown {
  let node = value
  for (const key of path) {
    if (typeof node !== 'object' || node === null) return undefined
    node = Reflect.get(node, key)
  }
  return node
}

/**
 * The models one provider row serves, read from the namespace view behind it.
 * A row without a namespace (a live route no settings entry describes) has no
 * profile to read, so it contributes nothing.
 * @param row - one joined provider row.
 * @param namespaces - the page snapshot's namespace views by ns.
 * @returns the row's model ids.
 */
export function rowModelIds(row: ProviderRow, namespaces: ReadonlyMap<string, SettingsNamespaceView>): string[] {
  const namespace = namespaces.get(row.entry.settingsNs)
  if (namespace === undefined) return []
  const models = valueAtPath(namespace.value, [...row.entry.settingsPath, 'models'])
  return profileModelIds(models)
}

/**
 * Group the page's provider rows for the picker. Rows serving no model
 * contribute nothing; groups keep the page's row order.
 * @param rows - the page store's joined provider rows.
 * @param namespaces - the page snapshot's namespace views by ns.
 * @returns one group per provider that serves at least one model.
 */
export function providerGroups(
  rows: readonly ProviderRow[],
  namespaces: ReadonlyMap<string, SettingsNamespaceView>,
): ProviderModelGroup[] {
  return rows.flatMap((row) => {
    const models = rowModelIds(row, namespaces)
    return models.length === 0 ? [] : [{ provider: row.entry.provider, displayName: row.entry.displayName, models }]
  })
}

/**
 * The default of one kind, or undefined when it inherits.
 * @param defaults - the stored category defaults, if any.
 * @param kind - one listed category.
 * @returns the stored reference.
 */
export function defaultOf(
  defaults: Readonly<Record<string, ModelDefaultRef>> | undefined, kind: CategoryKind,
): ModelDefaultRef | undefined {
  return defaults?.[kind]
}

/**
 * A copy of the defaults record without one kind; the input is never mutated
 * because it is a published snapshot.
 * @param defaults - the stored category defaults.
 * @param kind - the category to drop.
 * @returns the remaining defaults.
 */
export function withoutKind(
  defaults: Readonly<Record<string, ModelDefaultRef>>, kind: CategoryKind,
): Record<string, ModelDefaultRef> {
  const next: Record<string, ModelDefaultRef> = {}
  for (const [key, value] of Object.entries(defaults)) if (key !== kind) next[key] = value
  return next
}

/** Injected dependencies of {@link CategoryDefaultsSection} (slot `inject`). */
export interface CategoryDefaultsSectionInjected {
  hooks: {
    /** Page snapshot: the provider rows and namespace views the picker reads. */
    models: HostObservable<ModelsSettingsState>
    /** The api-link settings form: `modelDefaults` and its write queue. */
    defaults: HostObservable<ConfigFormSnapshot<ModelDefaultsSettings>>
  }
  /** The settings form the writes go through (bound to the api-link namespace). */
  settings: Pick<ConfigForm<ModelDefaultsSettings>, 'set' | 'unset'>
}

/** Composed props of the footer contribution. */
export type CategoryDefaultsSectionProps =
  PropsRuntime<'settings.models.footer'>
  & PropsLocale<'settings.model-defaults'>
  & InjectFace<CategoryDefaultsSectionInjected>

/**
 * Render the category defaults editor.
 * @param props - footer owner state, injected settings sources, and copy.
 * @returns the editor, or null while the shell has not injected yet.
 */
export function CategoryDefaultsSection(props: CategoryDefaultsSectionProps): ReactNode {
  const { useModels, useDefaults, settings, t } = props
  if (useModels === undefined || useDefaults === undefined || settings === undefined || t === undefined) return null
  return <Loaded injected={{ useModels, useDefaults, settings, t }} />
}

function Loaded({ injected }: { injected: InjectFace<CategoryDefaultsSectionInjected> & PropsLocale<'settings.model-defaults'> }): ReactNode {
  const { useModels, useDefaults, settings, t } = injected
  const page = useModels(value => value)
  const form = useDefaults(value => value)
  const [busy, setBusy] = useState<CategoryKind | undefined>(undefined)
  const [failed, setFailed] = useState<CategoryKind | undefined>(undefined)
  const [active, setActive] = useState<CategoryKind>('image')
  const tabsId = useId()
  const tabId = (kind: CategoryKind): string => `${tabsId}-tab-${kind}`
  const panelId = (kind: CategoryKind): string => `${tabsId}-panel-${kind}`

  const defaults = form.value?.modelDefaults
  const groups = providerGroups(page.rows, page.namespaces)
  const readOnly = form.status === 'ready' && !form.writable

  /** Write the whole record: one field, so a partial write is not expressible. */
  const write = useCallback((kind: CategoryKind, next: Record<string, ModelDefaultRef> | undefined): void => {
    setBusy(kind)
    setFailed(undefined)
    const operation = next === undefined || Object.keys(next).length === 0
      ? settings.unset(MODEL_DEFAULTS_FIELD)
      : settings.set(MODEL_DEFAULTS_FIELD, next)
    void operation.then((accepted) => { if (!accepted) setFailed(kind) }, () => { setFailed(kind) })
      .finally(() => { setBusy(undefined) })
  }, [settings])

  return (
    <section className={css.section} aria-label={t('title')}>
      <div className={css.header}>
        <h3 className={css.title}>{t('title')}</h3>
        <p className={css.intro}>{t('intro')}</p>
      </div>
      {readOnly ? <p className={css.notice}>{t('readOnly')}</p> : null}
      {groups.length === 0
        ? <p className={css.empty}>{t('empty')}</p>
        : (
          <>
            <div className={css.tabs} role="tablist" aria-label={t('title')}>
              {CATEGORY_KINDS.map((kind) => {
                const count = groupsForKind(groups, kind).reduce((sum, group) => sum + group.models.length, 0)
                const marked = defaultOf(defaults, kind) !== undefined
                return (
                  <button
                    key={kind}
                    type="button"
                    id={tabId(kind)}
                    role="tab"
                    aria-selected={active === kind}
                    aria-controls={panelId(kind)}
                    className={active === kind ? css.tabActive : css.tab}
                    onClick={() => { setActive(kind) }}
                  >
                    {t(kindLabelKey(kind))}
                    <span className={css.tabCount}>{count}</span>
                    {marked ? <span className={css.tabDot} aria-hidden /> : null}
                  </button>
                )
              })}
            </div>
            <div
              id={panelId(active)}
              role="tabpanel"
              aria-labelledby={tabId(active)}
            >
              <CategoryGroup
                key={active}
                kind={active}
                groups={groupsForKind(groups, active)}
                current={defaultOf(defaults, active)}
                busy={busy === active}
                failed={failed === active}
                readOnly={readOnly}
                t={t}
                onPick={(ref) => { write(active, { ...defaults, [active]: ref }) }}
                // Restore only renders beside a current default, so the record
                // exists; the spread gives the helper a fresh object either way.
                onRestore={() => { write(active, withoutKind({ ...defaults }, active)) }}
              />
            </div>
          </>
        )}
    </section>
  )
}

/** One category card: its current default, then every model grouped by provider. */
function CategoryGroup({ kind, groups, current, busy, failed, readOnly, t, onPick, onRestore }: {
  readonly kind: CategoryKind
  readonly groups: readonly ProviderModelGroup[]
  readonly current: ModelDefaultRef | undefined
  readonly busy: boolean
  readonly failed: boolean
  readonly readOnly: boolean
  readonly t: (key: CategoryDefaultsKey, params?: Record<string, unknown>) => string
  readonly onPick: (ref: ModelDefaultRef) => void
  readonly onRestore: () => void
}): ReactNode {
  const actionable = kindHasDefault(kind)
  const label = t(kindLabelKey(kind))
  return (
    <div className={css.group} role="group" aria-label={label}>
      <div className={css.groupHead}>
        <h4 className={css.groupTitle}>{label}</h4>
        {!actionable
          ? <p className={css.groupHint}>{t('otherHint')}</p>
          : current === undefined
            ? <span className={css.inherited}>{t('inherited')}</span>
            : <span className={css.current}>{t('current', { model: current.model })}</span>}
      </div>
      {failed ? <p className={css.error} role="alert">{t('saveFailed')}</p> : null}
      <ul className={css.providers}>
        {groups.map(group => (
          <li key={group.provider}>
            <div className={css.providerName}>{group.displayName}</div>
            <ul className={css.models}>
              {group.models.map((model) => {
                const chosen = current?.provider === group.provider && current.model === model
                return (
                  <li key={`${group.provider}\n${model}`} className={css.model}>
                    <span className={css.modelName}>{model}</span>
                    {chosen
                      ? <span className={css.modelTag}>{t('current', { model })}</span>
                      : actionable
                        ? (
                          <button
                            type="button"
                            className={css.action}
                            aria-label={`${label}: ${t('setDefault')} ${model}`}
                            disabled={busy || readOnly}
                            onClick={() => { onPick({ provider: group.provider, model }) }}
                          >
                            {busy ? t('saving') : t('setDefault')}
                          </button>
                        )
                        : null}
                  </li>
                )
              })}
            </ul>
          </li>
        ))}
      </ul>
      {actionable && current !== undefined
        ? (
          <button
            type="button"
            className={css.action}
            aria-label={`${label}: ${t('restore')}`}
            disabled={busy || readOnly}
            onClick={onRestore}
          >
            {busy ? t('saving') : t('restore')}
          </button>
        )
        : null}
    </div>
  )
}
