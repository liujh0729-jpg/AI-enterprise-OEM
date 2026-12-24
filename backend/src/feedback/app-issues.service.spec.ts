import { CurrentUser } from '../auth/current-user';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import type { PrismaService } from '../prisma/prisma.service';
import { stub } from '../../test/doubles';
import { AppIssuesService } from './app-issues.service';

type SuggestionSeed = {
  id: number;
  userId: string;
  username: string;
  module: string;
  content: string;
  deskConversationId: number;
  syncStatus: string;
  syncError: string;
  createdAt: Date;
};
type ErrorSeed = {
  id: number;
  userId: string;
  username: string;
  module: string;
  content: string;
  clientRequestId: string | null;
  clientVersion: string;
  platform: string;
  stack: string;
  detail: string;
  createdAt: Date;
};

const admin = new CurrentUser('admin-1', 'admin', 'admin');
const ordinary = new CurrentUser('user-1', 'alice', 'user');

function matchesKeyword(
  row: { module: string; content: string; username: string; userId: string },
  keyword: string,
) {
  return [row.module, row.content, row.username, row.userId].some((value) =>
    value.includes(keyword),
  );
}

/** 内存替身：按 where.OR 的 contains 过滤，按 orderBy/skip/take 排序分页，口径与 Prisma 一致。 */
function createPrisma(
  initialSuggestions: SuggestionSeed[] = [],
  initialErrors: ErrorSeed[] = [],
) {
  const suggestions = [...initialSuggestions];
  const errors = [...initialErrors];
  let nextErrorId = Math.max(0, ...errors.map((r) => r.id)) + 1;

  const whereKeyword = (where?: {
    OR?: { module?: { contains?: string } }[];
  }): string => where?.OR?.[0]?.module?.contains ?? '';

  const filterRows = <T extends SuggestionSeed | ErrorSeed>(
    rows: T[],
    where?: { OR?: { module?: { contains?: string } }[] },
  ) => {
    const keyword = whereKeyword(where);
    return keyword ? rows.filter((row) => matchesKeyword(row, keyword)) : rows;
  };

  const sortRows = <T extends { createdAt: Date; id: number }>(rows: T[]) =>
    [...rows].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id,
    );

  const prisma = {
    appSuggestion: {
      count: jest.fn(
        async (args?: { where?: never }) =>
          filterRows(suggestions, args?.where).length,
      ),
      findMany: jest.fn(
        async (args?: { where?: never; skip?: number; take?: number }) => {
          const rows = sortRows(filterRows(suggestions, args?.where));
          return rows.slice(
            args?.skip ?? 0,
            (args?.skip ?? 0) + (args?.take ?? rows.length),
          );
        },
      ),
    },
    appErrorReport: {
      count: jest.fn(
        async (args?: { where?: never }) =>
          filterRows(errors, args?.where).length,
      ),
      findMany: jest.fn(
        async (args?: { where?: never; skip?: number; take?: number }) => {
          const rows = sortRows(filterRows(errors, args?.where));
          return rows.slice(
            args?.skip ?? 0,
            (args?.skip ?? 0) + (args?.take ?? rows.length),
          );
        },
      ),
      findUnique: jest.fn(
        async (args: {
          where: {
            userId_clientRequestId: { userId: string; clientRequestId: string };
          };
        }) => {
          const query = args.where.userId_clientRequestId;
          return (
            errors.find(
              (row) =>
                row.userId === query.userId &&
                row.clientRequestId === query.clientRequestId,
            ) ?? null
          );
        },
      ),
      create: jest.fn(
        async (args: { data: Omit<ErrorSeed, 'id' | 'createdAt'> }) => {
          const row: ErrorSeed = {
            id: nextErrorId++,
            createdAt: new Date(`2026-12-01T00:00:${nextErrorId}Z`),
            ...args.data,
          };
          errors.push(row);
          return row;
        },
      ),
    },
  };

  const requireAdmin = (user: CurrentUser) => {
    if (!user.isAdmin()) {
      throw new BusinessException(ErrorCode.ROLE_MISMATCH, '需要平台管理员');
    }
  };
  const service = new AppIssuesService(
    stub<PrismaService>(prisma),
    requireAdmin,
  );
  return { prisma, service, suggestions, errors };
}

