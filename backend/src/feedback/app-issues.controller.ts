import type {
  ClientErrorReportInput,
  AppIssueFilter,
} from '@enterprise/contracts';
import type { CurrentUser } from '../auth/current-user';
import { AppIssuesService } from './app-issues.service';

/**
 * AWBotDSH 问题反馈契约处理器（ClientError_ / AdminAppIssue_），由 automation-routes 的 moduleHandlers 派发。
 * - report：任意登录账号上报客户端错误；
 * - page：平台管理后台列表（requireAdmin 在服务层统一收口）。
 */
export class AppIssuesController {
  constructor(private readonly service: AppIssuesService) {}

  report(user: CurrentUser, body: ClientErrorReportInput) {
    return this.service.report(user, body);
  }

  page(
    user: CurrentUser,
    query: {
      category: AppIssueFilter;
      page: number;
      pageSize: number;
      keyword?: string;
    },
  ) {
    return this.service.adminPage(user, query);
  }
}
