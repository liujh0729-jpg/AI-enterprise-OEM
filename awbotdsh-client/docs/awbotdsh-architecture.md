# AWBotDSH 客户端与插件架构说明

本文说明 AWBotDSH 客户端的分层结构、插件体系，以及我们自研插件如何在 DeepSeek Harness（DSH）内核之上扩展。事实以代码与可执行配置为准；本文只描述结构，不复述易变的清单数字。

## 1. 总览

AWBotDSH 客户端是一个基于 DSH 的桌面 / Web 客户端，建立在“一切皆插件”的 Cordova 风格架构上：

- **内核（DSH / deepseek-harness）**：来自上游的 `@deepseek-ai/*` 包，负责 Agent 循环、会话、模型接入、工具注册、Web 客户端外壳、沙箱与持久化等基础能力。
- **插件层**：我们自研的 `@aipdd/dsh-awbotdsh-*` 插件，向内核的槽位（slots）、服务（services）与工具（tools）注册能力。
- **组装层**：`bundle`（如 `web-app`）把内核与插件组合成一个 profile；`app-boot` 负责按 profile 启动。
- **桌面壳**：Electron 宿主（`apps/desktop`、`apps/desktop-host`）承载窗口、IPC 与客户端更新。

原则：

- **自研代码不污染内核**：内核包保持与上游一致，随上游源码包升级。
- **自研代码不删除，而是整合进插件**：不属于任何插件的自研能力收拢进 `awbotdsh-api-link` 等插件。
- **公共服务插件化**：多个插件共用的服务写在 `awbotdsh-api-link`，以 Cordis 服务或稳定命名空间对外提供。

## 2. 目录结构

仓库 `awbotdsh-client/` 是 pnpm monorepo：

```
packages/            内核与插件包，按 packages/<组>/<包> 组织
  core/              会话、Agent 循环、工具注册等内核
  client/            Web 客户端外壳与我们的插件（awbotdsh-*、aipdd-*）
  bundle/            组装层（base、headless、web-app、sdk-app 等）
  boot/              启动与 profile 管理（app-boot、plugin-manager、plugin-market）
  util/              小工具包（含 p2p-core）
  ...
vendor/              源码内置（vendored）的 Cordis 框架与基础库
apps/                cli、desktop、desktop-host、web 等应用
native/              原生扩展源码
python/              Python SDK / 运行时
scripts/             门禁脚本与生成器
docs/                文档（架构、子系统、开发规则）
```

## 3. 内核与插件

### 3.1 内核

内核由 `@deepseek-ai/dsh-*` 包组成，关键子系统包括：

- **会话**：`core/session`（会话日志、事件、投影）与 `core/session-data`、`core/session-store`。
- **Agent**：`core/agent`、`core/agent-loop`、`core/agent-default-model`。
- **工具**：`core/tools`（`ToolsService`）、`core/tool-registry-native`、`core/tool-registry-ptc`。
- **模型接入**：`llm/*`。
- **Web 客户端**：`client/*`（`ui-slots` 槽位系统、`ui-settings` 设置外壳、`ui-chat` 对话、`ui-primitives` 基础组件等）。
- **启动与组装**：`boot/app-boot`、`bundle/*`。

内核采用 Cordis 的依赖注入：插件通过 `inject` 声明所需服务，通过 `ctx` 访问，服务之间用 `ctx.provide` / `ctx.get` 协作。

### 3.2 插件

插件是独立的包，通过 `package.json` 的 `dsh` 字段声明身份，并以 `cordis.patch.yml` 挂入运行时：

```json
"dsh": {
  "id": "awbotdsh-intelligent-work",
  "name": "智慧工作",
  "version": "0.3.2",
  "client": {
    "platform": "web",
    "inject": ["@deepseek-ai/dsh-client-ui-slots", "..."]
  }
}
```

```yaml
# cordis.patch.yml
- insert:
    - id: awbotdsh-media
      name: '@aipdd/dsh-awbotdsh-media'
```

插件可以从三个方向扩展：

1. **Host 端**：注册工具（`ctx.tools.register`）、Web 路由（`ctx.webServer.register`）、Skill（`ctx.skills.register`）、后台服务。
2. **Client 端**：向内核的槽位注册界面（`ctx.slots.register` / `ctx.slots.inject`）。
3. **服务端**：通过 `ctx.provide` 提供能力，供其它插件 `ctx.get` 调用。

## 4. 槽位与界面扩展

Web 客户端的界面由 `@deepseek-ai/dsh-client-ui-slots` 的槽位系统组装：

- 每个槽位有 `kind`：`single`、`keyed`、`list`、`hoc`、`chain`。
- 注册时可带 `priority`（默认 0），同一 id/key 只有在**相同 priority** 时冲突；注册到更低 priority 会**遮蔽**原有条目。
- 因此**插件 UI 可以替代内核 UI**：用相同 id、更低的 priority 注册自己的页面；也可以向 `list` 槽位追加条目，或用 `hoc` 链包裹内核组件。
- 业务组件不直接接触 `ctx`：数据与回调通过派生的 props（`PropsRuntime`、`PropsRenderSlots`、`PropsStore`、inject 面）传入。

主要设置槽位：

