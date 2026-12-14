import type { ImapFetchLike } from '../../src/mail/mail-net.ts'

/**
 * `ImapClientLike.fetch` 声明为 `AsyncIterable`；测试里的静态行数组经此适配成同一形状，
 * 以便 mock 与真实 imapflow 的分页流在类型上完全等价。
 */
export async function* fetchStream(rows: readonly ImapFetchLike[]): AsyncGenerator<ImapFetchLike> {
  for (const row of rows) yield row
}
