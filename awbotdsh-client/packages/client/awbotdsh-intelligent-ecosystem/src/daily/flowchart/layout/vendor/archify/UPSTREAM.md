# Archify（vendor）

本目录收录 [Archify](https://github.com/tt-a1i/archify) 的 workflow 渲染器及其依赖闭包，
用于「流程图」模块的自动布局与走线。

- 上游版本：`3.3.5`（`skill-release.json` / `package.json`）
- 许可证：Apache-2.0（见同目录 `LICENSE`、`NOTICE`；历史 MIT 部分见 `LICENSE-MIT`）
- 版权：Copyright (c) 2026 tt-a1i (Archify)；Copyright (c) 2025 Cocoon AI
- 引入形态：vendored 源码，逐字节原样复制；本仓未修改任何上游文件

## 目录映射

上游目录结构原样保留，相对导入无需改写：

| 本仓库路径 | 上游来源（archify 包根） |
|---|---|
| `renderers/workflow/` | `renderers/workflow/`（9 个入口：compiler / layout / routing / route-candidates / validation / pins / svg / placement-repair / migration-geometry） |
| `renderers/{architecture,sequence,dataflow,lifecycle,erd,class,tree,timeline,waterfall}/` | 同名上游目录（各 `render-<type>.mjs` 入口及其依赖模块，为多图类型扩展预留） |
| `renderers/shared/` | `renderers/shared/`（闭包内的共享模块） |
| `assets/template.html` | `assets/template.html`（查看器模板，约 890KB） |
| `explainer/` | `explainer/`（check / diagrams / inline / page-bundle / parse / revision / reader.js） |
| `scripts/check-render-output.mjs` | `scripts/check-render-output.mjs` |
| `story/vendor/html-parser.mjs` | `story/vendor/html-parser.mjs` |
| `locales/` | `locales/`（i18n 运行期读取的语言目录，`manifest.json` 为入口） |
| `LICENSE` / `LICENSE-MIT` / `NOTICE` / `THIRD_PARTY_NOTICES.md` | 同名文件 |

共 103 个 `.mjs` 文件：其中 52 个是 `renderers/workflow` 9 个入口的静态导入闭包（当前实际使用），
另外 51 个补齐了其余 9 种图类型 `render-<type>.mjs` 入口的闭包（为多图类型扩展预留，当前未调用）。
两份集合都已做过逐文件字节比对，与上游完全一致。`locales/*.json`、`explainer/reader.js`、
`assets/template.html` 与许可证文件是运行期按路径读取的数据，不在导入图内。

## 使用方式

`src/daily/flowchart/layout/` 下的适配层只调用 `renderers/workflow/workflow-compiler.mjs`
导出的 `compileWorkflow({ workflow, qualityProfile })`，消费其返回的 `ok`、`svg`、
`diagnostics` 与 `receipt`（`nodes[].x/y/width/height`、`edges[].points`、`labels[]`、
`viewBox`）。CLI 入口（`render-workflow.mjs`、`archify.mjs`）与 HTML 交付链
（`shared/cli.mjs`、`finalize`）不随本目录提供。

## 升级

按上游 release 更新时，重新计算 9 个入口的导入闭包并整体替换，保持文件路径不变；
替换后在 `docs/dev-kit/THIRD_PARTY.md` 更新版本号，并运行 `pnpm devkit:check` 与插件测试。
