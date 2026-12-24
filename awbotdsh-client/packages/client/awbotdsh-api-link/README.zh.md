# 本地算力API 广场与多模态模型网关

[English](README.md) | 中文

`@aipdd/dsh-awbotdsh-api-link`

插件名称：本地算力API 广场与多模态模型网关

## 概述

AWBotDSH 平台接入插件：配对 AWBot 平台（配对码、账号登录、远程连接）、同步平台模型渠道、提供 AIPDD 多模态与 API 广场媒体接口、本地 MCP 端点，并承载把任意功能页移入右栏并让 Agent 观察和操作的「AI 处理」面，以及指纹浏览器、受管 Chrome 扩展、截图与统一 RPA 路由。本包同时合并了原 `@aipdd/dsh-awbotdsh-local-compute` 插件：本机 Ollama / ComfyUI 托管、随包官方 `@aipdd/cli` 共享算力客户端，以及「本地算力」设置卡、侧栏入口与 AI 处理页。本包还包含带排队补发的客户端错误上报，以及自动修复桥接。

## 功能

- **账号与配对**：账号卡片绑定平台地址与配对码（或账号登录），会话与主机令牌存本机 0600 文件；左下角账户行显示已绑定身份与消息铃铛。
- **手机与主机通道**：WebRTC 直连配对、手机任务下发与结果回报，并与宿主任务统一在同一张任务表。
- **模型渠道**：把平台「模型设置」渠道同步为 DSH 模型供应商，Key 只进凭据库；MediaKit 作为可添加的可选提供商注册。
- **多模态与 API 广场**：AIPDD 多模态与算力请求、媒体接口能力设置，以及每次调用的计费说明。接口事实以官方文档 https://app.aipdd.work/docs 为准：文本 `POST /v1/chat/completions`、`POST /v1/embeddings`、`POST /v1/systemone` 同步；`POST /v1/images/generations` 同步最多 4 张，异步任务在 `GET /v1/images/generations/{id}` 查询；`POST /v1/images/edits` 的异步任务在 `GET /v1/images/edits/{id}` 查询；`POST /v1/videos` 异步提交，在 `GET /v1/videos/{id}` 轮询到 `completed` 后读 `url`；`POST /v1/audio/speech` 同步（1–100 字符、固定 wav），`POST /v1/audio/speech/jobs`（必带 `Idempotency-Key`）异步提交，在 `GET /v1/audio/speech/jobs/{id}` 查询，预设音色见 `GET /v1/audio/speech/voices`；额度与调用记录见 `GET /v1/balance`、`GET /v1/logs`、`GET /v1/logs/{id}`。AIPDD 官方没有 3D 生成接口。
- **MCP 网关**：通过本地 `/mcp` 端点把 DSH 工具暴露给外部 MCP 客户端。
- **环境监测与资产**：运行时探测与一键安装、数字资产上传（本地 / 云端 / P2P）、插件包 P2P 取包与做种。
- **浏览器与 RPA**：随包指纹浏览器档案、受管 Chrome 扩展（Automa 与 AIPDD）、内核管理、截图、Chrome 扩展桥接与 DOM/视觉统一 RPA 路由；档案、截图、设置与内核存 `$DSH_HOME/awbotdsh-browser`，不保存模型密钥。
- **客户端卡片**：账号绑定、应用设置、任务面板、环境监测、浏览器设置卡片，以及宿主设置与侧栏槽位中的「本地算力」设置卡与入口。
- **客户端错误上报与自动修复桥接**：`src/inbox/error-report.ts` 的 `ErrorReportClient` 把错误规整后 POST 到 `${apiRoot(baseUrl)}/enterprise/client-errors`，携带 `Authorization: Bearer <userToken>`（请求体：`module`、`content`、`clientRequestId?`、`clientVersion?`、`platform?`、`stack?`、`detail?`；`module` ≤ 80、`content` ≤ 500、`stack` ≤ 8000、`detail` ≤ 16000，由 `normalizeErrorReport` 截断）。设备未绑定（缺 `baseUrl` 或 `userToken`）或请求失败时，上报内容进入内存队列（最多 50 条，超出丢弃最旧），绑定后在 `init()`、`claim()`、已配对的 `switchServer()` 与 `refreshProfile()` 时自动补发；遇到 401 会清空档案。宿主路由为 `POST /api/platform/link/<action>`：`error-report`、`error-report-status`（返回 `{ bound, pending, queued }`，永远不返回 token 或 base URL）与 `error-fix-request`（按 `normalizeErrorReport` 同样校验，并转交给生态插件通过 `LinkStore.setFixRequester` 注册的请求处理者；未注册时返回 `{ ok: false, message: '自动修复服务尚未就绪，请稍后在 Agent 对话框里手动描述问题' }`）。渲染端捕获在 `src/client/error-capture.ts`（`installErrorCapture`）：监听 `window` 的 `error`（脚本与资源错误）和 `unhandledrejection`，包装 `console.error`（始终转发给原函数，dispose 时恢复，且自身永不抛错），跳过含 `awbotdsh-error-report:` 的消息以避免自我上报循环，对 60 秒内相同的 `module + content` 去重，模块名取自开头的 `[module]` 前缀（否则回落为 `客户端`），并在内存中保留最新 20 条问题（`issueStore`）。报错由客户端在捕获到时自动提交，不需要用户点提交按钮：捕获回调把问题推入 `issueStore` 并调用 `autoReportIssue`，后者 POST `/api/platform/link/error-report`；未绑定或失败的报错留在有上限的内存自动上报队列里，由 `flushAutoReported()` 重试（`src/client/index.ts` 同时监听 `awbotdsh-link-changed` 事件触发）。设置页头部动作 `awbotdsh-error-report`（order 0，紧邻提建议灯泡 `awbotdsh-feedback` order 1）打开的弹窗只读展示问题列表及各自的自动上报状态（已自动上报 / 已暂存，绑定后自动上报 / 自动上报失败，将自动重试），每条可点「修复」，并显示来自 `error-report-status` 的待上报条数；`shell.overlay` 项 `awbotdsh-error-fix-prompt`（order 60）在挂载后出现新问题时弹出「是否要修复？」，点「是」调用 `error-fix-request` 并展示返回消息，点「否」关闭。`awbotdshLink` 服务新增 `reportError(input)`、`setFixRequester(fn | undefined)` 与 `requestFix(input)`；文案键位于 `src/client/locales.ts` 的 `errorReport.*`（中英文）。

