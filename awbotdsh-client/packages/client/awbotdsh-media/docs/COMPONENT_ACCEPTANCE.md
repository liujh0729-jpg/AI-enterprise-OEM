# 创作插件组件验收（v1）

- 标尺：[ARCHITECTURE.md](ARCHITECTURE.md)（冻结 v1.0）、[CONTRACT.md](CONTRACT.md)
- 写法：每条写「期望」（用户/模型可见结果）+「证据」（命令或测试文件）。**没有实跑过的项一律记入 §8，不写「已通过」。**
- 通用命令（仓库根目录）：

```bash
pnpm install
pnpm --filter @aipdd/dsh-awbotdsh-media check
pnpm --filter @aipdd/dsh-awbotdsh-media bundle
pnpm exec vitest run packages/client/awbotdsh-media/tests
pnpm --filter @aipdd/dsh-awbotdsh-media smoke   # 见 §7，无密钥时媒体阶段自动跳过
```

## 1. 首页入口卡片

首页是卡片式入口：**5 个主入口**，另加 1 张「3D / 白模」素材卡，卡片总数 6。ComfyUI 依赖本机服务与可选安装，固定为最后一张卡，不挡开箱即用的入口。

| # | 验收项 | 期望 | 证据 |
| --- | --- | --- | --- |
| 1.1 | 卡片集合与顺序 | 固定 6 张：音视频工具 → 影视画布 → AI 剪映自动化 → AI图像创作 → 3D / 白模（素材卡）→ ComfyUI（最后一张）；两次渲染顺序一致 | `panel/app.js` `renderHome()` 的 `cards`；`panel/locales.js` `home.*` 中英成对；`tests/panel-home.client.spec.ts`（顺序稳定） |
| 1.2 | 旧卡移除 | 首页不再出现「图像创作工具」卡片，图像能力只在编辑器右侧面板 | `tests/image-editor-card.client.spec.ts`（`#app .feature-card` 为 6、不存在 `[data-act="open-image-tools"]`、页面不含「图像创作工具」） |
| 1.3 | AI图像创作卡片 | 点「打开」向宿主发 `awbotdsh-media:open-image-editor`（同源）；编辑器以全屏 workbench 打开 | 同上（断言 postMessage 载荷 + origin）；`src/client/index.ts` `openImageEditor` |
| 1.4 | 旧深链兼容 | 旧 action `open-image-tools` 仍转发为 `open-tools` + `category=image`，不报错、不残留卡片 | 同上第二个用例 |
| 1.5 | 旧岗位引导已移除 | 首页没有岗位引导、工作方式徽章、下一步与切换入口；旧的 persona 存储键不再重排卡片；文案里没有 `persona.*` 键 | `tests/panel-home.client.spec.ts`（无 `[data-act^="persona-"]`、旧键失效、locale 无 `persona.*`） |

## 2. 「图片编辑」更名「AI图像创作」

| # | 验收项 | 期望 | 证据 |
| --- | --- | --- | --- |
| 2.1 | 宿主文案 | `home.imageEditorTitle` = 「AI图像创作」/「AI image creation」；描述列出文生图、图生图、去水印、修复放大、智能消除 | `panel/locales.js` |
| 2.2 | 编辑器文案 | 8 种语言 zh/en/ja/fr/es/ru/ar/vi，键为英文原文；切换语言不改文档、焦点与未保存输入 | `src/client/editor/editor-translations.ts`（`EditorLocale`）；`tests/editor-translations.client.spec.ts` |
| 2.3 | 命名范围 | 目录仍是 `src/client/editor/`；旧称只出现在兼容注释与本文档 | `docs/IMAGE_EDITOR_COMPLETION.md`、`src/client/editor/entry-context.ts` |
| 2.4 | 画布互入口 | 图片节点与分镜卡缩略图上的「在 AI 图像创作中打开」按一次只加一个按钮，带上项目与相对路径 | `tests/image-editor-card.client.spec.ts`（canvas image entry 三例） |

