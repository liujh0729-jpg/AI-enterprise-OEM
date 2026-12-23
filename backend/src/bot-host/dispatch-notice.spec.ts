import {
  composeTerminalNotice,
  terminalNoticeLink,
} from './dispatch-notice';

/**
 * 终态站内信：文案与链接都要按通道分流，
 * 原「Agent群控」页签已并入各执行位页签，链接必须落到对应页签的「派单记录」。
 */
describe('dispatch-notice', () => {
  const base = {
    commandCode: 'wb_1',
    title: '整理周报',
    kind: 'prompt',
    source: 'AGENT',
    status: 'DONE',
    detail: '已完成',
  };

  it('设备通道保留 DESKTOP / AWBOT，云端固定 WORKBUDDY', () => {
    expect(
      composeTerminalNotice({
        ...base,
        target: 'PC',
        channel: 'device',
        targetKind: 'DESKTOP',
      }),
    ).toMatchObject({ targetKind: 'DESKTOP', entityType: 'host_command' });
    expect(
      composeTerminalNotice({
        ...base,
        target: '手机',
        channel: 'device',
        targetKind: 'AWBOT',
      }),
    ).toMatchObject({ targetKind: 'AWBOT', entityType: 'host_command' });
    expect(
      composeTerminalNotice({
        ...base,
        target: '主账号',
        channel: 'cloud',
        targetKind: 'DESKTOP',
      }),
    ).toMatchObject({ targetKind: 'WORKBUDDY', entityType: 'cloud_command' });
  });

  it('失败文案指向各执行位的派单记录，不再提已移除的「Agent 群控」页签', () => {
    const notice = composeTerminalNotice({
      ...base,
      status: 'FAILED',
      detail: '工作区不存在',
      target: 'PC',
      channel: 'device',
      targetKind: 'AWBOT',
    });
    expect(notice?.body).toContain('派单记录');
    expect(notice?.body).not.toContain('Agent 群控');
    expect(notice?.body).not.toContain('台账');
  });

  it('链接落到对应页签的派单记录子页签', () => {
    expect(terminalNoticeLink('DESKTOP')).toBe('/agent-bot?tab=bots&sub=dispatch');
    expect(terminalNoticeLink('AWBOT')).toBe('/agent-bot?tab=awbot&sub=dispatch');
    expect(terminalNoticeLink('WORKBUDDY')).toBe('/agent-bot?tab=cloud&sub=dispatch');
  });
});