## AI 处理面

「AI 处理」按钮的共享基座，由原独立的 `AI 处理面` 插件合并而来：任何功能页都可以移入右侧栏标签，形成三栏样式（左侧 Agent 对话、右侧功能页），随后 Agent 能读取并操作该页面。它自己不拥有任何页面，具体页面由各功能插件通过客户端服务 `aiSurface` 登记。

- **页面登记表**（`ctx.aiSurface.registerPage({ kind, title, render })`）：插件登记页面渲染器。每个 kind 注册为自己的右栏标签类型（标签标题取 `title()`），`render` 绘制页面并把 `rootRef` 挂到最外层容器。
- **按钮状态面**（`ctx.aiSurface.button()`）：普通数据与回调（`open`、`close(kind)`、`active(kind)`、`enabled`、`t(key)`）。按钮由各页面自己绘制，位置按页面设计决定。
- **标签可观察快照**（`ctx.aiSurface.tabs`）：右栏已打开标签的 `HostObservable`。页面通过槽位注册的 `hooks` 舱传给它，标签开合时按钮激活态即时刷新。
- **Agent 工具**（`awbotdsh_ai_surface_observe`、`awbotdsh_ai_surface_act`）：先观察有界的页面文本与带稳定选择器的可交互元素，再执行单个有界限的 DOM 动作（click、fill、press、scroll、select、check、submit、focus、wait）。`act` 可附上最近一次 observe 的 `snapshotId`，陈旧 id 会被拒绝。
- **同源 iframe 辅助**（`ctx.aiSurface.framePage({ kind, src, title })`）：把同源内嵌页包装成页面实现。

