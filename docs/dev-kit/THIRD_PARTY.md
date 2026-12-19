# 外部引入代码清单（THIRD_PARTY）

> 本清单是**半自动汇总 + 人工核注**：能自动发现的来源写证据路径，缺失的许可证如实标 ❌，
> 不编造、不把参考副本计入分发物。修改外部代码后必须同步本文件并跑 `pnpm devkit:check`。

## 统计口径

- 作用域：`root`（主仓）、`awbot-app/`、`awbotdsh-client/`、`workbuddy-host-client/`；`.scratch/`、`.tmp/` 只作本地参考，不计入分发。
- 引入形态：依赖引入 / vendored 改写 / 随包分发二进制 / 仅参考未移植 / 文档引用。
- 合规状态：✅ 已声明 / ⚠️ 部分 / ❌ 缺失待补。

## 清单

| 名称 | 上游 | 许可证 | 引入形态 | 作用域 | 证据路径 | 改动与约束 | 状态 |
|---|---|---|---|---|---|---|---|
| DeepSeek Harness | https://github.com/deepseek-ai/deepseek-harness | MIT | vendored 改写（算法与 UI 组件） | `awbot-app/`、`awbotdsh-client/` | `awbot-app/THIRD_PARTY_NOTICES.md`（DeepSeek Harness 段，含逐文件映射）；`awbotdsh-client/SOURCE.md`、`awbotdsh-client/LICENSE`、`awbotdsh-client/THIRD_PARTY_NOTICES.md` | 保留版权与许可；AWBotDSH 基于 `0.2.2-rc.5` 工作快照，派生关系写入 PROVENANCE / NOTICE | ✅ |
| ds-harness-remote | https://github.com/liguobao/ds-harness-remote | MIT | vendored 改写（项目自持 fork） | 主仓 `services/ds-harness-remote/`、`awbotdsh-client/` | `services/ds-harness-remote/PROVENANCE-AIPDD.md`、`FORK.md`、包内 `LICENSE`；品牌包装包 `awbotdsh-client/packages/client/aipdd-ds-harness-remote/UPSTREAM.md` | 以 `0.6.9` 为 fork 基线，不再合并上游；保留 MIT 版权与许可；协议与行为以本仓为准 | ✅ |
| dsh-go（上游工程） | `io.github.ccch1mneyyy` 的 dsh-go | AGPL-3.0 | 源码快照 + 品牌改写 | `awbot-app/` | `awbot-app/PROVENANCE.md`、`awbot-app/LICENSE` | 随 APK 提供对应源码；品牌与吉祥物不在 AGPL 范围（`awbot-app/ASSETS.md`） | ✅ |
| Phase | 见 `awbot-app/THIRD_PARTY_NOTICES.md` | MIT | vendored 改写（认证后的压缩支持） | `awbot-app/` | 同上「Phase」段 | 不改密码算法 | ✅ |
| Archify | https://github.com/tt-a1i/archify（3.3.5） | Apache-2.0 | vendored 源码（workflow 渲染器及依赖闭包，逐字节原样） | `awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem/src/daily/flowchart/layout/vendor/archify/` | 同上目录内 `UPSTREAM.md`（逐文件映射）、`LICENSE`、`NOTICE`、`LICENSE-MIT`、`THIRD_PARTY_NOTICES.md` | 未修改上游文件；保留版权与许可；仅用于本地布局/走线计算，不随附 CLI 与 HTML 交付链；升级须整体替换闭包并更新版本 | ✅ |
| 小世界业务源码 | AIworkin 提供的 `@aiworkin/dsh-plugin-small-world` 0.1.0 | MIT | 随 AWBotDSH 分发的可编辑源码 + 宿主适配（现并入智慧生态 `awbotdsh-intelligent-ecosystem`） | `awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem/runtime/` | 包内 `runtime/LICENSE`、`README.md`、`PROVENANCE.md` 与 `.source-hashes.json` | 业务源码原样保留；适配层负责桌面导航、所有者 API 与 DPAPI；升级不覆盖用户修改 | ✅ |
| DS Bot | 见 `awbot-app/THIRD_PARTY_NOTICES.md` | Apache-2.0 | vendored 改写 | `awbot-app/` | 同上「DS Bot」段 | 已修改，须保留许可与变更说明 | ✅ |
| dartssh2 | https://github.com/vicajilau/dartssh2（4.1.0） | MIT | vendored 本地包 | `awbot-app/` | `awbot-app/packages/dartssh2/VENDORED.md`、包内 `LICENSE` | 保留包内原始许可；Flutter 按本地依赖收集 | ✅ |
| Automa | https://github.com/AutomaApp/automa | 未标注（待补） | 随客户端内置扩展（构建产物） | `awbotdsh-client/` | `awbotdsh-client/packages/client/awbotdsh-browser/bundled-extensions/automa/` | 构建产物随仓收录；当前缺独立 LICENSE / NOTICE / PROVENANCE | ❌ |
| fingerprint-chromium 指纹内核 | https://github.com/adryfish/fingerprint-chromium | BSD-3-Clause（The ungoogled-chromium Authors） | 必随客户端产物内置的外部运行时二进制（源码不入库） | `awbotdsh-client/` | `awbotdsh-client/apps/desktop/resources/kernels/README.md`；`awbotdsh-client/SOURCE.md` | 仅按 `--fingerprint=` 协议调用，不改二进制；构建者须从仓库外提供内核，打包时强制校验目标平台可执行文件、非空上游许可与完整文件树，缺失即终止。签名后复核完整树，发布前从最终 EXE/DMG/ZIP 提取内核并比对身份证据。Chromium 组件级许可清单仍需在正式分发前补全 | ⚠️ |
| BotBuddy 客户端（已退役） | 历史自研客户端 | 历史版本为 UNLICENSED | 历史组件，未收录于当前源码树 | 当前 `awbotdsh-client/` 的前身，已被 AWBotDSH 替代 | 当前源码树无 BotBuddy 文件；现行客户端许可见 `awbotdsh-client/LICENSE` | 不作为现行分发物；现行 AWBotDSH 桌面端与 DSH 插件按 MIT 提供 | ⚠️ |
| WorkBuddy 客户端 | 本仓 `workbuddy-host-client/` | 与本仓一致（AGPL-3.0-only） | 自研 | `workbuddy-host-client/` | `workbuddy-host-client/` | 同上 | ⚠️ |
| CRMEB v8.0 | https://www.crmeb.com/ | Apache-2.0 | **仅参考**（业务分层与数据结构） | `.scratch/`（本地，不入库） | `README.md` 致谢；`.gitignore` 忽略 `.scratch/` | 未移植源码，不计入分发 | ⚠️ |
| new-api | https://github.com/QuantumNous/new-api | 未在本仓标注 | **仅参考**（本地 `.tmp/new-api-ref/`） | 本地 `.tmp/`，不入库 | `.gitignore` 忽略 `.tmp/` | 不计入分发；如后续引入须补许可证与来源 | ⚠️ |
| infinite-canvas | https://github.com/tigerowo/infinite-canvas | AGPL-3.0 | **仅参考**（画布视觉、尺寸与交互口径） | 本地 `.tmp/infinite-canvas/`，不入库 | `.gitignore` 忽略 `.tmp/`；画布实现为 `frontend/src/app/content/canvas/_components/` 内原创代码 | 未复制、未移植上游源码；不计入分发。如后续引入源码须保留 AGPL 许可与变更说明 | ✅ |
| OpenDesign 设计资产 | https://github.com/nexu-io/open-design（0.27.4） | Apache-2.0（资产集合另有逐项许可，见「改动与约束」） | 随包分发文本资产（设计系统 DESIGN.md / tokens.css / manifest、页面模板 SKILL.md / example.html、craft 设计规则、功能技能 SKILL.md、图片/视频提示词模板 JSON） | `awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem/design-open/assets/` | 同目录 `LICENSE`（上游 Apache-2.0 原文）；加载器 `src/daily/prototype/library.ts` | 未修改上游资产文件；只移植静态文本，不引入 OpenDesign 运行时、Next.js 前端或守护进程；原型卡片在本地 HTML 文件包模型上自行实现画布、交互与 AI 设计，OpenDesign 资产仅作为设计参考、模板与配色来源。**嵌套许可**：技能目录各自声明上游许可（多为 MIT，部分标注 Apache-2.0 / 完整条款见各自 LICENSE.txt，多数仅含索引正文、不含上游资产）；提示词模板 JSON 逐条带 `source.license`（CC-BY-4.0 72 条、Apache-2.0 31 条、MIT 1 条、原 X 帖 2 条），再分发须保留署名。升级时整体替换 assets 目录并复核本行版本 | ✅ |
| bee 点餐小程序 | https://github.com/woniudiancang/bee | Mulan PSL v2 | **仅参考**（点餐页布局与交互） | 本地附件，不入库 | `takeout-miniprogram/` 为独立重写，未复制上游源码或图片 | 不计入分发；如后续移植须保留许可证与来源 | ✅ |
| ub-mode（技能文本） | https://github.com/poteto（loosely based on poteto-mode / pstack） | 文档引用（随本仓以 AGPL-3.0 分发） | 文档引用 + 改写文本 | `docs/dev-kit/skills/ub-mode/` | `docs/ub-mode/README.md`、技能内 `references/README.md` | crapper / dryer / mutator / uml-viewer 为外部工具，本仓不随附 | ✅ |
| 智慧分析重型能力技能包 | qlib / Riskfolio-Lib / scorecardpy / toad / AbsBox / openLGD / OpenBB（用户环境安装） | 各上游许可证由用户在安装时一并获取并遵守 | 原创调用适配器与 JSON 契约；不随平台运行或内置上游源码 | `docs/dev-kit/insight-agent-skills/`、`frontend/public/downloads/` | `packages/contracts/src/insight-analysis.ts` 的 `INSIGHT_AGENT_SKILLS`；各技能 `SKILL.md`、`requirements.txt` | 平台仅提供薄运行器、作业包和结果校验；qlib / AbsBox 必须由用户提供 `config.adapter`。OpenBB 数据授权、AbsBox 引擎许可、Python 依赖及算力费用均由用户承担；本清单不替代上游许可证文本 | ⚠️ |
| 智慧分析算法参考 | FinGPT / mlfinlab / OpenBB / qlib / Riskfolio-Lib / FinQuant / fabrica-v3-contracts / AbsBox / OpenCPM-Architecture / concentrationMetrics / openLGD / scorecardpy / toad | 按各上游原声明；未随平台分发其源码 | **仅参考**（能力边界、算法口径与数据契约） | 本地附件与工作区副本，不入库 | `backend/src/insight/` 与 `docs/dev-kit/insight-agent-skills/` 为原创实现 | 未复制 mlfinlab、OpenCPM 或其他上游源码；OpenCPM 仅作架构参考，不因参考关系主张其代码许可。后续若引入源码，须逐项补来源、许可证与 NOTICE | ✅ |

