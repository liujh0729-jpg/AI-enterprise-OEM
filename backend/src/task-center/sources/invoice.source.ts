import type { CurrentUser } from '../../auth/current-user';
import { text } from '../../common/api';
import type { InvoiceService } from '../../invoice/invoice.service';
import type { TaskCollectOptions, TaskDraft, TaskSource } from '../task-source';

const LIMIT = 200;

/**
 * 发票申请：待审核（REQUESTED）且本人有审核权的开票申请。
 * 口径复用 InvoiceService.list 的可见性与 canReview，不在源里重写授权。
 */
export function invoiceSource(invoice: InvoiceService): TaskSource {
  return {
    key: 'invoice',
    label: '发票申请',
    category: 'approval',
    async collect(
      user: CurrentUser,
      options?: TaskCollectOptions,
    ): Promise<TaskDraft[]> {
      const rows = (
        await invoice.list(user, 'REQUESTED', { full: options?.full === true })
      ).filter((row) => row.canReview === true);
      return (options?.full ? rows : rows.slice(0, LIMIT)).map((row) => ({
        assigneeUserId: user.userId,
        source: 'invoice',
        sourceId: `inv-${String(row.id)}`,
        title: `发票申请待审核：${text(row.buyerName) || text(row.reqNo)}`,
        description: [text(row.reqNo), text(row.statusLabel)]
          .filter(Boolean)
          .join(' · '),
        link: '/tax',
        category: 'approval',
        sourceStatus: text(row.status),
        sourceStatusLabel: text(row.statusLabel),
      }));
    },
  };
}
