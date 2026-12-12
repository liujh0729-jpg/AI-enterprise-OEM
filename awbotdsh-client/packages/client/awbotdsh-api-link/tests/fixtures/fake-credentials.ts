/** Test-only credentials provider: satisfies the injection without a file-backed store. */
import { Service } from '@deepseek-ai/cordis'

export default class FakeCredentials extends Service {
  static inject: string[] = []
  private readonly values = new Map<string, string>()

  constructor(ctx: ConstructorParameters<typeof Service>[0]) {
    super(ctx, 'credentials')
  }

  async resolve(ref: string): Promise<{ value: string; source: string } | undefined> {
    const value = this.values.get(ref)
    return value === undefined ? undefined : { value, source: 'test' }
  }

  async describe(ref: string): Promise<{ configured: boolean; writable: boolean }> {
    return { configured: this.values.has(ref), writable: true }
  }

  async set(ref: string, value: string): Promise<void> {
    this.values.set(ref, value)
  }

  async unset(ref: string): Promise<void> {
    this.values.delete(ref)
  }
}