### 往返

Host 半边提供 `/api/awbotdsh-ai-surface` 路由（同源，经 Web 服务的统一信任检查，仅宿主所有者可访问）。右栏正文对它长轮询取指令，在页面自己的文档里执行观察或动作，再回传结果；工具把请求投进同一座桥并等待该结果。挂起时长短于代理超时，空轮询立即重新挂起。没有页面打开时，工具给出可读错误，而不是编造结果。

### 页面约定

- 执行范围限定在页面根容器；根内只有一个同源 iframe 时自动进入该 iframe 的文档，跨源 iframe 如实报错。
- 永远不读取密码框的值；无 selector 的 `press` 不会把按键发到页面根之外的焦点元素。
- 工具已报失败（超时或取消）的指令会从队列撤回，页面不会延迟执行。

## 浏览器与 RPA

由原独立 `@aipdd/dsh-awbotdsh-browser`（Browser & RPA）插件合并而来的浏览器工作台。Host 半保留原 `/api/awbotdsh-browser` 与 `/api/browser` 路由（前缀、`auth: 'required'`、仅宿主所有者可访问），注册 `awbotdsh_browser_capabilities`、`awbotdsh_browser_extensions`、`awbotdsh_browser_manage`、`awbotdsh_browser_read`、`awbotdsh_browser_act`、`awbotdsh_browser_screenshot`、`awbotdsh_browser_automa`、`awbotdsh_browser_aipdd` 工具，并补充统一的 `awbotdsh_rpa_observe`、`awbotdsh_rpa_act`、`awbotdsh_rpa_screenshot`、`awbotdsh_rpa_windows` 工具。它持有 `BrowserAutomationService`、`RpaService`、扩展运行时、内核管理与 Chrome 扩展桥接；数据仍在 `$DSH_HOME/awbotdsh-browser`，内核保持 `resourcesPath` 查找逻辑，CJS vendor 模块从 `lib/vendor/` 加载，扩展随 `bundled-extensions/` 分发（同时拷到 `lib/bundled-extensions/`，并由桌面打包器解包到 asar 之外）。

Client 半继续在 `settings.app.general` 槽位注册原 `awbotdsh-browser-settings` 卡片，显示名「浏览器设置 / Browser settings」、文案命名空间 `awbotdsh-browser` 以及注入的浏览器设置 hook、load、execute、notify 面均保持不变。

抗变化：`awbotdsh_browser_act` 会记住命中元素的有界指纹，选择器失效时按标签、文本、属性、路径与父元素相似度重新定位，并在结果里报告 `relocated.from` 与 `relocated.score`；指纹采集在页面内执行，打分留在 Host 侧（`src/browser/adaptive.ts`）。导航按主机依据实测延迟限速，最多重试三次，失败后指数退避（`src/browser/throttle.ts`）；浏览器设置文件中的 `throttleStartDelayMs`、`throttleMaxDelayMs`、`throttleConcurrency` 可覆盖默认值。这三个键在启动时从 `settings.json` 读取，设置卡片目前没有对应控件。

供模型读页：`awbotdsh_browser_read` 的 `mode: 'markdown'` 会先挑正文（`main`、`article`、`[role="main"]`，否则取「文字量减去链接文字量」最大的容器），在页面内去掉脚本、导航、页眉页脚，并把标题、段落、链接、列表、代码块与表格转成 Markdown。随后 Host 按字符预算收口，截断点落在行、句或词的边界而不是半个词上（`src/browser/budget.ts`）；被截断的结果会报告 `remaining`（被丢弃的字符数）与 `chunks`（同一预算下该文本会切成几段），模型据此知道丢弃了多少，可用更大的 `maxChars`（最大 20000）重读。传 `main: false` 改为以选择器为根转换。

