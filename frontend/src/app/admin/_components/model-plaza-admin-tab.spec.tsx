import { App } from 'antd';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ModelPlazaAdminTab } from './model-plaza-admin-tab';

const mocks = vi.hoisted(() => ({
  overview: vi.fn(),
  catalog: vi.fn(),
  channelPolicy: vi.fn(),
  saveChannelPolicy: vi.fn(),
}));

vi.mock('@/api/model-plaza', () => ({
  modelPlazaAdminApi: new Proxy(mocks, {
    get: (target, key) =>
      target[key as keyof typeof target] ?? vi.fn(async () => null),
  }),
  modelPlazaApi: {},
}));

const aipdd = {
  baseUrl: 'https://aipdd.example.com',
  configured: true,
  keyMasked: 'sk-****',
  localChannelId: 0,
};

const policy = {
  allowCustom: true,
  presetTypes: {},
  disabledProviders: [],
};

/** 找到标签同一行 Space 里的开关，避免依赖开关在页面上的顺序。 */
function switchBeside(label: string): HTMLElement {
  const space = screen.getByText(label).parentElement?.parentElement;
  if (!space) throw new Error(`找不到「${label}」所在行`);
  return within(space).getByRole('switch');
}

describe('ModelPlazaAdminTab 用户渠道策略', () => {
  it('renders the platform-compute-only switch and saves the toggled value', async () => {
    mocks.overview.mockResolvedValue({
      rate: 100,
      upstreamCount: 0,
      catalogTotal: 0,
      catalogEnabled: 0,
      aipdd,
      calls7d: 0,
      points7d: 0,
      activeUsers7d: 0,
    });
    mocks.catalog.mockResolvedValue({
      list: [],
      total: 0,
      page: 1,
      providers: [],
      rate: 100,
      aipdd,
      upstreams: [],
    });
    mocks.channelPolicy.mockResolvedValue(policy);
    mocks.saveChannelPolicy.mockResolvedValue({
      ...policy,
      platformComputeOnly: true,
    });

    render(
      <App>
        <ModelPlazaAdminTab />
      </App>,
    );

    fireEvent.click(screen.getByRole('tab', { name: '用户渠道' }));
    await waitFor(() => expect(mocks.channelPolicy).toHaveBeenCalledTimes(1));

    expect(
      screen.getByText(
        '开启后，绑定本平台的 AWBotDSH 客户端只能使用本平台模型广场的算力；客户端会隐藏「添加模型提供商」，AIPDD 及其它外部渠道不可用。',
      ),
    ).toBeTruthy();

    const platformSwitch = switchBeside('禁止非本平台算力');
    expect(platformSwitch.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(platformSwitch);

    await waitFor(() =>
      expect(
        screen.getByText(
          '已开启：绑定本平台的 AWBotDSH 客户端只能使用本平台模型广场的算力；客户端会隐藏「添加模型提供商」，AIPDD 及其它外部渠道不可用。',
        ),
      ).toBeTruthy(),
    );
    expect(platformSwitch.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: '保存策略' }));
    await waitFor(() =>
      expect(mocks.saveChannelPolicy).toHaveBeenCalledWith({
        body: { ...policy, platformComputeOnly: true },
      }),
    );
  });
});
