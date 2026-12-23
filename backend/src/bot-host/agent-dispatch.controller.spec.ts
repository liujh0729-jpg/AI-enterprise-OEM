import type { CurrentUser } from '../auth/current-user';
import { stub } from '../../test/doubles';
import { AgentDispatchController } from './agent-dispatch.controller';
import type { AgentDispatchService } from './agent-dispatch.service';

const user = {} as CurrentUser;

/**
 * 控制器只是契约参数到服务方法的透传：详情与暂停/恢复必须带上 kind，
 * 否则企云任务会因设备表同号而读错表。
 */
describe('AgentDispatchController', () => {
  function setup() {
    const service = {
      devices: jest.fn(),
      tasks: jest.fn(),
      taskDetail: jest.fn(),
      scheduleStatus: jest.fn(),
    };
    return {
      service,
      controller: new AgentDispatchController(
        stub<AgentDispatchService>(service as never),
      ),
    };
  }

  it('taskDetail 透传 type 与 kind', async () => {
    const { controller, service } = setup();
    await controller.taskDetail(user, '61', {
      type: 'command',
      kind: 'WORKBUDDY',
    });
    expect(service.taskDetail).toHaveBeenCalledWith(user, '61', {
      type: 'command',
      kind: 'WORKBUDDY',
    });
  });

  it('scheduleStatus 透传 status 与 kind', async () => {
    const { controller, service } = setup();
    await controller.scheduleStatus(user, '8', {
      status: 'paused',
      kind: 'AWBOT',
    });
    expect(service.scheduleStatus).toHaveBeenCalledWith(user, '8', {
      status: 'paused',
      kind: 'AWBOT',
    });
  });
});
