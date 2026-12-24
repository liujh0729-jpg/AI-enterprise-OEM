/** Release-page update notice for builds that sealed no updater feed. */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app, clipboard, dialog, Notification, shell, type MessageBoxOptions, type MessageBoxReturnValue } from 'electron'
import { formatDesktopMessage, type DesktopMessages } from './locale.ts'
import { checkLatestRelease, releaseNotesSummary, releaseUpdates, type ReleaseInstalledVersions, type ReleaseUpdate } from './update-release.ts'

/** Directory inside the bundled-extension root holding one extension's `manifest.json`. */
const extensionDirectories: Readonly<Record<'enterprise', string>> = {
  enterprise: 'aipdd-enterprise',
}

/** Automatic checks are quiet between releases; one reminder per version survives restarts. */
export const RELEASE_NOTICE_INTERVAL_MS = 86_400_000

/** Options for one release notice. */
export interface DesktopReleaseNoticeOptions {
  /** Whether this process should consult the release repository instead of a packaged feed. */
  readonly enabled: () => boolean
  readonly locale: () => { readonly messages: DesktopMessages }
  readonly repository: string
  /** Candidate directories holding the bundled extensions; the first that exists is read. */
  readonly extensionRoots: readonly string[]
  readonly markerDirectory: string
  readonly fetchImpl?: typeof fetch
  readonly now?: () => number
  readonly show?: (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>
  readonly open?: (url: string) => Promise<void>
}

/**
 * Read one extension's version from its manifest; an unreadable or unversioned manifest reports no version.
 * @param file - Absolute `manifest.json` path.
 * @returns The trimmed `version` field, or undefined.
 */
async function readManifestVersion(file: string): Promise<string | undefined> {
  let raw: string
  try { raw = await readFile(file, 'utf8') } catch { return undefined }
  let manifest: unknown
  try { manifest = JSON.parse(raw) } catch { return undefined }
  if (typeof manifest !== 'object' || manifest === null) return undefined
  const version = (manifest as Record<string, unknown>).version
  return typeof version === 'string' && version.trim() !== '' ? version.trim() : undefined
}

/** Presents the newest published release as links; it never downloads or installs. */
export class DesktopReleaseNotice {
  private nextAutomaticCheck = -Infinity

  /** @param options - Enablement gate, copy source, release repository, and test seams. */
  constructor(private readonly options: DesktopReleaseNoticeOptions) {}

  /**
   * Report the newest release to a user who asked for it, then act on the chosen button.
   * @returns Resolution once the dialog answer is handled; disabled processes do nothing.
   */
  async checkManual(): Promise<void> {
    if (!this.options.enabled()) return
    const messages = this.options.locale().messages
    const title = messages.updateCheckTitle
    const result = await checkLatestRelease(this.options.repository, this.options.fetchImpl)
    if (result.kind === 'failure') {
      const message = result.reason === 'network' ? messages.releaseCheckNetworkFailed : messages.releaseCheckFailed
      await this.dialog({ type: 'warning', title, message, buttons: [messages.releasePage, messages.later], cancelId: 1 },
        [() => this.browse(`${this.releasesBase()}/releases`)])
      return
    }
    const installed = await this.installedVersions()
    const updates = releaseUpdates(result.release, installed, process.platform)
    if (updates.length === 0) {
      await this.dialog({ type: 'info', title, message: messages.updateCurrent,
        detail: formatDesktopMessage(messages.updateCurrentDetail, { version: installed.client ?? '' }),
        buttons: [messages.updateAcknowledge], cancelId: 0 }, [])
      return
    }
    const client = updates.find(update => update.id === 'client')
    const copy = async (): Promise<void> => {
      await clipboard.writeText(updates.map(update => update.downloadUrl).join('\n'))
    }
    const browseRelease = () => this.browse(result.release.pageUrl)
    const actions = client === undefined
      ? [copy, browseRelease]
      : [() => this.browse(client.downloadUrl), copy, browseRelease]
    const buttons = client === undefined
      ? [messages.mandatoryCopy, messages.releasePage, messages.later]
      : [messages.updateDownload, messages.mandatoryCopy, messages.releasePage, messages.later]
    const notes = releaseNotesSummary(result.release.releaseNotes)
    const notesSection = notes === undefined
      ? messages.releaseNotesUnavailable
      : `${messages.releaseNotesHeading}\n${notes}`
    await this.dialog({ type: 'info', title, message: messages.releaseUpdatesFound,
      detail: `${updates.map(update => this.line(update, installed, messages)).join('\n')}\n\n${notesSection}`,
      buttons, defaultId: 0, cancelId: buttons.length - 1 }, actions)
  }

  /**
   * Remind once per published client version when no packaged feed answers checks.
   * @returns Resolution when this round finished, including when nothing was due.
   */
  async checkAutomatic(): Promise<void> {
    if (!this.options.enabled()) return
    const now = this.options.now?.() ?? Date.now()
    if (now < this.nextAutomaticCheck) return
    this.nextAutomaticCheck = now + RELEASE_NOTICE_INTERVAL_MS
    const result = await checkLatestRelease(this.options.repository, this.options.fetchImpl)
    if (result.kind !== 'release') return
    const client = releaseUpdates(result.release, await this.installedVersions(), process.platform)
      .find(update => update.id === 'client')
    if (client === undefined || existsSync(this.markerPath(client.version))) return
    this.markAcknowledged(client.version)
    this.remind(client, result.release.releaseNotes, this.options.locale().messages)
  }

  private remind(update: ReleaseUpdate, releaseNotes: string | undefined, messages: DesktopMessages): void {
    if (!Notification.isSupported()) return
    const available = formatDesktopMessage(messages.updateAvailable, { version: update.version })
    const summary = releaseNotesSummary(releaseNotes)
    const notification = new Notification({ title: messages.updateTitle,
      body: summary === undefined ? available : `${available}\n${summary}`, silent: true })
    notification.once('click', () => { void this.browse(update.downloadUrl) })
    notification.show()
  }

  private line(update: ReleaseUpdate, installed: ReleaseInstalledVersions, messages: DesktopMessages): string {
    const name = { client: messages.releaseComponentClient, enterprise: messages.releaseComponentEnterprise }[update.id]
    return formatDesktopMessage(messages.releaseComponentLine,
      { name, current: installed[update.id] ?? '', latest: update.version })
  }

  private async installedVersions(): Promise<ReleaseInstalledVersions> {
    const root = this.options.extensionRoots.find(directory => existsSync(directory))
    const client = app.getVersion()
    if (root === undefined) return { client }
    return {
      client,
      enterprise: await readManifestVersion(join(root, extensionDirectories.enterprise, 'manifest.json')),
    }
  }

  private markerPath(version: string): string {
    return join(this.options.markerDirectory, `release-notice-${version.replace(/[^0-9A-Za-z._-]/gu, '')}`)
  }

  private markAcknowledged(version: string): void {
    const file = this.markerPath(version)
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, '')
    } catch (error) { console.warn('desktop release: reminder acknowledgement was not recorded', error) }
  }

  private releasesBase(): string {
    return `https://github.com/${this.options.repository}`
  }

  private async browse(url: string): Promise<void> {
    try { await (this.options.open?.(url) ?? shell.openExternal(url)) }
    catch (error) { console.warn('desktop release: download link did not open', error) }
  }

  private async dialog(options: MessageBoxOptions, actions: readonly (() => Promise<void>)[]): Promise<void> {
    const show = this.options.show ?? (async value => dialog.showMessageBox(value))
    const { response } = await show(options)
    const action = actions[response]
    if (action !== undefined) await action()
  }
}
