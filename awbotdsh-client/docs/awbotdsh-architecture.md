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
  "id": "awbotdsh-intelligent-ecosystem",
  "name": "智慧生态",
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

自研插件均以 `@aipdd/dsh-awbotdsh-*` 命名，位于 `packages/client/`。插件关系按依赖方向分三层：底层能力 → 生态核心与业务 → 消费方/独立业务插件；插件之间只通过 Cordis 服务和 `src/<插件>/public.ts`（或 `./api`）协作，不直接 import 对方运行时实现。

```
                 ┌──────────────────────────────┐
                 │ 宿主内核（@deepseek-ai/dsh-*）│
                 └──────────────┬───────────────┘
                                │
      ┌─────────────────────────▼─────────────────────────┐
      │ awbotdsh-api-link（底层平台能力，被所有业务插件依赖）│
      │ awbotdshLink · awbotdshPlatformModel · awbotdshMediaApi │
      │ aipddMedia · awbotdshPlatformAssets · awbotdshEnv · aiSurface │
      │ awbotdshBrowser · awbotdshLocalCompute · awbotdshPluginPackages │
      │ awbotdshApproval · awbotdshSelfWake · taskBoard · p2pEnv │
      └──────────────┬───────────────────────┬──────────────┘
                     │                       │
     ┌───────────────▼──────────────┐   ┌────▼─────────────────────┐
     │ awbotdsh-intelligent-ecosystem│   │ awbotdsh-media（创作）   │
     │ 生态核心 + 业务（./api 契约）  │   │ 72 工具箱 / ComfyUI /    │
     │ world · p2p · tickets · ledger │   │ AIPDDCut / 画布 / 3D 舞台 │
     │ apps · knowledge · mail · docs │   │ 完整创作工作台           │
     │ diagrams · content · runner    │   └────────────────────────────┘
     │ appCenter · creation 等       │
     └───┬──────────────────┬────────┘
         │                  │
   ┌─────▼───────────┐  ┌───▼─────────────┐
   │awbotdsh-secret-realm│  │awbotdsh-market │
   │消费 ./api（契约镜像） │  │技能/插件市场（独立）│
   └──────────────────┘  └─────────────────┘

  @aipdd/dsh-awbotdsh-host-kit：非插件，宿主面板路由/静态文件/JSON 收窄的公共库
```

### 5.0 各插件职责与依赖关系

| 插件 | 角色 | 提供的服务 | 依赖 | 谁在用 |
|---|---|---|---|---|
| `awbotdsh-api-link` | 底层平台能力 | `awbotdshLink`、`awbotdshPlatformModel`、`awbotdshModelDefaults`、`awbotdshMediaApi`、`aipddMedia`、`awbotdshPlatformAssets`、`awbotdshEnv`、`awbotdshBrowser`、`awbotdshLocalCompute`、`awbotdshPluginPackages`、`awbotdshApproval`、`awbotdshSelfWake`、`aiSurface`、`taskBoard`、`p2pEnv` | 只依赖宿主内核与 Remote fork（`mountRemote`） | 除 `awbotdsh-market` 外的业务插件 |
| `awbotdsh-intelligent-ecosystem` | 生态核心 + 业务主插件 | `./api` 契约：`awbotdshWorld`、`awbotdshP2P`、`awbotdshTickets`、`awbotdshReciprocity`、`awbotdshLedger`、`awbotdshApps`、`awbotdshIdentity`、`awbotdshContent`、`awbotdshKnowledge`、`awbotdshDocuments`、`awbotdshDiagrams`、`awbotdshRunner`、`awbotdshMail`、`awbotdshAppCenter`、`awbotdshCreation`、`awbotdshEcosystemInfo` | `@aipdd/dsh-awbotdsh-host-kit`；`awbotdsh-api-link`（media/env/platform/browser 等） | `awbotdsh-secret-realm`、外部插件 |
| `awbotdsh-media` | 完整创作（「创作」入口） | 无对外服务（内部 `src/tools/aipddcut`、原生工具箱 72 项等） | `awbotdsh-api-link`、`@aipdd/dsh-awbotdsh-host-kit` | 直接服务用户 |
| `awbotdsh-market` | 技能 / 插件市场（`main: awbotdsh-skills`） | 无 | 仅宿主 | 直接服务用户 |
| `awbotdsh-secret-realm` | 独立游戏插件（秘境奇遇） | `awbotdshSecretRealm` | `awbotdsh-intelligent-ecosystem` 的 `./api` | 直接服务用户 |

