import type { CurrentUser } from '../../auth/current-user';
import type { PrismaService } from '../../prisma/prisma.service';
import type { TaskCollectOptions, TaskDraft, TaskSource } from '../task-source';

const LIMIT = 200;

/**
 * 签约：
 * - 服务商侧「待确认」的合同（确认动作在 providerUserId 名下）；
 * - 企业侧「待确认」的合同（企业当事人可改条款 / 确认；对应 OA 里「待签约」的待办）。
 */
export function contractSource(prisma: PrismaService): TaskSource {
  return {
    key: 'contract',
    label: '签约',
    category: 'matter',
    async collect(
      user: CurrentUser,
      options?: TaskCollectOptions,
    ): Promise<TaskDraft[]> {
      const take = options?.full ? undefined : LIMIT;
      const [provided, enterprises] = await Promise.all([
        prisma.contract.findMany({
          where: { providerUserId: user.userId, status: 'PENDING' },
          orderBy: { id: 'desc' },
          take,
        }),
        prisma.enterpriseProfile.findMany({
          // 与 IdentityService.myEnterprises 同口径：只算已认证通过的我方企业。
          where: { userId: user.userId, status: 'APPROVED' },
          select: { id: true },
        }),
      ]);
      const enterpriseIds = enterprises.map((row) => row.id);
      const owned = enterpriseIds.length
        ? await prisma.contract.findMany({
            where: {
              enterpriseId: { in: enterpriseIds },
              status: 'PENDING',
              // 服务商侧那批已在上一条查询里，避免同一合同两条待办。
              providerUserId: { not: user.userId },
            },
            orderBy: { id: 'desc' },
            take,
          })
        : [];
      return [
        ...provided.map((row) => ({
          assigneeUserId: user.userId,
          source: 'contract',
          sourceId: `ct-${row.id}`,
          title: `${row.enterpriseName || row.providerOrg || '合同'} 签约待确认`,
          description: `${row.contractNo} · ${row.serviceType}`,
          link: '/contracts',
          category: 'matter',
          priority: 'HIGH',
          sourceStatus: row.status,
          sourceStatusLabel: '待确认',
        })),
        ...owned.map((row) => ({
          assigneeUserId: user.userId,
          source: 'contract',
          sourceId: `ct-${row.id}`,
          title: `${row.providerOrg || row.enterpriseName || '合同'} 签约待确认`,
          description: `${row.contractNo} · ${row.serviceType}（可修改条款后确认）`,
          link: '/contracts',
          category: 'matter',
          priority: 'HIGH',
          sourceStatus: row.status,
          sourceStatusLabel: '待确认',
        })),
      ];
    },
  };
}
