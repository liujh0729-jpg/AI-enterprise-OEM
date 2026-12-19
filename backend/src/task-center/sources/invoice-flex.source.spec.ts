import { stub } from '../../../test/doubles';
import type { CurrentUser } from '../../auth/current-user';
import type { InvoiceService } from '../../invoice/invoice.service';
import type { FlexService } from '../../flex/flex.service';
import type { IdentityService } from '../../identity/identity.service';
import { flexSource } from './flex.source';
import { invoiceSource } from './invoice.source';

const user = { userId: 'u1' } as CurrentUser;

function invoiceRows(rows: Array<Record<string, unknown>>) {
  return stub<InvoiceService>({ list: async () => rows });
}

function flexRows(rows: Array<Record<string, unknown>>, canWorkOn: boolean) {
  return {
    flex: stub<FlexService>({ listOnboardings: async () => rows }),
    identity: stub<IdentityService>({ canWorkOn: async () => canWorkOn }),
  };
}

describe('发票申请源', () => {
  it('只收有审核权的待审核申请，且归个人任务', async () => {
    const source = invoiceSource(
      invoiceRows([
        {
          id: 1,
          buyerName: '甲公司',
          reqNo: 'FP-1',
          status: 'REQUESTED',
          statusLabel: '待审核',
          canReview: true,
        },
        {
          id: 2,
          buyerName: '乙公司',
          reqNo: 'FP-2',
          status: 'REQUESTED',
          statusLabel: '待审核',
          canReview: false,
        },
      ]),
    );
    const drafts = await source.collect(user);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      source: 'invoice',
      sourceId: 'inv-1',
      category: 'approval',
    });
    expect(source.taskGroup).toBeUndefined();
    expect(source.label).toBe('发票申请');
  });
});

describe('用工进件源', () => {
  it('已提交且本人可审核才进任务', async () => {
    const { flex, identity } = flexRows(
      [
        { id: 7, agentName: '张三', onboardingNo: 'JJ-7', status: 'SUBMITTED' },
        { id: 8, agentName: '李四', onboardingNo: 'JJ-8', status: 'APPROVED' },
      ],
      true,
    );
    const drafts = await flexSource(flex, identity).collect(user);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      source: 'flex',
      sourceId: 'flex-7',
      title: '张三 待审核',
    });
  });

  it('无审核权时不派任务', async () => {
    const { flex, identity } = flexRows(
      [{ id: 7, agentName: '张三', onboardingNo: 'JJ-7', status: 'SUBMITTED' }],
      false,
    );
    expect(await flexSource(flex, identity).collect(user)).toEqual([]);
  });
});
