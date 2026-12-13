export type Content = { id: string; kind: string; title: string; body: string; visibility: string; updated_at: number }
export type Asset = { id: string; size: number; mime: string; created_at: number }
export type Channel = { id: string; name: string; icon: string | null; custom: number }
export type ChatThread = { id: string; kind: string; message_count: number; last_message_at: number | null }
export type Home = {
  name: string
  visibility: string
  contents: Content[]
  gallery: Content[]
  files: Asset[]
  channels: Channel[]
  chats: ChatThread[]
  live: { active?: boolean; mode?: string | null; supported?: boolean; message?: string }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
/** 把宿主返回的未知值当作数组读出，非数组按空数组处理。 */
function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : []
}

/**
 * Older hosts return a home payload without `files` or `live`;
 * a new client must not let that version skew crash the whole main slot.
 */
export function normalizeHome(value: unknown): Home {
  const source = record(value) ? value : {}
  const files = list<Asset>(source.files)
  return {
    name: typeof source.name === 'string' && source.name ? source.name : '小世界',
    visibility: typeof source.visibility === 'string' && source.visibility ? source.visibility : 'PUBLIC',
    contents: list<Content>(source.contents),
    gallery: list<Content>(source.gallery),
    files,
    channels: list<Channel>(source.channels),
    chats: list<ChatThread>(source.chats),
    live: record(source.live) ? source.live : { active: false, supported: false },
  }
}