## 必须如实保留的四条现状

1. `awbotdsh-client/` 内置 Automa 的构建产物目前**没有独立许可证声明**，标 ❌；补 `THIRD_PARTY_NOTICES.md`
   或直接引用 Automa 上游许可是待办。在此之前不得宣称该部分已合规。
2. 根项目与 `awbot-app/` 均为 **AGPL-3.0-only**；通过网络提供服务须履行第 13 条
   「提供对应源码」。`awbot-app/` 的第三方组件**不在商业授权范围**（`docs/商业授权说明.md`）。
3. `update/sources/` 下的旧 `LICENSE` 为 **Apache-2.0** 历史残留，不代表当前项目许可，
   也不得作为分发许可依据。
4. AWBotDSH 的每个可分发性桌面安装包都**必须内置** fingerprint-chromium 指纹内核；
   内核二进制不从源码仓库提供，构建时由仓库外的绝对路径输入，非空 BSD-3 上游声明须随包分发。
   Chromium 自身的组件级许可清单尚未补全，在此之前不得宣称该部分已完全合规；正式分发前必须补齐组件清单。

## 维护

- 自动发现：`node scripts/gen-third-party.mjs` 汇总已有 NOTICE / PROVENANCE / 依赖与扩展 manifest。
- 人工核注：补「未标注」项与合规判断，保证每个 ✅ 项都有证据路径。
- 校验：`pnpm devkit:check`。