const suggestionAt = (
  id: number,
  createdAt: string,
  overrides: Partial<SuggestionSeed> = {},
): SuggestionSeed => ({
  id,
  userId: `user-${id}`,
  username: `user${id}`,
  module: '模型设置',
  content: `建议 ${id}`,
  deskConversationId: 0,
  syncStatus: 'PENDING',
  syncError: '',
  createdAt: new Date(createdAt),
  ...overrides,
});

const errorAt = (
  id: number,
  createdAt: string,
  overrides: Partial<ErrorSeed> = {},
): ErrorSeed => ({
  id,
  userId: `user-${id}`,
  username: `user${id}`,
  module: '文件下载',
  content: `错误 ${id}`,
  clientRequestId: null,
  clientVersion: '1.8.5',
  platform: 'win32',
  stack: 'Error: boom',
  detail: '{"step":"download"}',
  createdAt: new Date(createdAt),
  ...overrides,
});

describe('AppIssuesService 报错上报', () => {
  it('stores a client error with bounded metadata', async () => {
    const { service, errors } = createPrisma();
    const result = await service.report(ordinary, {
      module: ' 文件下载 ',
      content: ' 下载失败 ',
      clientRequestId: 'req-1',
      clientVersion: '1.8.5',
      platform: 'win32',
      stack: 'Error: boom',
      detail: '{"step":"download"}',
    });
    expect(result).toMatchObject({ id: 1, stored: true });
    expect(errors[0]).toMatchObject({
      userId: 'user-1',
      username: 'alice',
      module: '文件下载',
      content: '下载失败',
      clientRequestId: 'req-1',
      clientVersion: '1.8.5',
      platform: 'win32',
      stack: 'Error: boom',
      detail: '{"step":"download"}',
    });
  });

  it('fills optional metadata with empty strings', async () => {
    const { service, errors } = createPrisma();
    await service.report(ordinary, { module: '模型', content: '模型加载失败' });
    expect(errors[0]).toMatchObject({
      clientRequestId: null,
      clientVersion: '',
      platform: '',
      stack: '',
      detail: '',
    });
  });

  it('is idempotent by (userId, clientRequestId)', async () => {
    const { service, errors, prisma } = createPrisma();
    const first = await service.report(ordinary, {
      module: '模型',
      content: '加载失败',
      clientRequestId: 'same-req',
    });
    const second = await service.report(ordinary, {
      module: '模型',
      content: '加载失败',
      clientRequestId: 'same-req',
    });
    expect(second.id).toBe(first.id);
    expect(second.stored).toBe(true);
    expect(errors).toHaveLength(1);
    expect(prisma.appErrorReport.create).toHaveBeenCalledTimes(1);
  });

  it('keeps a separate record per user for the same clientRequestId', async () => {
    const { service, errors } = createPrisma();
    const other = new CurrentUser('user-2', 'bob', 'user');
    await service.report(ordinary, {
      module: '模型',
      content: '加载失败',
      clientRequestId: 'same-req',
    });
    await service.report(other, {
      module: '模型',
      content: '加载失败',
      clientRequestId: 'same-req',
    });
    expect(errors).toHaveLength(2);
  });

  it('returns the existing row when a concurrent insert hits the unique key', async () => {
    const { service, prisma, errors } = createPrisma();
    prisma.appErrorReport.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 7 } as never);
    prisma.appErrorReport.create.mockRejectedValueOnce(
      Object.assign(new Error('unique'), { code: 'P2002' }),
    );
    const result = await service.report(ordinary, {
      module: '模型',
      content: '加载失败',
      clientRequestId: 'race-req',
    });
    expect(result).toMatchObject({ id: 7, stored: true });
    expect(errors).toHaveLength(0);
  });

  it('rejects empty module or content', async () => {
    const { service } = createPrisma();
    await expect(
      service.report(ordinary, { module: '  ', content: '加载失败' }),
    ).rejects.toThrow('请填写出错功能模块和错误内容');
    await expect(
      service.report(ordinary, { module: '模型', content: '  ' }),
    ).rejects.toThrow('请填写出错功能模块和错误内容');
  });
});

