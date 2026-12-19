import type { CurrentUser } from '../../auth/current-user';
import type { FlexService } from '../../flex/flex.service';
import type { IdentityService } from '../../identity/identity.service';
import type { TaskCollectOptions, TaskDraft, TaskSource } from '../task-source';

const LIMIT = 200;

/**
 * 用工进件：已提交（SUBMITTED）且本人可审核的进件。
 * 可见范围复用 FlexService.listOnboardings，审核权复用 IdentityService.canWorkOn
 * （与 FlexService.auditOnboarding 同一判定），不在源里另写一套授权。
 */
export function flexSource(
  flex: FlexService,
  identity: IdentityService,
): TaskSource {
  return {
    key: 'flex',
    label: '用工进件',
    category: 'approval',
    async collect(
      user: CurrentUser,
      options?: TaskCollectOptions,
    ): Promise<TaskDraft[]> {
      const rows = (await flex.listOnboardings(user)).filter(
        (row) => row.status === 'SUBMITTED',
      );
      // 授权判定逐条查库，串行会把 refresh 拖成 N 次往返；并发判定后再按原序组装。
      // 同一 (providerUserId, staffUserId) 的 canWorkOn 结果由同一轮绑定查询决定，
      // 按该键记忆一次，避免同一服务商下的多行重复查 providerStaff。
      const decisions = new Map<string, Promise<boolean>>();
      const allowed = await Promise.all(
        rows.map((row) => {
          const key = `${row.providerUserId || ''}:${row.staffUserId || ''}`;
          const cached = decisions.get(key);
          if (cached) return cached;
          const pending = identity.canWorkOn(user, row);
          decisions.set(key, pending);
          return pending;
        }),
      );
      const drafts: TaskDraft[] = rows
        .filter((_row, index) => allowed[index])
        .map((row) => ({
          assigneeUserId: user.userId,
          source: 'flex',
          sourceId: `flex-${row.id}`,
          title: `${row.agentName || '用工进件'} 待审核`,
          description: row.onboardingNo,
          link: '/flex',
          category: 'approval',
          sourceStatus: row.status,
          sourceStatusLabel: '待审核',
        }));
      return options?.full ? drafts : drafts.slice(0, LIMIT);
    },
  };
}