## 3. 右侧「AI图像工具」5 项能力

面板顺序固定为：文生图 → 图生图 → 去水印 → 修复放大 → 智能消除，id 与工具箱 kind 一一对应。

| # | 能力 | kind | 画布输入 | 选区用法 | prompt |
| --- | --- | --- | --- | --- | --- |
| 3.1 | 文生图 | `image-generate` | 不需要 | 不使用 | 必填 |
| 3.2 | 图生图 | `image-edit` | 当前文档 | 选区 → 蒙版 | 必填 |
| 3.3 | 去水印 | `image-watermark` | 当前文档 | 选区 → 归一化区域框 | 默认模板，`custom` 时必填 |
| 3.4 | 修复放大 | `image-restore` | 当前文档 | 不使用 | 不需要 |
| 3.5 | 智能消除 | `image-smart-erase` | 当前文档 | 选区 → 蒙版 | 不需要 |

验收要点：

- 能力表与提交载荷：`tests/editor-ai-tools.client.spec.ts`（5 个 id 顺序、`needsCanvas`/`selectionMask`/`selectionBox` 归属、未知 id 回退图生图、各工具 payload 与空画布拒绝）。
- 结果入历史：有文档时结果作为**新图层追加到最上层并 pushHistory**（撤销可回退）；无文档时打开为**新文档**（独立历史）。`tests/editor-ai-tools.client.spec.ts` 的「AI result placement」两组用例；落点在 `src/client/editor/ImageEditor.tsx` 的 `aiResultPlacement(...)` 分支。
- 模型显式：面板读宿主图像模型目录并显示渠道，没有显式默认时提示去「设置 → 模型」，不静默取首项；提交/轮询/取消复用编辑器 `ai.ts`。`tests/image-editor-ai.client.spec.ts`、`tests/image-editor-ai-model.client.spec.ts`。
- 与工具箱同源：5 个 kind 仍由工具箱执行（`src/toolbox/spec.ts`），编辑器只镜像能力表，不新增执行路径；蒙版类输入的宿主侧回归见 `tests/toolbox-image-edit-mask.host.spec.ts`。

## 4. 画布 23 节点

- 结构：9 个内置主链节点（`upload`/`style`/`screenplay`/`script`/`storyboard`/`image`/`video`/`audio`/`compose`）+ 14 个插件节点（`panel/nodes/*.js` 共 14 个文件），**合计 23**。
- 内置顺序不可变、扩展只追加；非法 id 拒绝、重复注册以最后为准；清单只列安全单层 `.js`，`panel/nodes-index.js` 串行插入，单个脚本失败只告警、内置 9 节点照常工作。
- 节点动作统一 `node:<id>:<verb>`，异常降级不抛到页面；配置只经 `DP.storeNodeConfig` 落盘。仍未清：`shot-split` / `shot` / `smart-edit` 会写 `DP.state.projectTab | positions | view`，见 ARCHITECTURE_AUDIT §3.6。
- 证据：`tests/node-registry.client.spec.ts`（内置 9 顺序 + `beat-context` 追加、ID 白名单、动作分派、清单加载）；`tests/node-frame.host.spec.ts`（`/drama/nodes/manifest`、脚本路由、Beat 上下文、节点产物 `node-assets/<nodeId>/`）；`tests/node-configs.host.spec.ts`（配置单写者与 `node-configs.json`）。

## 5. 契约与任务状态（v1）