- `settings.section`：设置页左侧导航的一项。
- `settings.app.general` / `settings.app.application`：应用设置卡片中的“通用设置”与“应用设置”分组（由 `awbotdsh-api-link` 汇总渲染）。

## 5. 我们的插件

自研插件均以 `@aipdd/dsh-awbotdsh-*` 命名，位于 `packages/client/`：

- **awbotdsh-api-link**：底层插件。承载 API 连接、模型网关、P2P 环境配置、平台资产与消息中心等共享能力，很多插件依赖它的配置与服务。
- **awbotdsh-browser**：浏览器与 RPA。
- **awbotdsh-media**（原 awbotdsh-drama）：音视频创作（含 AIPDD-VectCut 本地剪辑草稿，原独立插件已并入）。
- **awbotdsh-intelligent-work**：智慧工作（含知识库、知识中心、共享大数据、数字资产与 AI 邮箱；原 awbotdsh-knowledge、awbotdsh-marketing 已并入）。本插件的 `src/p2p/` 同时是插件内公共 P2P 服务（`awbotdshP2P`）：大数据分片按声明可用母机（Origin），数字资产记录自签、无母机。
- **awbotdsh-market**：AIPDD 技能与插件市场。
- **awbotdsh-small-world**：小世界（社交、直播、供需服务）。供需服务是其中一个页签，宿主服务、Agent 工具与技能都在同一个插件里。AI 邮箱与数字云盘已移至智慧工作。
- **aipdd-ds-harness-remote**：平台远程接入。

### 5.1 awbotdsh-api-link 是底层插件

`awbotdsh-api-link` 相当于底层的宿主能力插件，很多插件基于它里的配置运行。它对外提供的服务包括：

- `awbotdshEnv`：环境检测（运行时、依赖、IPv6、端口）。
- `awbotdshPlatformModel`：平台“模型设置”渠道的同步。
- `awbotdshPlatformAssets`：平台数字资产上传。
- `awbotdshMediaApi` / `aipddMedia`：AIPDD 多模态媒体接口。
- `p2pEnv`：环境级 P2P 配置（地址、端口、DHT 种子、磁盘配额）。
- `configForms`：跨插件读取与写入设置命名空间。

其它插件通过 `inject` 声明或 `ctx.get('<服务名>')` 取用，而不是各自重复实现或私存配置。卸载 api-link 会影响依赖它的插件，这是接受的设计。

## 6. 设置分层

设置按“离功能有多远”分四层：

| 层级 | 含义 | 位置 |
|---|---|---|
| L1 通用设置 | 整个客户端的基础偏好（账户、语言、外观、模型、插件管理、Agent 预设） | 主设置页导航 |
| L2 环境设置 | 运行环境与本机能力（依赖、端口、本地模型、P2P、凭据、IPv6） | 「环境监测」页；P2P 网络见「应用设置 → P2P 设置」 |
| L3 分类通用设置 | 某分类下多个工具共用（如营销工具的外观、解析模型、平台绑定） | 该应用卡片内 |
| L4 功能设置 | 只有一个功能才用到的配置或业务操作 | 该功能工作台 |

原则：通用设置与环境设置必须可被其他插件或 skill 发现并调用；只在单功能使用的业务操作留在工作台，不进设置。

## 7. 数据与凭据

- 插件数据默认在 `$DSH_HOME/<插件目录>`（`DSH_HOME` 缺省为 `~/.dsh`）。
- 密钥只存宿主凭据服务（`ctx.credentials`），界面只回显掩码；唯一例外是已配对的手机经 Noise 加密连接调用 `awbot.settings.get` 时，AIPDD Key 明文下发给这台手机并只存手机安全存储。
- 环境级 P2P 配置在 `$DSH_HOME/awbotdsh-p2p/settings.json`，由 `@deepseek-ai/dsh-p2p-core` 读写，供智慧分析的大数据与数字资产等共用。

## 8. 组装与启动

- `packages/bundle/*` 定义组合（`base`、`web-app`、`headless`、`sdk-app` 等），每个 bundle 是一层 cordis patch。
- `packages/boot/app-boot` 的 `initProfile` 为 Web/Desktop profile 写入默认插件（`DEFAULT_PROFILE_PLUGINS`）与 bundle 列表。
- `packages/util/official-bundles` 定义 profile 模板与需退役的历史 bundle。
- 桌面端由 Electron 宿主启动，Web 端由 `dsh web` 启动。

## 9. 开发与验证

- 规则的唯一真源：`AGENTS.md`（根入口），细则在 `docs/AGENTS.md` 与各 `packages/*/*/AGENTS.md`。
- 每个插件包的验证流程（三道门）：
  1. 类型检查：`pnpm --filter <包名> check`
  2. 测试：`pnpm --filter <包名> test`
  3. 打包：`pnpm --filter <包名> bundle`
- 全仓收口：`pnpm typecheck && pnpm lint && pnpm check:architecture`。

## 10. 核心原则速查

- 内核保持上游一致，自研能力放插件。
- 共享能力收拢到 `awbotdsh-api-link`，可发现、可调用。
- 自研代码只整合、不删除。
- 插件界面可以优先于内核界面的方式是槽位遮蔽（更低 priority），而不是改内核。
- 密钥进凭据服务，配置进 `$DSH_HOME`，插件彼此通过服务协作，不直接 import 对方的运行时实现。