约束：
- **单向依赖**：`api-link` 不 import 任何业务插件；`secret-realm` 只 import 生态的 `./api` 类型，运行时经 `ctx.get` 解析服务；`media` 只依赖 `api-link` 与 `host-kit`。
- **契约镜像防漂移**：`secret-realm/src/contract.ts` 镜像 `ECOSYSTEM_SERVICE_NAMES`，`contract-drift.spec.ts` 对照生态常量；生态更新服务名时必须同步镜像，否则测试失败（本次已补上 `creation`）。
- **创作域归属**：`awbotdsh-intelligent-ecosystem/src/creations/` 是按生态模型融合的创作域（设置 42 字段、项目/分集/分镜、提示词、6 个文本工具箱执行器、图片生成、ComfyUI 连接、AIPDDCut 只读草稿、产物工作台聚合）；`awbotdsh-media` 仍是完整创作功能的实现（72 项工具箱、ComfyUI 工作台、AIPDDCut 41 个工具等），尚未全部迁完。两者数据根不同（生态 `$DSH_HOME/awbotdsh-ecosystem/creations`，media `$DSH_HOME/awbotdsh-media`，后者仅作为生态的只读导入源）；融合完成后 `awbotdsh-media` 从 `DEFAULT_PROFILE_PLUGINS` 移除并进入 `RETIRED_BUNDLES`。

各插件详情：
- **awbotdsh-api-link**：底层插件。承载 API 连接、模型网关、P2P 环境配置、平台资产与消息中心等共享能力，以及 AI 处理面与浏览器工作台（原独立 `awbotdsh-ai-surface`、`awbotdsh-browser` 已并入）；很多插件依赖它的配置与服务。
- **awbotdsh-media**（原 awbotdsh-drama）：音视频创作。内置 AIPDDCut 本地剪辑草稿（原独立 `awbotdsh-vectcut` 插件已改名为 AIPDDCut 并入，退役名保留在 `RETIRED_BUNDLES`），以及原生工具箱（72 个工具种类）、ComfyUI 工作台、影视画布、3D 导演台、3D 服装设计、素材库与资产管理。它是生态创作域（`src/creations/`，逐步融合中）的完整实现来源。
- **awbotdsh-intelligent-ecosystem**（`@aipdd/dsh-awbotdsh-intelligent-ecosystem`）：智慧生态。原 `awbotdsh-intelligent-work`（智慧工作）与 `awbotdsh-small-world`（小世界）合并为一个侧栏入口，旧插件 id 只作为迁移来源；数据根为 `$DSH_HOME/awbotdsh-ecosystem`。插件内按域组织：世界（社交、私域直播、供需）、应用中心、智慧分析、日常工作（含编程卡片）、创作域（`src/creations/`）、营销工具、AI 邮箱、知识库与数字资产；域之间经服务或签名记录协作，不互相 import 运行时实现。`src/p2p/` 仍是插件内公共 P2P 服务（`awbotdshP2P`）：大数据分片按声明可用母机（Origin），数字资产记录自签、无母机。日常工作里的演示画布（`src/daily/presentation/`）以帧序列组织画布，帧只引用已有产物（PPT 页、表格视图、Markdown、HTML 原型、思维导图、公开网页嵌入），放映页在 `/api/intelligent-work/daily/presentation/present` 按需解析。知识库沿用文档/纲要/摘要/剪藏线（`src/knowledge/doc-markdown.ts`、`src/knowledge/clip.ts`），PDF 分节读取在 `src/daily/pdf/outline.ts`。
- **awbotdsh-market**：AIPDD 技能与插件市场。只依赖宿主，不依赖 `api-link` 也不依赖 `host-kit`。
- **awbotdsh-secret-realm**：秘境奇遇，独立游戏插件；单向依赖生态 `./api`。生态缺失时仍注册状态查询路由与工具，但业务动作返回 `ECOSYSTEM_REQUIRED`（阻塞态）。
- **@aipdd/dsh-awbotdsh-host-kit**：宿主面板的公共工具库（面板静态文件白名单 / 所有者校验 / JSON 收窄），不是 Cordis 插件。

已退役并已从 `packages/client/` 清理的旧目录：`awbotdsh-insight`、`awbotdsh-knowledge`、`awbotdsh-supply`、`awbotdsh-small-world`、`awbotdsh-vectcut`（对应实现已分别并入 `awbotdsh-intelligent-ecosystem` 与 `awbotdsh-media`；其中 `awbotdsh-knowledge`、`awbotdsh-small-world`、`awbotdsh-vectcut` 的旧包名保留在 `packages/util/official-bundles/src/bundles.ts` 的 `RETIRED_BUNDLES` 里供老 profile 识别）。

