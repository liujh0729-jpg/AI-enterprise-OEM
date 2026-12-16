/**
 * Shared message-center read model between the Host aggregator and the sidebar
 * bell. Type-only: the browser bundle erases this module.
 */

/** Where one message came from; also the route used to mark it read. */
export type MessageSourceId = 'platform' | 'aiworkin' | 'aipdd'

/** One normalized message from any connected source. */
export interface MessageCenterItem {
  /** Stable cross-source id, prefixed with its source. */
  id: string
  source: MessageSourceId
  category: string
  categoryLabel: string
  level: string
  title: string
  body: string
  /** Absolute link when the source supplied one; empty when the message has no target. */
  link: string
  read: boolean
  createdAt: string
}

/** Read state of one transport source (AIworkin rides the platform or AIPDD transport). */
export interface MessageCenterSourceState {
  /** The local binding or key needed to read this source exists. */
  configured: boolean
  /** The latest read reached the source. */
  available: boolean
  /** Source-reported unread total, which may exceed the returned item window. */
  unread: number
  /** Actionable failure description; empty when the read succeeded or is not configured. */
  error: string
}

/** Combined snapshot rendered by the bell. */
export interface MessageCenterSnapshot {
  fetchedAt: string
  unread: number
  items: MessageCenterItem[]
  sources: {
    platform: MessageCenterSourceState
    aipdd: MessageCenterSourceState
  }
}