- `/api/creation/v1` 已开放只读资源（`/projects`、`/projects/{id}`、`/{id}/canvas`、`/{id}/assets`、`/models`、`/jobs/{id}`、`/jobs/{id}/events` SSE）与写命令（`POST /projects`、`PATCH|DELETE /projects/{id}`、`PUT /{id}/canvas`、`PUT /{id}/canvas/configs`、`POST /{id}/generation-runs`、`POST /{id}/artifacts/{artifactId}/bind`、`POST /jobs/{id}/cancel|resume`）；未开放的路径见 [CONTRACT.md](CONTRACT.md) §1.4。
- 写命令规则：`DELETE /projects/{id}` 缺显式确认 → 409 `CONFLICT`（`details.reason = "confirmation_required"`）；`bind` 要求 `groupId`/`episode`/`beat`/`slot` 齐全且 slot 只认 `firstFrame`/`video`/`audio`；`resume` 未实现，已知任务恒 409 + `details.implemented = false`。
- 统一包络：成功 `{ data }`；失败 `{ error: { code, message, requestId, retryable } }`；列表游标分页；错误文本不含本机绝对路径。
- Artifact 无状态：写入即终态、不覆盖，重生成 → 新 `ArtifactVersion`，同槽位 → `ArtifactGroup`，主选 → `Binding`；无 provenance 不得入组或绑定。
- Job 状态机：`queued → running → succeeded|failed|cancelled`（`queued` 可直接 `cancelled`），终态不可回退，非法迁移抛错；事件先落盘再 SSE，`Last-Event-ID` 可重放。
- 证据：`tests/v1-routes.host.spec.ts`、`tests/contract-job.host.spec.ts`、`tests/contract-ids.host.spec.ts`、`tests/job-event-log.host.spec.ts`、`tests/library-artifact-store.host.spec.ts`、`tests/library-artifact-library.host.spec.ts`、`tests/beats-bindings.host.spec.ts`。

## 6. AI 剪映自动化：模板库 / 预设库 / 草稿库 / 设置

页签结构为「模板库（默认）/ 预设库 / 草稿库」+ 右上页内「设置」。「精选模板」不是独立页签：12 个精选模板与「我的」自建模板在同一网格混排，另有 全部/精选/我的 与品类筛选。

| # | 验收项 | 期望 | 证据 |
| --- | --- | --- | --- |
| 6.1 | 模板库默认与混排 | 进入「AI 剪映自动化」默认是模板库；精选与「我的」同一网格，有 全部/精选/我的 + 品类筛选；顶部「创建模板」；创建类型 voiceover/storyboard/montage，选类型后风格跟随，模板名可回填 | `tests/panel-vectcut.client.spec.ts`（默认模板库、筛选、空库文案、创建模式与类型、使用精选/自建模板进入深度制作） |
| 6.2 | 内置预设 | 8 个内置预设排在磁盘预设之前，列表投影带 `builtin: true`；删除/改名被拒绝；`inspect`/`apply` 可直接解析内置预设；用户预设删除后不会回退成同名内置 | `tests/vectcut-builtin-presets.host.spec.ts` |
| 6.3 | 自建模板 CRUD 与路径安全 | 创建后落盘 `templates/<id>/template.json` 并在列表标 `source: custom`；重命名/删除生效；非法参数回退默认值；id 越界与非法格式一律拒绝 | `tests/vectcut-custom-templates.host.spec.ts` |
| 6.4 | 库分区块容错 | `GET /api/drama/vectcut/library` 返回 `templates/source`、`customTemplates`、`presets/builtin`、`drafts` 与按区块收集的 `errors`；单区块失败不拖垮其余区块 | 后端 spec：`tests/vectcut-library.host.spec.ts`（草稿/预设/精选模板分组）、`tests/vectcut-automation.host.spec.ts`（生成记录）；实现见 `src/app/vectcut-service.ts` 的 `vectcutLibrary()` |
| 6.5 | 从最近生成创建预设 | 预设库只列已完成（done）且带 projectId 的自动化记录，按该项目提取占位符；记录无项目、旧 create 缺项目 id 时给可操作中文错误；「从项目提取」下拉已移除 | `tests/vectcut-builtin-presets.host.spec.ts`（预设动作：从自动化记录创建）；`tests/panel-vectcut.client.spec.ts`（无记录时的提示与创建入口） |
| 6.6 | 生成结果区动作 | 结果区提供安装到剪映、打开剪映/CapCut、保存为我的模板、保存为预设、重新规划 | `tests/panel-vectcut.client.spec.ts`（生成结果区保存为模板/预设） |
| 6.7 | 全局设置三分区 | 设置页左侧只有 创作 / 模型 / 资产（OSS）；「影视资产与目录」不再作为独立分区或卡片；项目目录与素材同步并入「影视生产设置」（id 仍为 `production`）；剪辑草稿目录移到「AI 剪映自动化 → 设置」 | `tests/settings-models.client.spec.ts`（分区集合、无影视资产与目录卡片、旧目录 id 归到影视生产设置）；`tests/panel-vectcut.client.spec.ts`（页内设置含剪辑草稿目录） |
| 6.8 | 真机安装 | 真机安装剪映/CapCut、真实草稿打开仍为人工验收，不自动化 | 按 [vectcut-automation-environment.md](vectcut-automation-environment.md) §三 手测 |

