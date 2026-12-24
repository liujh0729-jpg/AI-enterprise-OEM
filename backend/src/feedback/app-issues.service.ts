import type {
  AppIssueErrorRow,
  AppIssuePage,
  AppIssueRow,
  AppIssueSuggestionRow,
  ClientErrorReportInput,
} from '@enterprise/contracts';
import type { CurrentUser } from '../auth/current-user';
import { pageParam } from '../common/api';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import type { PrismaService } from '../prisma/prisma.service';

/** 后台列表筛选：全部 / 报错 / 建议；默认全部。 */
export type AppIssueFilter = 'all' | 'error' | 'suggestion';
export type AppIssueQuery = {
  category?: AppIssueFilter;
  page?: number;
  pageSize?: number;
  keyword?: string;
};

type SuggestionRow = {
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
type ErrorRow = {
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

/** 报错上报结果：已落库或幂等命中已有记录时 stored=true。 */
export type ClientErrorReportResult = {
  id: number;
  stored: boolean;
  message: string;
};

function suggestionRow(row: SuggestionRow): AppIssueSuggestionRow {
  return {
    id: row.id,
    category: 'suggestion',
    module: row.module,
    content: row.content,
    username: row.username,
    userId: row.userId,
    createdAt: row.createdAt.toISOString(),
    deskConversationId: row.deskConversationId,
    syncStatus: row.syncStatus,
    syncError: row.syncError,
  };
}

function errorRow(row: ErrorRow): AppIssueErrorRow {
  return {
    id: row.id,
    category: 'error',
    module: row.module,
    content: row.content,
    username: row.username,
    userId: row.userId,
    createdAt: row.createdAt.toISOString(),
    clientRequestId: row.clientRequestId || '',
    clientVersion: row.clientVersion,
    platform: row.platform,
    stack: row.stack,
    detail: row.detail,
  };
}

/** 按时间倒序、同时间按 id 倒序：两类记录合并后顺序稳定。 */
function newerFirst(a: AppIssueRow, b: AppIssueRow): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return b.id - a.id;
}

/**
 * AWBotDSH 问题反馈：客户端报错上报 + 平台管理后台列表。
 * 建议（Feedback_suggest）与报错同属「问题反馈」，后台列表把两张表的记录合并分页。
 */
export class AppIssuesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly requireAdmin: (user: CurrentUser) => void,
  ) {}

  /**
   * 客户端报错上报：与提建议共用同一套登录态，任意登录账号可提交。
   * 同一 (userId, clientRequestId) 幂等：先查已有记录，并发写入撞唯一键时回读已有记录。
   * 只落库留档，不投递 AI 客服、不阻塞客户端。
   */
  async report(
    user: CurrentUser,
    input: ClientErrorReportInput,
  ): Promise<ClientErrorReportResult> {
    const module = input.module.trim().slice(0, 80);
    const content = input.content.trim().slice(0, 4000);
    if (!module || !content) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '请填写出错功能模块和错误内容',
      );
    }
    const requestId = input.clientRequestId?.trim().slice(0, 64) || null;
    if (requestId) {
      const existing = await this.findByRequestId(user.userId, requestId);
      if (existing)
        return {
          id: existing.id,
          stored: true,
          message: '报错已上报（重复请求，返回已有记录）',
        };
    }

    try {
      const row = await this.prisma.appErrorReport.create({
        data: {
          userId: user.userId,
          username: (user.username || '').slice(0, 64),
          module,
          content,
          clientRequestId: requestId,
          clientVersion: (input.clientVersion || '').trim().slice(0, 64),
          platform: (input.platform || '').trim().slice(0, 64),
          stack: (input.stack || '').trim().slice(0, 8000),
          detail: (input.detail || '').trim().slice(0, 16000),
        },
      });
      return { id: row.id, stored: true, message: '报错已上报，感谢反馈' };
    } catch (error) {
      // 并发重试撞上幂等键时返回已有记录，不把客户端重试当成失败。
      if (requestId) {
        const existing = await this.findByRequestId(user.userId, requestId);
        if (existing)
          return {
            id: existing.id,
            stored: true,
            message: '报错已上报（重复请求，返回已有记录）',
          };
      }
      throw error;
    }
  }

  /**
   * 后台列表：category=all 时合并两张表，按时间倒序统一分页；
   * 单类时直接按该类分页。keyword 匹配模块 / 内容 / 提交人（用户名或账号 id）。
   */
  async adminPage(
    user: CurrentUser,
    query: AppIssueQuery,
  ): Promise<AppIssuePage> {
    this.requireAdmin(user);
    const { page, pageSize, offset } = pageParam(
      query.page,
      query.pageSize,
      20,
    );
    const category = query.category || 'all';
    const keyword = (query.keyword || '').trim().slice(0, 200);

    const suggestionWhere = keyword
      ? {
          OR: [
            { module: { contains: keyword } },
            { content: { contains: keyword } },
            { username: { contains: keyword } },
            { userId: { contains: keyword } },
          ],
        }
      : {};
    const errorWhere = suggestionWhere;

    if (category === 'suggestion') {
      const [total, rows] = await Promise.all([
        this.prisma.appSuggestion.count({ where: suggestionWhere }),
        this.prisma.appSuggestion.findMany({
          where: suggestionWhere,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: offset,
          take: pageSize,
        }),
      ]);
      return {
        items: rows.map(suggestionRow),
        total,
        page,
        pageSize,
      };
    }

    if (category === 'error') {
      const [total, rows] = await Promise.all([
        this.prisma.appErrorReport.count({ where: errorWhere }),
        this.prisma.appErrorReport.findMany({
          where: errorWhere,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: offset,
          take: pageSize,
        }),
      ]);
      return {
        items: rows.map(errorRow),
        total,
        page,
        pageSize,
      };
    }

    // all：两张表各自按时间倒序取前 offset+pageSize 条，合并后再统一切片。
    // 两表数据量小（人工提交级别），这样避免依赖 UNION 的方言差异。
    const [suggestionTotal, errorTotal, suggestions, errors] =
      await Promise.all([
        this.prisma.appSuggestion.count({ where: suggestionWhere }),
        this.prisma.appErrorReport.count({ where: errorWhere }),
        this.prisma.appSuggestion.findMany({
          where: suggestionWhere,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: offset + pageSize,
        }),
        this.prisma.appErrorReport.findMany({
          where: errorWhere,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: offset + pageSize,
        }),
      ]);
    const merged: AppIssueRow[] = [
      ...suggestions.map(suggestionRow),
      ...errors.map(errorRow),
    ]
      .sort(newerFirst)
      .slice(offset, offset + pageSize);
    return {
      items: merged,
      total: suggestionTotal + errorTotal,
      page,
      pageSize,
    };
  }

  private findByRequestId(userId: string, requestId: string) {
    return this.prisma.appErrorReport.findUnique({
      where: {
        userId_clientRequestId: { userId, clientRequestId: requestId },
      },
      select: { id: true },
    });
  }
}
