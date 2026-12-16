# AWBotDSH PC 客户端 — 源码说明（PROVENANCE）

本目录是 **AWBotDSH 桌面客户端（Windows / macOS）的完整源码**，与 GitHub Release 上分发的
`AWBotDSH-<版本>-win-x64[-unsigned].exe` / `.dmg` 安装包同源，供使用者复核、修改与自行构建。

## 许可与上游

- 许可证：**MIT**，见同目录 [`LICENSE`](LICENSE)，第三方声明见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)；
  版权与许可声明按上游原样保留。
- 上游工程：**DeepSeek Harness**（`@deepseek-ai/dsh`，https://github.com/deepseek-ai/deepseek-harness ，MIT）。
  本目录基于其 `0.2.2-rc.5` 底座的一份工作快照，**不含上游 git 历史**，按文件收录。
- 客户端产品版本：**1.8.0**（[`apps/desktop/package.json`](apps/desktop/package.json)）。它与平台站点版本号
  （如 `v1.8.0`）**不是同一套编号**，升级识别只看安装包资产文件名里的版本。

## 本副本包含的改造

底层沿用 DSH 的「一切皆插件」架构与官方 Web UI（React + slot 扩展），AWBotDSH 的改动落在
`apps/desktop/`（Electron 外壳、安装器、更新提醒）与 `packages/client/`（Host / Client 双层插件）：

- **品牌**：应用名、图标、安装器文案、关于页统一为 AWBotDSH / AIPDD。
- **平台对接**：与 oem-enterprise 平台的连接码配对、主机心跳、逐台对话与定时任务、按设备授权模型；
  Remote 插件（`aipdd-ds-harness-remote`）。
- **AIPDD 插件组**：`awbotdsh-aipdd`（模型服务）、`awbotdsh-browser`（指纹窗口 / Chrome 扩展桥接 /
  RPA，含原 Computer Use 操控入口，已并入 `awbotdsh-api-link`）、`awbotdsh-mcp`（本地 MCP 网关，暴露全部工具）、`awbotdsh-vectcut`（本地剪辑草稿）、
  `awbotdsh-drama`、`awbotdsh-knowledge`（含数字分身）、`awbotdsh-market`、`awbotdsh-link`（含欢迎页与平台对接）、
  `awbotdsh-intelligent-ecosystem`（智慧生态：由原 `awbotdsh-small-world` 与 `awbotdsh-intelligent-work` 合并，含供需服务与原 `awbotdsh-marketing` 营销工具；旧两包已退役删除）。
- **升级提醒**：应用菜单「检查更新…」与启动/回前台/唤醒时的提醒，读 GitHub Release 资产清单，
  发布口径见平台仓 [`docs/客户端发布与升级提醒约定.md`](../docs/客户端发布与升级提醒约定.md)。

## 小世界源码收录

`packages/client/awbotdsh-intelligent-ecosystem/runtime/` 收录 AIworkin 提供的 `@aiworkin/dsh-plugin-small-world`
0.1.0 业务源码，原样保留 MIT 许可；宿主没有把原插件重复挂载，而是由同包的 AWBotDSH 适配层直接持有
运行时。适配层增加桌面导航、所有者 API、Windows DPAPI 设备 Token 保护和可验证的源码基线
`runtime/.source-hashes.json`。原业务源码的后续修改应回传 AIworkin，不在本仓静默改写。

## 构建方式

要求 Node.js ≥ 24.9、pnpm 11.28.5（见根 `package.json` 的 `engines` / `packageManager`）：

```bash
pnpm install
export AWBOTDSH_PACKAGE_KERNEL_DIR="/absolute/path/outside/this/repository/fingerprint-chromium"
pnpm build                                   # 构建库与桌面端
pnpm --filter @deepseek-ai/dsh-desktop run package:win:x64:unsigned   # Windows 免签名安装包
```

`AWBOTDSH_PACKAGE_KERNEL_DIR` 必须指向仓库外的绝对路径；内核输入、打包暂存和完整校验要求见
[`apps/desktop/resources/kernels/README.md`](apps/desktop/resources/kernels/README.md)。产物在
`apps/desktop/.desktop-build/targets/win-x64/unsigned-artifacts/`。macOS 用
`package:mac:${arch}:unsigned`（`arm64` / `x64`）。构建期间工作区不得同时被修改，否则安装包内的
版本自证会失败。

## 有意排除的内容

- 构建产物与缓存：`node_modules/`、各包 `lib/` 与 `dist/`、`apps/desktop/.desktop-build/`、
  `.dsh-build/`、`*.tsbuildinfo` 等（本目录 `.gitignore` 已覆盖，可重新生成）。
- **指纹内核二进制**：体积大（每版 200–300MB），不作为源码入 Git，但**每个可分发性客户端都必须内置**。
  构建者从仓库外的绝对路径提供内核及非空上游许可证；打包脚本验证后复制到安装包的
  `resources/kernels/<版本>/`。输入缺失、目标平台可执行文件或许可证缺失、打包产物漏带或改变内核文件，
  都会终止构建。用户安装后可直接使用，也可在「设置 → 浏览器设置 → 内核与运行」导入替代内核，见
  [`apps/desktop/resources/kernels/README.md`](apps/desktop/resources/kernels/README.md)。
- **本地配置与签名材料**：`.env*` 实际配置、证书与签名私钥一律不入库。
- **仅内部审计的第三方通道插件**：随安装包分发集合与默认 profile 之外的那部分源码不在本目录，
  构建脚本中的对应登记与锁定项已同步移除，不影响其余构建。

## 与平台的分工

平台（本仓 `backend/`、`frontend/`）只下发自然语言指令与授权；客户端在本机跑 Agent、浏览器工作台与
本地工具，模型渠道与工作区目录不上报。协议与安全红线见平台仓 [`docs/Agent-Bot方案.md`](../docs/Agent-Bot方案.md)。