import { stub } from '../../../test/doubles';
import type { CurrentUser } from '../../auth/current-user';
import type { InvoiceService } from '../../invoice/invoice.service';
import type { FlexService } from '../../flex/flex.service';
import type { IdentityService } from '../../identity/identity.service';
import { flexSource } from './flex.source';
import { invoiceSource } from './invoice.source';

const user = stub<CurrentUser>({ userId: 'u1' });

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

  it('full 透传给 invoice.list，非 full 按上限截断', async () => {
    const rows = Array.from({ length: 201 }, (_item, index) => ({
      id: index + 1,
      buyerName: `公司${index + 1}`,
      reqNo: `FP-${index + 1}`,
      status: 'REQUESTED',
      statusLabel: '待审核',
      canReview: true,
    }));
    const list = jest.fn(async () => rows);
    const source = invoiceSource(stub<InvoiceService>({ list }));
    expect(await source.collect(user, { full: true })).toHaveLength(201);
    expect(list).toHaveBeenLastCalledWith(user, 'REQUESTED', { full: true });
    expect(await source.collect(user)).toHaveLength(200);
    expect(list).toHaveBeenLastCalledWith(user, 'REQUESTED', { full: false });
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

  it('同一服务商与承办人的多行只判定一次审核权', async () => {
    const canWorkOn = jest.fn(async () => true);
    const flex = stub<FlexService>({
      listOnboardings: async () => [
        {
          id: 7,
          providerUserId: 'p1',
          staffUserId: 's1',
          agentName: '张三',
          onboardingNo: 'JJ-7',
          status: 'SUBMITTED',
        },
        {
          id: 8,
          providerUserId: 'p1',
          staffUserId: 's1',
          agentName: '李四',
          onboardingNo: 'JJ-8',
          status: 'SUBMITTED',
        },
        {
          id: 9,
          providerUserId: 'p2',
          staffUserId: 's1',
          agentName: '王五',
          onboardingNo: 'JJ-9',
          status: 'SUBMITTED',
        },
      ],
    });
    const identity = stub<IdentityService>({ canWorkOn });
    const drafts = await flexSource(flex, identity).collect(user);
    expect(drafts.map((draft) => draft.sourceId)).toEqual([
      'flex-7',
      'flex-8',
      'flex-9',
    ]);
    expect(canWorkOn).toHaveBeenCalledTimes(2);
  });
});
