/**
 * ABS 现金流瀑布出口：保留既有对外导出名，实现只来自财务真源镜像。
 *
 * 唯一真源是根包 packages/finance-core/src（仓库根与 awbotdsh-client 是两个独立 pnpm workspace，
 * 不能 `workspace:*` 依赖）。本文件不在副本上手改：实现由 scripts/sync-finance-core.mjs
 * 生成到 ../shared/finance-core.ts，一致性由 tests/finance-core-sync.host.spec.ts 校验。
 */
export * from '../shared/finance-core.ts'
