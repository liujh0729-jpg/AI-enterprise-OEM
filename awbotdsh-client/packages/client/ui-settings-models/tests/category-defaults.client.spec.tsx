// @vitest-environment jsdom
/** Category defaults editor: current-default display, writes, restore, and the display-only bucket. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import {
  CATEGORY_KINDS, CategoryDefaultsSection, capabilityOfModelId, defaultOf, groupsForKind, kindHasDefault,
  kindLabelKey, profileModelIds, providerGroups, rowModelIds, withoutKind,
} from '../src/client/CategoryDefaultsSection.tsx'
import type {
  CategoryDefaultsSectionProps, ModelDefaultRef, ModelDefaultsSettings,
} from '../src/client/CategoryDefaultsSection.tsx'
import type { ModelsSettingsState, ProviderRow } from '../src/client/store.ts'
import { en } from '../src/client/category-defaults-locales.ts'
import type { CategoryDefaultsKey } from '../src/client/category-defaults-locales.ts'

afterEach(cleanup)

/** Translate one dictionary key, filling `{name}` placeholders like the locale runtime. */
const t = (key: CategoryDefaultsKey, params?: Record<string, unknown>): string => {
  const template: string = en[key]
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => String(params[name] ?? match))
}

/** One settings namespace view holding a provider profile. */
function namespaceView(ns: string, value: Record<string, unknown>): SettingsNamespaceView {
  return {
    ns, schema: {}, value, autoGenerate: true, applies: 'live' as const, secrets: [], revision: 0,
  } as SettingsNamespaceView
}

/** One joined provider row at a settings address. */
function providerRow(provider: string, displayName: string, settingsNs: string, settingsPath: string[]): ProviderRow {
  return {
    entry: { provider, displayName, settingsNs, settingsPath, active: true },
    configured: true,
    removable: false,
    adapterNs: settingsNs,
    apiKeyEnv: undefined,
    credential: undefined,
  }
}

/** A page snapshot listing two providers, one with two models and one with one. */
function pageState(): ModelsSettingsState {
  return {
    status: 'ready',
    error: null,
    credentialError: null,
    writable: true,
    rows: [
      providerRow('openai', 'OpenAI', 'llm-pi-ai', ['providers', 'openai']),
      providerRow('deepseek-official', 'DeepSeek', 'llm-deepseek', []),
      providerRow('bare', 'Bare', 'llm-bare', ['profiles', 'bare']),
    ],
    namespaces: new Map([
      ['llm-pi-ai', namespaceView('llm-pi-ai', {
        providers: {
          openai: {
            models: [
              { id: 'gpt-5', name: 'GPT-5' }, { id: 'gpt-5-mini' }, 'gpt-4o', 'dall-e-3', 'sora-2', 'tts-1',
              'suno-v4', 'text-embedding-3-large', 'topaz-upscale', 'whisper-1', { id: 'gpt-5' }, { name: 'nameless' }, '',
            ],
          },
        },
      })],
      ['llm-deepseek', namespaceView('llm-deepseek', { models: [{ id: 'deepseek-v4-flash' }] })],
      // A profile at a path whose parent is not an object: the read stops there.
      ['llm-bare', namespaceView('llm-bare', { profiles: 'not-a-profile' })],
    ]),
  }
}

/** One settings form over a fixed snapshot, with scripted writes. */
function settingsForm(
  value: ModelDefaultsSettings | undefined,
  options: {
    status?: ConfigFormSnapshot<ModelDefaultsSettings>['status']
    writable?: boolean
    set?: (field: string, next: unknown) => Promise<boolean>
    unset?: (field: string) => Promise<boolean>
  } = {},
) {
  const store = createSnapshotStore<ConfigFormSnapshot<ModelDefaultsSettings>>({
    status: options.status ?? 'ready',
    value,
    base: undefined,
    user: undefined,
    revision: 1,
    writable: options.writable ?? true,
  })
  const set = vi.fn(options.set ?? (() => Promise.resolve(true)))
  const unset = vi.fn(options.unset ?? (() => Promise.resolve(true)))
  return { store, set, unset, form: { getSnapshot: () => store.getSnapshot(), subscribe: store.subscribe, mutate: vi.fn(), set, unset } }
}

/** Mount the editor over one page snapshot and one settings form. */
function mount(
  page: ModelsSettingsState = pageState(),
  form: ReturnType<typeof settingsForm> = settingsForm({ modelDefaults: {} }),
) {
  const pageStore = createSnapshotStore(page)
  const props = {
    useModels: bindSnapshotSelector(pageStore),
    useDefaults: bindSnapshotSelector(form.store),
    settings: form.form,
    t,
  } as unknown as CategoryDefaultsSectionProps
  const view = render(<CategoryDefaultsSection {...props} />)
  return { ...view, ...form, pageStore }
}