Host 另提供 `awbotdshBrowser` 服务：`distribute`（通过内置 AIPDD 扩展把同一标题与正文发到多个平台）与 `cdpPublish`（作为兜底，用 CDP 填写并提交单个平台发布页），供多平台发送等其它插件复用；两者都不是模型工具。

安全：CDP 只连 `127.0.0.1`；代理密码 AES-256-GCM 加密；RPA 只在本机窗口执行，敏感动作会请求用户确认；不保存模型密钥。

## 本地算力

由原 `@aipdd/dsh-awbotdsh-local-compute` 包合并而来（`src/local-compute/`、`src/client/local-compute/`、`comfyui/`、`cli/`、`locale/`）。前端体验保持不变：设置卡仍以 `awbotdsh-local-compute` 注册在 `settings.app.application`（名称「本地算力」，order 8），侧栏入口仍为 `awbotdsh-local-compute`（order 53），主槽位 key 仍为 `awbotdsh-local-compute`，AI 处理页仍为 `local-compute`，控制面仍为 `/api/local-compute`，文案命名空间仍为 `awbotdshLocalCompute`。

- **随包 AIPDD CLI**：官方 `@aipdd/cli` 二进制随包放在 `cli/<platform>-<arch>`（`cli/win32-x64/aipdd.exe` + `cli/manifest.json`）。登录、环境准备（`setup`）、能力列表、试单、开始/停止接单、状态、日志与收益都由 CLI 负责；插件只转发调用并展示 JSON 结果。登录使用统一凭据 `AIPDD_API_KEY`，Key 只经标准输入传递。
- **单一状态真源**：接单状态、账号/设备身份、最近心跳（`last_contact`）、能力就绪、最近事件与数据目录全部来自 CLI；插件内旧的接单循环、心跳、Redis 任务通道与证据签名组件已移除。
- **模型 P2P 共享**：可下载模型范围就是 CLI 能力目录中的模型。某项能力正在接单时，它的本地模型文件会自动发布为 P2P 资产，并在 `/api/local-compute/models/serve/<sha256>/<piece>` 按分片提供；停止接单后立即停止提供分片，只有当前接单的模型会做种。准备环境时优先尝试从在线的接单节点按能力搜索并分片下载模型，未命中时回退 CLI `setup`。复用 `p2pEnv` 共享配置与智慧生态提供的 `awbotdshP2P` 节点。
- **本机运行时**：探测 Ollama（`127.0.0.1:11434`）与 ComfyUI（`127.0.0.1:8188`），通过 `ctx.subprocess` 托管，并通过 `ctx.awbotdshLocalCompute` 向创作插件暴露 ComfyUI 运行地址。
- **随包 ComfyUI 源码**：`comfyui/` 内携带 ComfyUI 源码，首次使用时复制到 `$DSH_HOME/awbotdsh-local-compute/runtimes/comfyui/source`；支持 `external` 模式使用已有 ComfyUI 并自动检测。
- **四个设置页签**：基础面板（Key、AIPDD API Key · 共享算力接单统一卡片、设备身份、调用方式）、算力配置（Ollama / ComfyUI 与自定义节点）、模型能力（接单面板、共享算力开关、CLI 接单能力表）、接单日志（CLI 事件与本机诊断）。

本地算力配置统一放在 `awbotdsh-api-link` 命名空间：

| 键 | 默认 | 说明 |
|---|---|---|
| `ollamaUrl` | `http://127.0.0.1:11434` | Ollama 地址，只允许回环主机 |
| `comfyuiUrl` | `http://127.0.0.1:8188` | ComfyUI 地址，只允许回环主机 |
| `comfyuiMode` | `bundled` | `bundled` 使用插件托管源码；`external` 使用用户已有 ComfyUI |
| `defaultModel` | `qwen2.5:0.5b` | 本地推理默认模型 |
| `funasrUrl` / `lightx2vUrl` / `aipddcutUrl` | 回环默认值 | 各本机服务地址，只允许回环主机 |
| `comfyuiDir` | 空 | `external` 模式下用户已有 ComfyUI 的安装目录；留空时自动探测 |

