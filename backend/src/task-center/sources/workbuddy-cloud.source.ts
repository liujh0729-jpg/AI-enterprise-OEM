import type { CurrentUser } from '../../auth/current-user';
import type { PrismaService } from '../../prisma/prisma.service';
import type { TaskCollectOptions, TaskDraft, TaskSource } from '../task-source';

const LIMIT = 200;
/** 还没走到终态的云端指令：排队 / 已下发执行，都还算一条待办。 */
const OPEN_STATUSES = ['PENDING', 'DISPATCHED'];
const STATUS_LABELS: Record<string, string> = {
  PENDING: '排队中',
  DISPATCHED: '执行中',
};

/**
 * 企云 Agent 指令：本人下发给云端 Agent（腾讯云智能体）的、尚未跑完的指令。
 * 与 Bot 主机指令同属「我主动请求的 Agent 执行」，归系统任务；终态以云端回执为准。
 */
export function workbuddyCloudSource(prisma: PrismaService): TaskSource {
  return {
    key: 'workbuddy_cloud',
    label: '企云 Agent',
    category: 'task',
    taskGroup: 'system',
    async collect(
      user: CurrentUser,
      options?: TaskCollectOptions,
    ): Promise<TaskDraft[]> {
      const rows = await prisma.workbuddyCloudCommand.findMany({
        where: { userId: user.userId, status: { in: OPEN_STATUSES } },
        orderBy: { id: 'desc' },
        take: options?.full ? undefined : LIMIT,
      });
      return rows.map((row) => ({
        assigneeUserId: row.userId,
        source: 'workbuddy_cloud',
        sourceId: row.commandCode,
        title: row.title || '企云 Agent 指令待执行',
        description: `下发给云端 Agent，当前${STATUS_LABELS[row.status] || row.status}，跑完自动办结。`,
        link: '/agent-bot?tab=cloud',
        category: 'task',
        createdBy: row.userId,
        dueAt: null,
        sourceStatus: row.status,
        sourceStatusLabel: STATUS_LABELS[row.status] || row.status,
      }));
    },
  };
}