平台远程接入（Remote，`@aipdd/aipdd-ds-harness-remote`）不再作为独立 bundle 加载：它由 `awbotdsh-api-link` 在 `src/integrations/remote.ts` 里以子 fiber 唯一挂载，配置放在 api-link 条目的 `remote` 字段下（`src/config.ts` 的 `remote` volatile 段）。否则 `dshRemoteControl` 会被重复注册（`SERVICE_PROVIDE_CONFLICT`）。

### 5.1 awbotdsh-api-link 是底层插件

`awbotdsh-api-link` 相当于底层的宿主能力插件，很多插件基于它里的配置运行。它对外提供的服务包括：

- `awbotdshEnv`：环境检测（运行时、依赖、编程工具链、IPv6、端口）与按项安装；编程卡片的工具链状态只读这里。
- `awbotdshLink`：当前平台配对档案的只读绑定视图，供本机插件读取设备绑定与平台账号来源，不各自解析 `link.json`。
- `awbotdshPlatformModel`：平台“模型设置”渠道的同步。
- `awbotdshPlatformAssets`：平台数字资产上传；数字资产面板的本地根目录、云端来源与 P2P 网络读写由 api-link 的数字资产服务承载（`src/assets/service.ts`）。
- `awbotdshMediaApi` / `aipddMedia`：AIPDD 多模态媒体接口。`awbotdshMediaApi` 提供 `status`、`call`、`matrix` 与图片生成/编辑桥 `imageGenerate` / `imageEdit`（按官方 https://app.aipdd.work/docs 的图片异步任务路径 `/images/generations/{id}` 与 `/images/edits/{id}` 轮询）；`aipddMedia` 提供 `api`（请求内核与任务查询）、`volc`（MediaKit）与 `compute`（算力广场 / NewAPI）。
- `p2pEnv`：环境级 P2P 配置（地址、端口、DHT 种子、磁盘配额）。
- `configForms`：跨插件读取与写入设置命名空间。

其它插件通过 `inject` 声明或 `ctx.get('<服务名>')` 取用，而不是各自重复实现或私存配置。卸载 api-link 会影响依赖它的插件，这是接受的设计。平台账号、成员令牌、配对密钥与 API Key 只进宿主凭据服务（`ctx.credentials`），插件配置与状态库不保存密钥明文。

源码按域分目录（`src/account/`、`src/models/`、`src/environment/`、`src/keys/`、`src/assets/`、`src/media-api/`、`src/multimodal/`、`src/network/`、`src/inbox/`、`src/tasks/`、`src/mobile/`、`src/integrations/`、`src/core/`、`src/ai-surface/`、`src/browser/`），装配入口是 `src/compose.ts`，宿主 Web 路由在 `src/routes/`，客户端界面在 `src/client/`（原独立浏览器插件的客户端卡片在 `src/client/browser/`）。

### 5.2 日常工作 · 编程卡片

编程卡片是「日常工作」工作台里的一张卡：绑定本机工程、把命令交给宿主 shell 执行、在本机预览。它只消费宿主已有的服务，不自己实现执行器或工具链安装。

- **工程绑定与模板**：绑定本机绝对路径，按 `package.json`、锁文件与构建文件识别 Web / 微信小程序 / 安卓 / Flutter / Node / Python，并给出可执行预设；也可用内置模板（纯静态网页、Node HTTP、Python CLI、微信小程序）新建工程，或浅克隆 Git 仓库后绑定。识别不到时保留 `unknown`，由用户手填命令，不猜命令。实现见 `src/daily/code/detect.ts` 与 `src/daily/code/templates.ts`。
- **宿主 shell 执行**：安装、开发、构建、测试与自定义命令都交给宿主 `shell` 服务在工程目录后台执行，卡片只维护运行记录、日志与停止。宿主没有挂载 `shell` 时（如 Web 外壳）卡片只读。接线见 `src/index.ts`，运行与日志见 `src/daily/code/service.ts`。
- **二次确认与超时**：`package.json` 里的已知 scripts 与识别/模板预设直接启动；其它命令必须带 `confirm: true`，否则只返回将执行的命令与 cwd、不启动进程，已知命令后面出现 shell 组合、重定向或命令替换时同样按自定义命令处理。单次运行默认最长 120 分钟，可在 1–480 分钟内指定，到时强制结束并标记 `timeout`；这不改变宿主 shell 的全局上限。
- **Git**：只读当前分支、最新提交与改动列表，可按需 `git init`；不暂存、提交、推送或切换分支。实现见 `src/daily/code/git.ts`。
- **预览与截图**：从运行输出识别本机端口用于预览，不做可达性承诺。Web 用环境监测报告的本机 Chrome/Chromium 无头截图；微信小程序经官方 CLI 打开开发者工具后按自动化端口读取指定页面截图、页面路径与控制台错误；安卓经 adb 安装 APK 并读取截图、界面文字、可点坐标、闪退与运行日志。实现见 `src/daily/code/wechat.ts` 与 `src/daily/code/android.ts`。
- **产物打包**：构建后扫描常见产物目录，把工程内顶层产物目录打成 `tar.gz`，落在 `$DSH_HOME/awbotdsh-ecosystem/code-artifacts/`；预览截图与无头浏览器配置也在同一目录。
- **环境监测按需安装**：工具链状态只读 `awbotdshEnv`（Node、Python、Git、微信开发者工具、Android JDK/SDK/模拟器、Flutter、Chromium 渲染内核），缺项经 `awbotdshEnv.install` 按项安装后回读；未挂载环境监测时卡片只读并说明缺哪项能力。