## 7. e2e 口径

本包**没有 Playwright / 浏览器 e2e**。「e2e」在这里只指以下三档，缺一档必须写明：

1. **真实 composition 冒烟**：`scripts/smoke.mjs`，用一个 mock `ctx` 启动插件本体，跑 建项目 → 解析 → 分集 → 故事 → 剧本 → 分镜 → 导出，再起本机 HTTP 服务打 `/drama` 与 `/api/drama/*`；模型、媒体网关是 fake，不消耗真实额度。
2. **跨层旅程**：`tests/*.host.spec.ts`（服务 + 路由 + 文件存储）与 `tests/*.client.spec.ts`（jsdom 里的面板/编辑器），按关键旅程覆盖；新功能的「e2e 口径」指这一档，加上被改动路径的宿主侧与客户端两侧 spec 同时存在。
3. **真机端到端**：剪映/CapCut 安装草稿、ComfyUI 连接与运行、Blender 检测、真实 AIPDD/火山出图出片，**不自动化**，由人工按 [vectcut-automation-environment.md](vectcut-automation-environment.md) 验收。

现状（2026-12-14）：第 1 档已解除阻塞。`scripts/smoke.mjs` 不再引用已删除的 `drama_backend`，改用 `creation_*` 别名跑建项目 → 解析 → 分集 → 故事 → 剧本 → 分镜 → 导出，并新增 `/api/creation/v1` 读取与 `confirm`/`bind`/`resume` 规则断言；实跑 `node scripts/smoke.mjs` 通过（exit 0，输出 `tools=84 routes=17`，无密钥时 `media=skipped(no-aipdd-key)`）。因此 23 节点、AI图像创作与 v1 路由的 e2e 口径达到第 1 档；第 3 档真机旅程仍不自动化。

## 8. 未验证项

- 未实跑：`check`、`bundle`（`lib/` 由更早的构建产物提供，本次未重跑）、`vitest`；仅实跑了 `node scripts/smoke.mjs`（通过）。
- `scripts/smoke.mjs` 与已删除 `drama_backend` 的漂移已修（见 §7）；媒体阶段在无 AIPDD 密钥时明确跳过，不构成媒体链路证据。
- §3 AI 真实出图、剪映/CapCut 与 ComfyUI 真机旅程均无自动化证据。
- §6 的模板库/预设库/草稿库改造：面板与宿主侧单测由改造方执行并通过；本次只改文档与 e2e 断言，未重跑 vitest，`apps/web/tests/awbotdsh-media-components.e2e.ts` 的新流程（模板库 → 创建模板 → 表单）未在真实浏览器执行。
- Job 事件目前是 `jobs/events/<jobId>.jsonl`，架构 §5.4 要求的 SQLite 尚未落地。
