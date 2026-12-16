import type { TaskSource } from '../task-source';
import type { ChromeAgentService } from '../../rpa/chrome-agent.service';

/**
 * 浏览器代理（docs §8.4）：待确认/需登录的待办由会话引擎主动 push，
 * 这里只提供关闭前复核——确认类看会话是否已离开等待确认，
 * 登录类看之后有没有真正跑通的会话，不以点完成为准。
 */
export function rpaBrowserSource(
  chrome: () => ChromeAgentService | undefined,
): TaskSource {
  return {
    key: 'rpa',
    label: '浏览器代理',
    category: 'matter',
    // 我请求的 Agent 执行中途停下等确认：属系统任务。
    taskGroup: 'system',
    push: true,
    collect: () => Promise.resolve([]),
    async recheck(draft) {
      const service = chrome();
      if (!service) return { cleared: true, reason: '' };
      return service.recheckBrowserTask({
        assigneeUserId: draft.assigneeUserId,
        sourceId: draft.sourceId,
      });
    },
  };
}
