/**
 * Composition facade for the platform products that share one account session.
 *
 * The facade is the only place that wires account state to model channels,
 * phone ledgers, assets, feedback and command execution. Each product keeps
 * its own implementation; this file preserves the historical `LinkStore`
 * surface for callers and tests while the domains stay independently testable.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteControl } from '../integrations/remote-control.ts'
import type { TaskBoard } from '../tasks/board.ts'
import { PlatformAssetStore } from '../assets/platform.ts'
import { FeedbackClient } from '../inbox/feedback.ts'
import { ModelChannelSync } from '../models/channels.ts'
import type { PlatformModelSyncStatus } from '../models/types.ts'
import { PlatformCommands } from './commands.ts'
import { PhoneLedger } from './phones.ts'
import { AccountStore } from './store.ts'

export interface LinkStoreOptions {
  /** Current Remote control surface; defaults to "not ready". */
  remote?: () => RemoteControl | undefined
  /** Context carrying settings/credentials; defaults to "not injected yet". */
  services?: () => Context | null
  logger?: { info(message: string): void; warn(message: string): void }
}

export class LinkStore {
  readonly account: AccountStore
  readonly models: ModelChannelSync
  readonly phoneLedger: PhoneLedger
  readonly assets: PlatformAssetStore
  readonly feedback: FeedbackClient
  private commands: PlatformCommands | undefined

  constructor(_board: TaskBoard, options: LinkStoreOptions = {}) {
    const logger = options.logger ?? { info: () => undefined, warn: () => undefined }
    const services = options.services ?? (() => null)
    this.account = new AccountStore({
      remote: options.remote ?? (() => undefined),
      onInvalidated: () => {
        this.commands?.stopAll()
        void this.models.clear()
      },
    })
    this.models = new ModelChannelSync({ account: this.account, services, logger })
    this.phoneLedger = new PhoneLedger(this.account)
    this.assets = new PlatformAssetStore(this.account)
    this.feedback = new FeedbackClient(this.account)
  }

  /** Attach the command channel once its context is available. */
  attachCommands(commands: PlatformCommands): void {
    this.commands = commands
  }

  async init(): Promise<void> {
    await this.account.init()
  }

  reload(): Promise<void> {
    return this.account.reload()
  }

  status(): Record<string, unknown> {
    return this.account.status()
  }

  currentBinding() {
    return this.account.currentBinding()
  }

  refreshProfile(): Promise<void> {
    return this.account.refreshProfile()
  }

  session() {
    return this.account.session()
  }

  async claim(baseUrl: unknown, code: unknown) {
    const status = await this.account.claim(baseUrl, code)
    await this.models.applyGrant({})
    void this.models.sync(true)
    this.commands?.start()
    return status
  }

  async login(baseUrl: unknown, username: unknown, password: unknown) {
    const status = await this.account.login(baseUrl, username, password)
    await this.models.applyGrant({})
    void this.models.sync(true)
    this.commands?.start()
    return status
  }

  async switchServer(baseUrl: unknown) {
    this.commands?.stopHeartbeat()
    const status = await this.account.switchServer(baseUrl)
    if (this.account.paired) {
      void this.models.sync(true)
      this.commands?.start()
    }
    return status
  }

  async unbind() {
    this.commands?.stopAll()
    const status = await this.account.unbind()
    await this.models.clear()
    if (this.account.paired) {
      void this.models.sync(true)
      this.commands?.start()
    }
    return status
  }

  async logout() {
    this.commands?.stopAll()
    const status = await this.account.logout()
    await this.models.clear()
    return status
  }

  sendPhoneTask(instruction: unknown, signal?: AbortSignal) {
    return this.phoneLedger.sendPhoneTask(instruction, signal)
  }

  createQr() {
    return this.phoneLedger.createQr()
  }

  phones() {
    return this.phoneLedger.phones()
  }

  sendPhone(hostId: unknown, text: unknown) {
    return this.phoneLedger.sendPhone(hostId, text)
  }

  deletePhone(hostId: unknown) {
    return this.phoneLedger.deletePhone(hostId)
  }

  proxyPhoneClaim(hostPeerId: string, peerName: string, platform: string) {
    return this.phoneLedger.proxyPhoneClaim(hostPeerId, peerName, platform)
  }

  syncModelChannels(force: boolean = false): Promise<PlatformModelSyncStatus> {
    return this.models.sync(force)
  }

  modelSyncStatus(): PlatformModelSyncStatus {
    return this.models.status()
  }

  clearModelChannels(): Promise<void> {
    return this.models.clear()
  }

  currentModelGrant() {
    return this.models.currentGrant()
  }

  listAssets(query: { page: number; pageSize: number; type?: string; keyword?: string }) {
    return this.assets.list(query)
  }

  removeAsset(id: number) {
    return this.assets.remove(id)
  }

  assetStatus() {
    return this.assets.status()
  }

  uploadAsset(input: { path: string; filename?: string; name?: string; type?: string }) {
    return this.assets.upload(input)
  }

  suggest(module: unknown, content: unknown, clientRequestId: unknown) {
    return this.feedback.submit(module, content, clientRequestId)
  }

  cancelPlatform(commandCode: string): void {
    this.commands?.cancelPlatform(commandCode)
  }

  reportPlatformOutcome(commandCode: string, status: 'done' | 'failed', text = ''): Promise<void> {
    return this.commands?.reportPlatformOutcome(commandCode, status, text) ?? Promise.resolve()
  }

  stopAll(): void {
    this.commands?.stopAll()
  }

  get paired(): boolean {
    return this.account.paired
  }
}