/** Open one category tab and return its panel (the `group` role). */
function openTab(label: string): HTMLElement {
  fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${label}`) }))
  return screen.getByRole('group', { name: label })
}

/** The card of the currently open category, by its visible label. */
function card(label: string): HTMLElement {
  return screen.getByRole('group', { name: label })
}

describe('category default reads', () => {
  it('names every fixed category, with only `other` display-only', () => {
    expect(CATEGORY_KINDS).toEqual([
      'image', 'video', 'audio', 'music', 'text', 'vision', 'repair', 'embedding', 'enhance', 'threeD', 'other',
    ])
    for (const kind of CATEGORY_KINDS) {
      expect(en[kindLabelKey(kind)]).toBeTruthy()
      expect(kindHasDefault(kind)).toBe(kind !== 'other')
    }
    expect(() => kindLabelKey('bogus' as never)).toThrow('unhandled category kind: bogus')
  })

  it('reads model ids from a profile list, dropping blanks, duplicates, and nameless entries', () => {
    expect(profileModelIds([{ id: 'a' }, 'b', 'a', { name: 'x' }, '', 3])).toEqual(['a', 'b'])
    expect(profileModelIds(undefined)).toEqual([])
    expect(profileModelIds('a')).toEqual([])
  })

  it('groups the page rows by provider and skips routes with no readable models', () => {
    const state = pageState()
    expect(providerGroups(state.rows, state.namespaces)).toEqual([
      {
        provider: 'openai', displayName: 'OpenAI',
        models: ['gpt-5', 'gpt-5-mini', 'gpt-4o', 'dall-e-3', 'sora-2', 'tts-1', 'suno-v4', 'text-embedding-3-large', 'topaz-upscale', 'whisper-1'],
      },
      { provider: 'deepseek-official', displayName: 'DeepSeek', models: ['deepseek-v4-flash'] },
    ])
    expect(rowModelIds(state.rows[2]!, state.namespaces)).toEqual([])
    // A route with no settings namespace behind it has no profile to read.
    expect(rowModelIds(providerRow('live', 'Live', '', []), state.namespaces)).toEqual([])
  })

  it('classifies 3D model ids as `threeD` without pulling image models in', () => {
    expect(capabilityOfModelId('hy3d-2.1')).toBe('threeD')
    expect(capabilityOfModelId('hunyuan3d-2')).toBe('threeD')
    expect(capabilityOfModelId('tripo-v2')).toBe('threeD')
    expect(capabilityOfModelId('stable-fast-3d')).toBe('threeD')
    expect(capabilityOfModelId('image-to-3d-v1')).toBe('threeD')
    expect(capabilityOfModelId('seedream-4.0')).toBe('image')
    expect(capabilityOfModelId('dall-e-3')).toBe('image')
    expect(capabilityOfModelId('topaz-upscale')).toBe('enhance')
    expect(capabilityOfModelId('text-embedding-3-large')).toBe('embedding')
  })

  it('groups 3D models under the threeD tab only', () => {
    const groups = [
      {
        provider: 'dsh', displayName: 'DSH',
        models: ['hy3d-2.1', 'hunyuan3d-2', 'tripo-v2', 'seedream-4.0', 'topaz-upscale'],
      },
    ]
    expect(groupsForKind(groups, 'threeD')).toEqual([
      { provider: 'dsh', displayName: 'DSH', models: ['hy3d-2.1', 'hunyuan3d-2', 'tripo-v2'] },
    ])
    expect(groupsForKind(groups, 'image')).toEqual([
      { provider: 'dsh', displayName: 'DSH', models: ['seedream-4.0'] },
    ])
    expect(groupsForKind(groups, 'enhance')).toEqual([
      { provider: 'dsh', displayName: 'DSH', models: ['topaz-upscale'] },
    ])
  })

  it('reads and removes one category without mutating the published record', () => {
    const defaults: Record<string, ModelDefaultRef> = { text: { provider: 'a', model: 'm' }, image: { provider: 'b', model: 'n' } }
    expect(defaultOf(defaults, 'text')).toEqual({ provider: 'a', model: 'm' })
    expect(defaultOf(undefined, 'text')).toBeUndefined()
    const rest = withoutKind(defaults, 'text')
    expect(rest).toEqual({ image: { provider: 'b', model: 'n' } })
    expect(defaults).toHaveProperty('text')
  })
})

describe('CategoryDefaultsSection', () => {
  it('renders nothing before the slot injects its dependencies', () => {
    render(<CategoryDefaultsSection {...{} as CategoryDefaultsSectionProps} />)
    expect(document.body.textContent).toBe('')
  })

  it('shows one tab per category and lists only that category\'s models', () => {
    mount(pageState(), settingsForm({ modelDefaults: { image: { provider: 'openai', model: 'dall-e-3' } } }))
    expect(screen.getByText(en.title)).toBeTruthy()
    expect(screen.getByText(en.intro)).toBeTruthy()
    expect(screen.getAllByRole('tab')).toHaveLength(CATEGORY_KINDS.length)
    // Each tab names the panel it controls, and the open panel names its tab.
    const imageTab = screen.getByRole('tab', { name: new RegExp(`^${en.kindImage}`) })
    const panel = screen.getByRole('tabpanel')
    expect(imageTab.getAttribute('aria-controls')).toBe(panel.id)
    expect(panel.getAttribute('aria-labelledby')).toBe(imageTab.id)
    const image = card(en.kindImage)
    expect(within(image).getAllByText('Default: dall-e-3')).toHaveLength(2)
    expect(within(image).getByText('OpenAI')).toBeTruthy()
    // A text provider's chat model never leaks into the image tab.
    expect(within(image).queryByText('DeepSeek')).toBeNull()
    expect(within(image).queryByText('deepseek-v4-flash')).toBeNull()
    expect(within(image).queryByText('gpt-5')).toBeNull()
    // The chosen model shows a tag instead of a set action.
    expect(within(image).getByText('Default: dall-e-3', { selector: 'span[class*="modelTag"]' })).toBeTruthy()
    expect(within(image).queryByRole('button', { name: `${en.kindImage}: ${en.setDefault} dall-e-3` })).toBeNull()
    // A video model stays out of the image tab too.
    expect(within(image).queryByText('sora-2')).toBeNull()
    // Only a category with a default offers restore.
    expect(within(image).getByRole('button', { name: `${en.kindImage}: ${en.restore}` })).toBeTruthy()
    const text = openTab(en.kindText)
    expect(within(text).getByText('deepseek-v4-flash')).toBeTruthy()
    expect(within(text).queryByText('dall-e-3')).toBeNull()
    expect(within(text).getByText(en.inherited)).toBeTruthy()
    expect(within(text).queryByRole('button', { name: `${en.kindText}: ${en.restore}` })).toBeNull()
  })

  it('shows the 3D model tab and lists only 3D models in it', () => {
    const state = pageState()
    state.namespaces.get('llm-pi-ai')!.value = {
      providers: {
        openai: { models: [{ id: 'gpt-5' }, 'seedream-4.0', 'hy3d-2.1', 'tripo-v2'] },
      },
    }
    mount(state, settingsForm({ modelDefaults: { threeD: { provider: 'openai', model: 'hy3d-2.1' } } }))
    expect(screen.getAllByRole('tab')).toHaveLength(CATEGORY_KINDS.length)
    expect(screen.getByRole('tab', { name: new RegExp(`^${en.kindThreeD}`) })).toBeTruthy()
    const threeD = openTab(en.kindThreeD)
    expect(within(threeD).getByText('hy3d-2.1')).toBeTruthy()
    expect(within(threeD).getByText('tripo-v2')).toBeTruthy()
    expect(within(threeD).queryByText('seedream-4.0')).toBeNull()
    expect(within(threeD).queryByText('gpt-5')).toBeNull()
    expect(within(threeD).getByRole('button', { name: `${en.kindThreeD}: ${en.restore}` })).toBeTruthy()
    // A 3D model never leaks into the image tab.
    const image = openTab(en.kindImage)
    expect(within(image).getByText('seedream-4.0')).toBeTruthy()
    expect(within(image).queryByText('hy3d-2.1')).toBeNull()
  })

  it('shows the display-only bucket without any default action', () => {
    mount(pageState(), settingsForm({ modelDefaults: { text: { provider: 'openai', model: 'gpt-5' } } }))
    const other = openTab(en.other)
    expect(within(other).getByText(en.otherHint)).toBeTruthy()
    expect(within(other).queryByRole('button')).toBeNull()
    expect(within(other).queryByText(en.inherited)).toBeNull()
  })

  it('writes the whole record when setting a default', async () => {
    const h = mount(pageState(), settingsForm({ modelDefaults: { text: { provider: 'a', model: 'm' } } }))
    await act(async () => {
      screen.getByRole('button', { name: `${en.kindImage}: ${en.setDefault} dall-e-3` }).click()
    })
    expect(h.set).toHaveBeenCalledWith('modelDefaults', {
      text: { provider: 'a', model: 'm' },
      image: { provider: 'openai', model: 'dall-e-3' },
    })
  })

  it('restores inheritance by rewriting the remainder, or clearing the field when empty', async () => {
    const two = mount(pageState(), settingsForm({
      modelDefaults: { image: { provider: 'openai', model: 'gpt-5' }, text: { provider: 'a', model: 'm' } },
    }))
    await act(async () => {
      screen.getByRole('button', { name: `${en.kindImage}: ${en.restore}` }).click()
    })
    expect(two.set).toHaveBeenCalledWith('modelDefaults', { text: { provider: 'a', model: 'm' } })
    cleanup()
    const one = mount(pageState(), settingsForm({ modelDefaults: { image: { provider: 'openai', model: 'dall-e-3' } } }))
    await act(async () => {
      screen.getByRole('button', { name: `${en.kindImage}: ${en.restore}` }).click()
    })
    expect(one.set).not.toHaveBeenCalled()
    expect(one.unset).toHaveBeenCalledWith('modelDefaults')
  })

  it('keeps the action busy until the write settles', async () => {
    let resolveWrite!: (accepted: boolean) => void
    const h = mount(pageState(), settingsForm({ modelDefaults: {} }, {
      set: () => new Promise<boolean>((resolve) => { resolveWrite = resolve }),
    }))
    openTab(en.kindVideo)
    const action = screen.getByRole('button', { name: `${en.kindVideo}: ${en.setDefault} sora-2` })
    await act(async () => { action.click() })
    expect(screen.getByRole('button', { name: `${en.kindVideo}: ${en.setDefault} sora-2` }).textContent).toBe(en.saving)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: `${en.kindVideo}: ${en.setDefault} sora-2` }).disabled).toBe(true)
    await act(async () => {
      resolveWrite(true)
      await Promise.resolve()
    })
    expect(h.set).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: `${en.kindVideo}: ${en.setDefault} sora-2` }).textContent).toBe(en.setDefault)
  })

  it('reports a refused write on its category', async () => {
    mount(pageState(), settingsForm({ modelDefaults: {} }, { set: () => Promise.resolve(false) }))
    openTab(en.kindAudio)
    await act(async () => {
      screen.getByRole('button', { name: `${en.kindAudio}: ${en.setDefault} tts-1` }).click()
    })
    expect(screen.getByRole('alert').textContent).toBe(en.saveFailed)
    expect(within(card(en.kindAudio)).getByRole('alert')).toBeTruthy()
  })

  it('reports a failed write the same way and clears the error on the next attempt', async () => {
    const set = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(true)
    mount(pageState(), settingsForm({ modelDefaults: {} }, { set: () => set() }))
    openTab(en.kindMusic)
    await act(async () => {
      screen.getByRole('button', { name: `${en.kindMusic}: ${en.setDefault} suno-v4` }).click()
    })
    expect(within(card(en.kindMusic)).getByRole('alert')).toBeTruthy()
    await act(async () => {
      screen.getByRole('button', { name: `${en.kindMusic}: ${en.setDefault} suno-v4` }).click()
    })
    expect(within(card(en.kindMusic)).queryByRole('alert')).toBeNull()
  })

  it('disables every action on a read-only document and says so', () => {
    mount(pageState(), settingsForm({ modelDefaults: { image: { provider: 'openai', model: 'dall-e-3' } } }, { writable: false }))
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: `${en.kindImage}: ${en.restore}` }).disabled).toBe(true)
    openTab(en.kindVideo)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: `${en.kindVideo}: ${en.setDefault} sora-2` }).disabled).toBe(true)
  })

  it('waits for the form value before claiming read-only', () => {
    mount(pageState(), settingsForm(undefined, { status: 'loading', writable: false }))
    expect(screen.queryByText(en.readOnly)).toBeNull()
    openTab(en.kindVideo)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: `${en.kindVideo}: ${en.setDefault} sora-2` }).disabled).toBe(false)
  })

  it('shows an empty state when no provider serves a model', () => {
    mount({ ...pageState(), rows: [] })
    expect(screen.getByText(en.empty)).toBeTruthy()
    expect(screen.queryByRole('group')).toBeNull()
  })
})
