import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { CurrentUser } from '../auth/current-user';
import { stub } from '../../test/doubles';
import {
  OPEN_API_DEFAULT_SOURCE,
  OpenApiCrmController,
} from './crm.open.controller';
import type { CrmLeadService } from './crm.lead.service';

const user = new CurrentUser('owner-1', 'owner-1', 'user');

function build() {
  const list = jest.fn(async () => ({
    list: [],
    total: 0,
    page: 1,
    pageSize: 20,
  }));
  const create = jest.fn(
    async (_user: CurrentUser, body: Record<string, unknown>) => ({
      id: 1,
      ...body,
    }),
  );
  const leadsService = stub<CrmLeadService>({ list, create });
  const controller = new OpenApiCrmController(leadsService);
  return { controller, list, create };
}

describe('OpenApiCrmController（机器通道 /api/v1/crm/leads）', () => {
  it('GET 线索列表按 Key 所属账号身份调用 CrmLeadService.list', async () => {
    const { controller, list } = build();
    const query = { page: 2, pageSize: 50, stage: 'NEW' };
    const result = await controller.leads(user, query);
    expect(list).toHaveBeenCalledWith(user, query);
    expect(result).toEqual({ list: [], total: 0, page: 1, pageSize: 20 });
  });

  it('POST 新建线索透传标准字段，未传 source 时默认 API', async () => {
    const { controller, create } = build();
    await controller.createLead(user, {
      name: '云茶商贸',
      contactName: '李总',
      phone: '13800138000',
      email: 'li@example.com',
      stage: 'NEW',
      remark: '想先解决经销返利对账',
      custom: {
        industry: 'tea',
        intent: 'growth',
        page: 'https://example.com/',
      },
    });
    expect(create).toHaveBeenCalledTimes(1);
    const [actor, body] = create.mock.calls[0];
    expect(actor).toBe(user);
    expect(body).toMatchObject({
      name: '云茶商贸',
      contactName: '李总',
      phone: '13800138000',
      email: 'li@example.com',
      stage: 'NEW',
      source: OPEN_API_DEFAULT_SOURCE,
      custom: {
        industry: 'tea',
        intent: 'growth',
        page: 'https://example.com/',
      },
    });
    expect(OPEN_API_DEFAULT_SOURCE).toBe('API');
  });

  it('POST 传入 source 时保留调用方来源', async () => {
    const { controller, create } = build();
    await controller.createLead(user, {
      name: '李总',
      source: '官网留资',
    });
    expect(create.mock.calls[0][1]).toMatchObject({
      name: '李总',
      source: '官网留资',
    });
  });

  it('POST 非法阶段直接 400，不写库', async () => {
    const { controller, create } = build();
    await expect(
      controller.createLead(user, { name: '李总', stage: 'UNKNOWN' }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.BAD_REQUEST,
      message: '线索阶段不正确',
    });
    expect(create).not.toHaveBeenCalled();
    expect(
      new BusinessException(ErrorCode.BAD_REQUEST, '线索阶段不正确').message,
    ).toBe('线索阶段不正确');
  });

  it.each(['NEW', 'FOLLOWING', 'INTERESTED', 'SUCCESS', 'FAIL'])(
    'POST 接受合法阶段 %s',
    async (stage) => {
      const { controller, create } = build();
      await controller.createLead(user, { name: '李总', stage });
      expect(create.mock.calls[0][1].stage).toBe(stage);
    },
  );
});
