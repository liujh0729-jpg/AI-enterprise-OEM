import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { CurrentUser } from '../auth/current-user';
import { CrmLeadService } from './crm.lead.service';

/** 机器通道允许的线索阶段（与 CRM_LEAD_STAGES 一致）。 */
const OPEN_LEAD_STAGES = new Set([
  'NEW',
  'FOLLOWING',
  'INTERESTED',
  'SUCCESS',
  'FAIL',
]);

/** 机器通道默认来源：调用方未传 source 时填入，便于 CRM 里区分 API 录入的线索。 */
export const OPEN_API_DEFAULT_SOURCE = 'API';

/**
 * CRM 机器通道（`/api/v1/crm/leads`，`ek_` API Key）。
 *
 * 标准 CRM 线索接口，不绑定某个官网或表单：Key 属于哪个账号，线索就写进那个账号自己的 CRM
 * （沿用该账号当前主体与 CRM 成员权限，与其他 CRM 接口同口径）。
 * 纯 JSON 入参 / 返回，浏览器或其他语言的脚本都能直接调用，无需 SDK。
 */
export class OpenApiCrmController {
  constructor(private readonly leadsService: CrmLeadService) {}

  /**
   * 查询本账号（或 Key 所属账号）数据范围内的线索列表。
   * @param user - 当前身份（由 API Key 解析而来）。
   * @param query - 与站内线索列表相同的分页 / 筛选参数。
   * @returns 线索分页结果。
   */
  async leads(user: CurrentUser, query: Record<string, unknown>) {
    return this.leadsService.list(user, query);
  }

  /**
   * 新建一条 CRM 线索。
   * @param user - 当前身份（由 API Key 解析而来）。
   * @param body - 每条线索字段；未传 source 时默认「API」。
   * @returns 新建后的线索。
   */
  async createLead(user: CurrentUser, body: Record<string, unknown>) {
    const stage = typeof body.stage === 'string' ? body.stage : 'NEW';
    if (!OPEN_LEAD_STAGES.has(stage)) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '线索阶段不正确');
    }
    const source = typeof body.source === 'string' ? body.source.trim() : '';
    return this.leadsService.create(user, {
      ...body,
      stage,
      source: source || OPEN_API_DEFAULT_SOURCE,
    });
  }
}
