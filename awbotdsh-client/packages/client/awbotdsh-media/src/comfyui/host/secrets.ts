import { randomUUID } from 'node:crypto'
import type { SecretRef } from './ports.js'

/**
 * A secret held for the lifetime of this process: the control-plane token is minted here, revealed
 * only to the adapter that needs it (the 0600 connection.json), and never becomes a settings field.
 */
export class ValueSecret implements SecretRef {
  readonly id: string
  readonly value: string

  constructor(id: string, value: string = randomUUID()) {
    if (!id) throw new Error('秘密必须有标识')
    this.id = id
    this.value = value
  }

  async reveal(): Promise<string> { return this.value }
}
