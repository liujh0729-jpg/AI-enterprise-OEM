/**
 * 应用层出口：幂等记录由 `src/idempotency.ts` 实现，HTTP 边界经 app 层引用，
 * 保持「src/api 只依赖 app/service/contract」的分层约束。
 */
export { IdempotencyStore, IDEMPOTENCY_TTL_MS } from '../idempotency.js'
export type { IdempotencyRecord, IdempotencyRunInput, IdempotencyStoreOptions, IdempotentResponse } from '../idempotency.js'
