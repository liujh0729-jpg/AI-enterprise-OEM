# API 与平台连接

[English](README.md) | 中文

`@aipdd/dsh-awbotdsh-api-link`

## 概述

AWBotDSH 平台接入插件：配对 AWBot 平台（配对码、账号登录、远程连接）、同步平台模型渠道、提供 AIPDD 多模态与 API 广场媒体接口、本地 MCP 端点；与独立 AI 处理面、Browser & RPA 插件合并后，本包同时承载把任意功能页移入右栏并让 Agent 观察和操作的「AI 处理」面，以及指纹浏览器、受管 Chrome 扩展、截图与统一 RPA 路由。

## 功能

- **账号与配对**：账号卡片绑定平台地址与配对码（或账号登录），会话与主机令牌存本机 0600 文件；左下角账户行显示已绑定身份与消息铃铛。
- **手机与主机通道**：WebRTC 直连配对、手机任务下发与结果回报，并与宿主任务统一在同一张任务表。
- **模型渠道**：把平台「模型设置」渠道同步为 DSH 模型供应商，Key 只进凭据库；MediaKit 作为可添加的可选提供商注册。
- **多模态与 API 广场**：AIPDD 多模态与算力请求、媒体接口能力设置，以及每次调用的计费说明。
- **MCP 网关**：通过本地 `/mcp` 端点把 DSH 工具暴露给外部 MCP 客户端。
- **环境监测与资产**：运行时探测与一键安装、数字资产上传（本地 / 云端 / P2P）、插件包 P2P 取包与做种。
- **浏览器与 RPA**：随包指纹浏览器档案、受管 Chrome 扩展（Automa 与 AIPDD）、内核管理、截图、Chrome 扩展桥接与 DOM/视觉统一 RPA 路由；档案、截图、设置与内核存 `$DSH_HOME/awbotdsh-browser`，不保存模型密钥。
- **客户端卡片**：账号绑定、应用设置、任务面板、环境监测与浏览器设置卡片等宿主设置与侧栏槽位卡片。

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
