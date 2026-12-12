export type IntelSort = 'smart' | 'heat' | 'published' | 'recent'
export type IntelCreatorSort = 'quality' | 'recent' | 'interaction'

export interface IntelFeedQuery {
  q?: string | undefined
  platform?: string | undefined
  tag?: string | undefined
  days?: string | undefined
  minLikes?: string | undefined
  sort?: string | undefined
  favoritesOnly?: string | undefined
  offset?: string | undefined
  limit?: string | undefined
}

export interface IntelContent {
  id: number
  title: string
  url: string
  platform: string
  author: string
  summary: string
  tags: string[]
  keywords: string[]
  likes: number
  comments: number
  shares: number
  views: number
  publishedAt: string
  collectedAt: string
  interaction: number
  score: number
  favorite: boolean
}

export interface IntelFeedResult {
  items: IntelContent[]
  total: number
  offset: number
  limit: number
  hasMore: boolean
  method: IntelSort
  generatedAt: string
}

export interface IntelCreator {
  id: string
  platform: string
  author: string
  contentCount: number
  highCount: number
  maxLikes: number
  totalInteraction: number
  latestPublishedAt: string
  tags: string[]
  sampleUrl: string
  sampleTitle: string
  favorite: boolean
}

export interface IntelCreatorQuery {
  q?: string | undefined
  platform?: string | undefined
  sort?: string | undefined
  favoritesOnly?: string | undefined
  page?: string | undefined
  pageSize?: string | undefined
}

export interface IntelCreatorResult {
  items: IntelCreator[]
  total: number
  page: number
  pageSize: number
  hasMore: boolean
}

export interface IntelDigest {
  date: string
  generatedAt: string
  periodHours: number
  fallback: boolean
  totalContents: number
  platforms: Array<{ platform: string; count: number }>
  tags: Array<{ tag: string; count: number }>
  topContents: IntelContent[]
  topCreators: IntelCreator[]
  summary: string[]
  note: string
}

export interface IntelStatus {
  contents: number
  creators: number
  activeSources: number
  lastRunAt: string
  favorites: number
  localContents: number
  sharedContents: number
  sources: Array<{ name: string; count: number }>
}
