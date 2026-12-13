import type { CorpusScope } from './constants.ts'

export interface CorpusInboxStats {
  queued: number
  sent: number
  failed: number
  total: number
}

export interface CorpusStatus {
  enabled: boolean
  contributeBack: boolean
  local: { contents: number; products: number }
  contributed: { contents: number; products: number }
  sharedImported: { contents: number; products: number }
  lastSyncAt: string
  lastContributeAt: string
  inbox: CorpusInboxStats | null
  message: string
}

export interface CorpusActionResult {
  scope: CorpusScope
  queued: number
  imported: number
  skipped: number
  uploaded: boolean
  message: string
  status: CorpusStatus
}

export interface CorpusStore {
  version: 1
  contributed: Record<string, string[]>
  sharedImported: Record<string, number>
  lastSyncAt: string
  lastContributeAt: string
}