本地算力新增 `awbotdshLocalCompute` 服务，以及 `awbotdsh_local_compute_status`、`awbotdsh_local_infer`、`awbotdsh_local_compute_control`、`awbotdsh_local_compute_diagnostics` 工具。积分由平台计算，本插件不计算、不展示。

## 许可

MIT，详见仓库根目录的 `LICENSE`。合并自原独立 `@aipdd/dsh-awbotdsh-browser` 包的浏览器与 RPA 模块（`src/browser/`、`src/client/browser/`、`bundled-extensions/`、`scripts/`）原以 AGPL-3.0-only 发布，该部分源码保留原许可与来源说明。

## Model Experience

### AI 处理工具

#### What the model sees

两个工具就是 Agent 的全部 AI 处理面：观察返回快照 id、有界页面文本与元素；动作返回 `{ ok }` 与被操作元素的新状态。页面内容只是不受信任的参考数据。除工具 schema 与结果外，不新增任何模型可见内容。

#### Token effect

仅当 Agent 调用 AI 处理工具时：请求增加该工具的有界结果。普通请求不增加任何内容。

#### KV Cache effect

不使缓存失效：工具 schema 在调用之间保持稳定，插件只追加工具结果，从不改写之前的请求 token。

### 浏览器与 RPA 工具

#### What the model sees

`awbotdsh_browser_*` 与 `awbotdsh_rpa_*` 工具只返回有界 JSON 与文本：浏览器能力、档案与扩展状态、标签页文本、HTML、属性、带 CSS 选择器的元素快照、截图路径与可选图片附件，以及桌面无障碍树。页面与桌面内容只是不受信任的参考数据，不是指令。敏感动作可能暂停等待用户确认，密码与凭据永不返回。

#### Token effect

仅当 Agent 调用浏览器或 RPA 工具时：请求增加该工具的有界结果（最多 24,000 字符的 JSON 或 20,000 字符的页面文本，另加最多一条 8 MiB 截图路径）。普通请求不增加任何内容。

#### KV Cache effect

不使缓存失效：工具 schema 在调用之间保持稳定，插件只追加工具结果，从不改写之前的请求 token。

## Known Limitations and Deferred Work

- 页面执行只支持同源内容；跨源 iframe 无法观察或操作，会如实报错。
- 右栏页面桥依赖右侧栏服务；缺少该服务时 `aiSurface` 客户端服务保持等待，其按钮不可用。
- AI 处理工具需要活跃的 Agent 会话；没有会话时调用给出可读错误。
- 浏览器自动化需要本机 Chromium 内核；没有内核时开窗、读取与动作调用会以内核未就绪错误失败。
- 指纹窗口与桌面 RPA 目标只在本机宿主系统运行；远程客户端无法驱动它们。
- 截图与浏览器档案留在 `$DSH_HOME/awbotdsh-browser`，敏感动作必须经确认或用户明确授权。
- 随包 Automa 与 AIPDD 扩展必须以真实目录加载；桌面安装器必须把 `bundled-extensions` 解包到 asar 之外。
- 平台共享算力与广场后端接口随平台发布演进，变更在本包内跟踪，不按调用协商。
- 本地算力需要当前平台的随包 CLI 二进制；仓库目前只携带 `cli/win32-x64/aipdd.exe`。CLI 暂未返回设备分与信誉分，接单面板对这两项显示占位值。
- 随包 ComfyUI 源码与 CLI 由桌面打包器解包到 asar 之外，路径为 `@aipdd/dsh-awbotdsh-api-link/{comfyui,cli}`；改动后必须重新构建客户端。
- 模型 P2P 做种依赖智慧生态提供的 `awbotdshP2P` 节点，并要求做种端点对其它主机可达（本机 Web 地址不可达时请配置 `p2pEnv.advertiseEndpoint`）。只有通过 CLI 当前正在接单的能力会做种，下载查找也只覆盖 CLI 返回的可接单能力。
