import type { InsightStore } from '../store.ts'
import type { InsightFavorite } from '../types.ts'
import {
  buildCreatorResult,
  buildDigest,
  buildFeed,
  buildIntelStatus,
} from './analysis.ts'
import type {
  IntelCreatorQuery,
  IntelCreatorResult,
  IntelDigest,
  IntelFeedQuery,
  IntelFeedResult,
  IntelStatus,
} from './types.ts'

/**
 * 电商情报：只读本机库（含共享层同步导入的行），做精选排序、日报与达人聚合。
 * 不访问外部站点，不依赖任何第三方 Key。
 */
export class IntelService {
  private constructor (private readonly store: InsightStore) {}

  static create (store: InsightStore): IntelService {
    return new IntelService(store)
  }

  status (): IntelStatus {
    const db = this.store.snapshot()
    return buildIntelStatus(db.contents, db.sources, db.runs, db.favorites)
  }

  feed (query: IntelFeedQuery): IntelFeedResult {
    const db = this.store.snapshot()
    return buildFeed(db.contents, query, db.favorites)
  }

  creators (query: IntelCreatorQuery): IntelCreatorResult {
    const db = this.store.snapshot()
    return buildCreatorResult(db.contents, query, db.favorites)
  }

  digest (): IntelDigest {
    const db = this.store.snapshot()
    return buildDigest(db.contents, db.favorites)
  }

  favorites (): InsightFavorite[] {
    return this.store.snapshot().favorites
  }

  async toggleFavorite (kind: 'content' | 'creator', id: string, favorite: boolean): Promise<InsightFavorite[]> {
    if (!id) throw new Error('缺少收藏对象 id')
    return this.store.mutate((db) => {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- 旧库文件可能整段缺 favorites（见 legacy 用例）；?? 兜底是刻意的兼容行为
      db.favorites = (db.favorites ?? []).filter(item => !(item.kind === kind && item.id === id))
      if (favorite) db.favorites.push({ kind, id, createdAt: new Date().toISOString() })
      return db.favorites
    })
  }
}
