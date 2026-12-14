/**
 * ABS 现金流瀑布。
 *
 * 算法唯一真源在根包 `@enterprise/finance-core`（仓库 packages/finance-core/src），
 * 本文件只保留 backend 的 JSON 入参重载并转发，不再复制实现。
 */

import { absWaterfall as coreAbsWaterfall } from '@enterprise/finance-core';
import type {
  AbsPeriod,
  AbsTrancheInput,
  AbsTrancheSummary,
  AbsWaterfallInput,
  AbsWaterfallResult,
  TranchePeriodFlow,
} from '@enterprise/finance-core';

export type {
  AbsPeriod,
  AbsTrancheInput,
  AbsTrancheSummary,
  AbsWaterfallInput,
  AbsWaterfallResult,
  TranchePeriodFlow,
};

export { runAbsWaterfall } from '@enterprise/finance-core';

export function absWaterfall(input: AbsWaterfallInput): AbsWaterfallResult;
/** JSON 入参入口：分析接口从请求体读出的对象没有类型信息。 */
export function absWaterfall(
  input: Record<string, unknown>,
): AbsWaterfallResult;
export function absWaterfall(
  input: AbsWaterfallInput | Record<string, unknown>,
): AbsWaterfallResult {
  return coreAbsWaterfall(input as AbsWaterfallInput);
}
