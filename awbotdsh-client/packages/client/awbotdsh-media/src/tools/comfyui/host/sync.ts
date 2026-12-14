/** One shared workflow channel: the last accepted graph and who published it. */
interface SyncChannel {
  revision: number
  workflow: SyncWorkflow | null
  author: string | null
  fingerprint?: string | undefined
}

/** The subset of a ComfyUI workflow the sync channel compares. */
export interface SyncWorkflow {
  nodes?: unknown[]
  links?: unknown[]
  [key: string]: unknown
}

export interface SyncRequest {
  clientId?: string
  workflowKey?: string
  revision?: number
  workflow?: SyncWorkflow | null
  fingerprint?: string
  seedOnly?: boolean
}

export interface SyncResponse {
  revision: number
  workflow?: SyncWorkflow | null
  fingerprint?: string | undefined
  conflict?: boolean
}

export class WorkflowSync {
  channels: Map<string, SyncChannel>

  constructor() { this.channels = new Map() }
  exchange({ clientId, workflowKey = 'default', revision = 0, workflow, fingerprint, seedOnly = false }: SyncRequest): SyncResponse {
    if (typeof workflowKey !== 'string' || !workflowKey || workflowKey.length > 2048) throw new Error('Invalid workflow identity')
    let channel = this.channels.get(workflowKey)
    if (!channel) {
      channel = { revision: 0, workflow: null, author: null }
      this.channels.set(workflowKey, channel)
      if (this.channels.size > 200) this.channels.delete(this.channels.keys().next().value as string)
    }
    if (workflow) {
      if (!Array.isArray(workflow.nodes) || !Array.isArray(workflow.links)) throw new Error('Invalid shared workflow')
      // Joining/reconnecting is a pull, not an edit. An unchanged saved tab may
      // seed an empty channel, but cannot replace an already shared workflow.
      if (seedOnly && channel.workflow) return {
        revision: channel.revision, workflow: channel.workflow, fingerprint: channel.fingerprint,
      }
      if (channel.workflow && revision !== channel.revision && fingerprint !== channel.fingerprint) {
        return { revision: channel.revision, workflow: channel.workflow, fingerprint: channel.fingerprint, conflict: true }
      }
      if (fingerprint !== channel.fingerprint) {
        channel.workflow = workflow; channel.fingerprint = fingerprint; channel.author = clientId ?? null; channel.revision++
      }
    }
    return { revision: channel.revision, ...(revision !== channel.revision && channel.author !== clientId ? { workflow: channel.workflow, fingerprint: channel.fingerprint } : {}) }
  }
}