支持范围是 Web、微信小程序与 Android 的本机运行与预览，不做云端试跑或发布，交付物留在本机。卡片对外的路由与 Agent 工具分别在 `src/daily/routes.ts` 与 `src/daily/code/tools.ts`，具体动作与参数以那里的注册代码为准。

与 `awbotdsh-api-link` 的关系：环境监测与工具链安装来自 `awbotdshEnv`；平台配对档案经 `awbotdshLink` 只读取得，设备绑定与平台账号不另存一份；数字资产面板的读写由 api-link 的数字资产服务承载，本插件保留旧云盘台账与分享链接的迁移。编程卡片自身只存本机路径与命令，不保存任何凭据。

### 5.3 MCP 通道

智慧生态同时接两条 MCP 通道，都复用内核既有实现，不新增插件。

- **入站**：插件经 `ctx.tools.register` 注册的 Agent 工具自动由 api-link 挂载的 `@deepseek-ai/dsh-mcp-server` 投影到本地 `/mcp` 端点（Streamable HTTP，Bearer 令牌在 `$DSH_HOME/mcp-server.json`），外部 MCP 客户端无需第二份目录。
- **出站**：`src/mcp-builtin.ts` 通过 `mcpManager.register('awbotdsh-ecosystem', …)` 注册一个内置 stdio 服务（子进程入口 `lib/mcp-builtin-worker.js`，由 `pnpm mcp:worker` 构建、依赖外部化）。工具包括知识检索/纲要/摘要、表格视图、演示纲要、Office 与会议；会议经桥接回调主进程，worker 不另建状态。注册随插件生命周期回收，MCP Hub（awbotdsh-market 的技能页）在运行列表里以「由插件注册」显示，只可测试与重启，不可在 Hub 里改写配置。

## 6. 设置分层

设置按“离功能有多远”分四层：

| 层级 | 含义 | 位置 |
|---|---|---|
| L1 通用设置 | 整个客户端的基础偏好（账户、语言、外观、模型、插件管理、Agent 预设） | 主设置页导航 |
| L2 环境设置 | 运行环境与本机能力（依赖、编程工具链、端口、本地模型、P2P、凭据、IPv6） | 「环境监测」页；P2P 网络见「应用设置 → P2P 设置」 |
| L3 分类通用设置 | 某分类下多个工具共用（如营销工具的外观、解析模型、平台绑定） | 该应用卡片内 |
| L4 功能设置 | 只有一个功能才用到的配置或业务操作 | 该功能工作台 |

原则：通用设置与环境设置必须可被其他插件或 skill 发现并调用；只在单功能使用的业务操作留在工作台，不进设置。

## 7. 数据与凭据

- 插件数据默认在 `$DSH_HOME/<插件目录>`（`DSH_HOME` 缺省为 `~/.dsh`）。智慧生态的数据根是 `$DSH_HOME/awbotdsh-ecosystem`；首次启动把 `$DSH_HOME/awbotdsh-intelligent-work` 与 `$DSH_HOME/awbotdsh-insight` 合并进来，源目录保持原样、不覆盖已有文件（`src/settings.ts`）。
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
- 本机执行只经宿主能力：编程卡片用宿主 `shell` 跑命令、读 `awbotdshEnv` 装工具链，自定义命令先二次确认，卡片不自己安装工具链也不做云端试跑或发布。