describe('AppIssuesService 后台合并列表', () => {
  it('rejects non-admin users', async () => {
    const { service } = createPrisma();
    await expect(service.adminPage(ordinary, {})).rejects.toThrow(
      '需要平台管理员',
    );
  });

  it('merges suggestions and errors newest first and paginates', async () => {
    const { service } = createPrisma(
      [
        suggestionAt(1, '2026-12-01T10:00:00Z'),
        suggestionAt(2, '2026-12-01T12:00:00Z'),
      ],
      [errorAt(1, '2026-12-01T11:00:00Z'), errorAt(2, '2026-12-01T13:00:00Z')],
    );
    const firstPage = await service.adminPage(admin, {
      category: 'all',
      page: 1,
      pageSize: 2,
    });
    expect(firstPage.total).toBe(4);
    expect(firstPage.items.map((row) => `${row.category}-${row.id}`)).toEqual([
      'error-2',
      'suggestion-2',
    ]);
    const secondPage = await service.adminPage(admin, {
      category: 'all',
      page: 2,
      pageSize: 2,
    });
    expect(secondPage.items.map((row) => `${row.category}-${row.id}`)).toEqual([
      'error-1',
      'suggestion-1',
    ]);
  });

  it('returns error metadata fields on error rows and suggestion status on suggestion rows', async () => {
    const { service } = createPrisma(
      [suggestionAt(1, '2026-12-01T10:00:00Z', { syncStatus: 'SYNCED' })],
      [errorAt(1, '2026-12-01T11:00:00Z')],
    );
    const result = await service.adminPage(admin, { category: 'all' });
    const error = result.items.find((row) => row.category === 'error');
    expect(error).toMatchObject({
      category: 'error',
      id: 1,
      module: '文件下载',
      content: '错误 1',
      username: 'user1',
      userId: 'user-1',
      clientVersion: '1.8.5',
      platform: 'win32',
      stack: 'Error: boom',
      detail: '{"step":"download"}',
      clientRequestId: '',
    });
    const suggestion = result.items.find(
      (row) => row.category === 'suggestion',
    );
    expect(suggestion).toMatchObject({
      category: 'suggestion',
      id: 1,
      syncStatus: 'SYNCED',
    });
  });

  it('filters a single category and by keyword', async () => {
    const { service } = createPrisma(
      [
        suggestionAt(1, '2026-12-01T10:00:00Z', { module: '消息中心' }),
        suggestionAt(2, '2026-12-01T12:00:00Z', { module: 'Drama' }),
      ],
      [errorAt(1, '2026-12-01T11:00:00Z', { module: '消息中心' })],
    );
    const suggestions = await service.adminPage(admin, {
      category: 'suggestion',
    });
    expect(suggestions.total).toBe(2);
    expect(
      suggestions.items.every((row) => row.category === 'suggestion'),
    ).toBe(true);

    const errors = await service.adminPage(admin, { category: 'error' });
    expect(errors.total).toBe(1);
    expect(errors.items[0]).toMatchObject({ category: 'error', id: 1 });

    const keyword = await service.adminPage(admin, {
      category: 'all',
      keyword: '消息中心',
    });
    expect(keyword.total).toBe(2);
    expect(keyword.items.map((row) => row.category).sort()).toEqual([
      'error',
      'suggestion',
    ]);
  });

  it('defaults category to all and page to 1', async () => {
    const { service } = createPrisma([], []);
    const result = await service.adminPage(admin, {});
    expect(result).toEqual({ items: [], total: 0, page: 1, pageSize: 20 });
  });
});
