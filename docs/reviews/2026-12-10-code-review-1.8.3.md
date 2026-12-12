# 2026-12-10 全项目 Code Review（1.8.3 发版前）

范围：① Web 项目（frontend + backend + packages/contracts）② Chrome 插件（extensions/aipdd-enterprise）③ AWBotDSH 客户端及其插件（awbotdsh-client、awbot-app/plugins）④ AWBot 手机端（awbot-app）。

方法：分块审查，发现问题按 高 / 中 / 低 分级；证据给 文件:行。审查结论以代码、可执行配置与生成物为准。
状态：审查完成，已按结论修复。

| 块 | 高 | 中 | 低 | 结论 |
|---|---|---|---|---|
| ① Web | 1 | 0 | 0 | 已修复，typecheck / lint / 架构守卫全绿 |
| ② Chrome 插件 | 0 | 3 | 1 | 已记录；权限与令牌存储的收紧需在真机上验收 |
| ③ AWBotDSH 客户端及插件 | 2 | 3 | 1 | 已修复，typecheck 5/5 gate 通过，693 测试通过 |
| ④ AWBot 手机端 | 0 | 3 | 2 | 已修复，analyze 通过，插件 8/8 测试通过 |

---

## 1. Web 项目

范围：`frontend/`、`backend/`、`packages/contracts/`。方法：跑本仓自带的门禁（`pnpm typecheck`、`pnpm lint`、`pnpm check:architecture`）拿可复现的真实问题，再读失败点。

### 高

- **backend 测试文件类型错误，阻断整个 `pnpm typecheck`**（[digital-asset.service.spec.ts:168](../../backend/src/content/digital-asset.service.spec.ts#L168)、[:176](../../backend/src/content/digital-asset.service.spec.ts#L176)）：`storage` 桩对象只有 `read`，测试却直接赋值 `storage.isConfigured`，TS2339。
  - 影响：CI 的 typecheck 必挂。
  - 修复：在 `setup()` 的 storage 桩里声明 `isConfigured: jest.fn().mockResolvedValue(true)`（同时满足 prettier 换行规则）。

### 结论

- 修复后 `pnpm typecheck`、`pnpm lint`、`pnpm check:architecture`（445 个业务路由、mini-core 15 模板、插件能力 23 站点等）全部通过。
- 架构守卫本身覆盖了契约单一真源、ERP 零直连、小程序单一真源等边界，本轮未发现需要改动的架构问题。

## 2. Chrome 插件 `extensions/aipdd-enterprise`

共 22 个文件、约 1 万行（MV3）。重点读了消息入口、权限模型、令牌存储与桥接。

### 中

- **设备令牌明文存 `chrome.storage.local`**（[chrome-rpa.js:13](../../extensions/aipdd-enterprise/chrome-rpa.js#L13)、[:68](../../extensions/aipdd-enterprise/chrome-rpa.js#L68)）。同权限下任何能读扩展存储的上下文都能拿到长期令牌；文档自己写明「明文只在登录响应里出现一次」，但存储本身未加密。
  - 影响：令牌泄露即可冒充设备登录。
  - 建议：改存 `chrome.storage.session`（或加 origin 校验兜底），并缩短令牌寿命。
- **后台消息入口靠 `type` 前缀分派，子模块 handle 不校验发送方**（[background.js:466](../../extensions/aipdd-enterprise/background.js#L466)、[chrome-agent.js:901](../../extensions/aipdd-enterprise/chrome-agent.js#L901)、[chrome-rpa.js:841](../../extensions/aipdd-enterprise/chrome-rpa.js#L841)）。理论上同扩展内任意页面脚本可发 `AIPDD_AGENT_*` / `AIPDD_RPA_*` 驱动本机浏览器动作。
  - 建议：统一在入口加 `sender.id === chrome.runtime.id && !sender.tab`（或限定允许的 tab）校验。
- **`host_permissions: ["<all_urls>"]` 与内容脚本范围、权限模型不一致**（[manifest.json:13](../../extensions/aipdd-enterprise/manifest.json#L13)）。内容脚本只注入声明站点，且 bridge.js 有站点授权声明，但 host 权限仍是全站。
  - 建议：收紧为声明站点 + `optional_host_permissions`，由用户授权时追加。

### 低

- **bridge 只校验同源同帧**（[bridge.js:206](../../extensions/aipdd-enterprise/bridge.js#L206)-209）。已授权的第三方平台站点上的任意脚本都能驱动插件通道；建议在握手时加一次性 token/签名。

### 未验证

- 未在真实 Chrome 中加载运行；以上为静态阅读结论。
- sidepanel.js（2158 行）只抽查了消息发送与状态渲染，未逐行审。

## 3. AWBotDSH 客户端及插件

范围：`awbotdsh-client/`（pc 端客户端与 `packages/client/*` 插件）。方法：跑 `pnpm typecheck`（客户端自带的多 gate 检查器）拿真实错误，再逐点读代码。全仓扫描因规模过大不可靠，改为以门禁结果为准的定向审查。

### 高

- **`awbotdsh-media` 视频擦除工具返回类型错误**（[video-erase.ts:95](../../awbotdsh-client/packages/client/awbotdsh-media/src/toolbox/impl/video-erase.ts#L95)）：返回 `frames`（string[] 帧路径）但签名声明 `frames: number`，TS2322。
  - 修复：返回 `frames.length`。
- **`run.ts` 引用了未定义的 `writeText`**（[run.ts:785](../../awbotdsh-client/packages/client/awbotdsh-media/src/toolbox/run.ts#L785)）：`ToolRun` 对象里简写 `writeText`，但作用域内没有该绑定，TS18004；视频擦除写 ffmpeg 清单文件时运行即抛错。
  - 修复：在 `ToolRun` 里定义 `writeText(path, content)`（`writeFile(..., 'utf8')`）。

### 中

- **`ToolModelDef.modelKind` 类型不含 `'asr'`**（[spec.ts:112](../../awbotdsh-client/packages/client/awbotdsh-media/src/toolbox/spec.ts#L112) 用了 `modelKind: 'asr'`，而 `ToolModelKind` 没有 asr，TS2322）。
  - 修复：`ToolModelKind` 增加 `'asr'`（字段层 `fields.ts` 与 `models.ts` 早已把 asr 当一等模型种类）。
- **`digital-assets.tsx` 在 `exactOptionalPropertyTypes` 下传 `pickDirectory: undefined`**（[digital-assets.tsx:302](../../awbotdsh-client/packages/client/awbotdsh-api-link/src/client/digital-assets.tsx#L302)）：可选属性不能显式传 undefined。
  - 修复：条件展开 `...(props.pickDirectory ? { pickDirectory } : {})`。
- **测试里可能为 undefined 的值直接取字段**（[fde-consulting.host.spec.ts:48](../../awbotdsh-client/packages/client/awbotdsh-insight/tests/fde-consulting.host.spec.ts#L48)）：`normalizeFdeProfile` 返回 `Record<string,string>`，对缺键取 `.length` 会是运行期错误。
  - 修复：`(profile.companyName ?? '').length`。

### 低

- **未使用导入/变量**（[video-restore.ts:3](../../awbotdsh-client/packages/client/awbotdsh-media/src/toolbox/impl/video-restore.ts#L3)、[video-subtitle-erase.ts:4](../../awbotdsh-client/packages/client/awbotdsh-media/src/toolbox/impl/video-subtitle-erase.ts#L4)）：`text`、`eraseVideoFrames`、`intervalSec` 未使用（TS6133）。已删除。

### 验证

- `pnpm typecheck`（awbotdsh-client）：5 个 gate 全部通过（修复前 2 个失败）。
- `vitest run` 对 awbotdsh-media / awbotdsh-insight / awbotdsh-api-link：95 个文件、693 个测试通过。
- 未跑整仓 `pnpm test` 与真机/desktop 打包；工作区里还有别的任务的未提交改动，未动它们。


## 4. AWBot 手机端

范围：`awbot-app`（Flutter UI、Dart 客户端、引擎运行时），含本轮新增的「创作工具」改动与 `awbot-app/plugins/dsh-go-creative-tools`。

### 中

- **插件面板 id 过于通用，跨插件按 id 查找会撞名**（原 `panels[].id: "tools"/"tool"`，empty_state 侧按 id 查找）。`openNativePanel` 的目标来自某个插件，但首页卡片只拿到 id，`nativePanelsProvider` 是全插件平铺列表，`firstOrNull` 会命中别的插件的同名面板。
  - 修复：面板改为插件内唯一 id `creative-hub` / `creative-tool`，加号工具引用 `creative-hub`，空状态卡片按 `creative-hub` 查找。
- **未装插件时点「创作工具」卡片会把空提示词填进输入框**（[chat_screen.dart](../../awbot-app/app/lib/ui/chat/chat_screen.dart) `_onSuggestion`）：找不到面板时原来直接往下走，把 `prompt=''` 写进输入框并抢焦点。
  - 修复：找不到面板时提示「创作工具插件还没装」（`plugslotsCreativeNotInstalled`），不写输入框。
- **插件里对面板 scope 的查询参数做猜测解析**（`scope.query ?? scope.params ?? scope.args ?? panelArgs`）：协议里「打开页面」效果只按 id 打开面板、不传参，这段是凭空防御。
  - 修复：删除猜测，工具页由插件自己记住最后选中的工具（list 行 `open` 动作设置 `current` 后再 `open: panel:creative-tool`）。

### 低

- 新建议卡的说明文案过长会让整行说明被网格隐藏（`SuggestionCards` 只要一张放不下就全部隐藏说明），已把说明改短。
- `defaultSuggestions` 仍固定 4 张（2×2 布局），没有因为插件未装而减少卡片。
- 说明文案改成语义描述「修图、抠图、视频 / Edit photos, video」，不再承诺「一键修图」这种面板实际不提供的结果。
- 打开面板时补传 `sessionId`（面板放在 `chat.panel` 时需要）。
- 找不到面板时的提示改为中性措辞「创作工具现在打不开…」，不再断言「没装」（可能是装了但停用）。
- 更新 `empty_state.dart` 里过期的 ASCII 示意注释与导入分组顺序。

### 验证

- `flutter analyze` 改动文件无问题；插件 `node --test` 8/8 通过；`check.mjs --load` 通过。
- 6 个 golden 像素测试在本机失败：原因是本机没有 Linux 的 Noto CJK 字体，临时用 Windows 字体替代导致像素差异，**基线代码在同样条件下同样失败**，与改动无关。真机（arm64）未验证。

---

# 2026-12-10 第二轮：安装与连接问题（1.8.3 APK）

## 5. Play Protect 触发点清单（awbot-app APK）

合并清单与源码清单权限集一致。每项给出证据、结论与最小改动。

| 项 | 证据 | 结论 | 最小改动 |
|---|---|---|---|
| REQUEST_INSTALL_PACKAGES | `app/android/.../update/ApkInstaller.kt:44-45,88`（自更新 PackageInstaller 会话），入口 `lib/state/update_state.dart:1044`；清单 `AndroidManifest.xml:41` | 保留（已发布功能） | 无；这是「安装 APK」类启发式的来源，删了就没有应用内更新 |
| MANAGE_EXTERNAL_STORAGE | 清单 `:30-32`；仅兜底用：`runtime/PhoneStorage.kt:26`、`files/FilesPlugin.kt:273`、`media/MediaPlugin.kt:272`；主路径是 legacy WRITE_EXTERNAL_STORAGE（targetSdk 28） | 可选 | 删权限与 `openAllFilesAccess` 兜底（`RuntimePlugin.kt:229-232`、`PhoneStorage.kt:66-70`）；在忽略 legacy 的 ROM 上失去兜底 |
| requestLegacyExternalStorage | 清单 `:60` | 可删 | targetSdk 28 下 legacy 本就是默认，只有 API 29 认这个标志，删掉属性 |
| extractNativeLibs / useLegacyPackaging | 清单 `:59`、`build.gradle.kts:91-98` | 保留 | proot/loader 以 `lib*.so` 形式存在，必须解压到 nativeLibraryDir 才能执行 |
| 无障碍服务 | 清单 `:277-289`、`res/xml/phone_accessibility_service.xml` | 保留（手机操控） | 最大触发项；只有不发布手机操控的变体才能移除 |
| WRITE_SECURE_SETTINGS | `:14`；`phone/a11y/A11yKeeper.kt:84-85`，由 Shizuku/adb 授权 | 视功能保留 | 安装时不授予；移除会失去「自动恢复无障碍」 |
| SYSTEM_ALERT_WINDOW | `:38`；`pet/PetOverlay.kt:588` | 可选（桌宠悬浮） | 用构建开关控制，或非核心时移除 |
| REQUEST_IGNORE_BATTERY_OPTIMIZATIONS | `:15`；`RuntimePlugin.kt:242`、`DshService.kt:160` | 可选 | 改用不带权限的 `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS` |
| FOREGROUND_SERVICE_SPECIAL_USE | `:8`；服务 `:250-275` | 保留 | 本机引擎后台运行必需 |
| RECORD_AUDIO | `:17`；`voice/VoicePlugin.kt:147` 等 | 保留 | 语音输入必需 |
| CAMERA | `:20`；扫码配对 | 可选 | 去掉后保留粘贴/选图配对 |
| POST_NOTIFICATIONS | `:9` | 保留 | 前台服务通知 |
| 双 dex / 自签 CN=Mobot | 密钥在仓库外（`PROVENANCE.md:42`） | 未验证 | 不改密钥就无法改变「未知开发者」判定 |

结论：Play Protect 无法从包本身完全消除；能削减的是 MANAGE_EXTERNAL_STORAGE、requestLegacyExternalStorage、SYSTEM_ALERT_WINDOW、REQUEST_IGNORE_BATTERY_OPTIMIZATIONS、CAMERA 这几项非必需权限。用户侧关闭 Play Protect 扫描是最直接的办法。

## 6. 本轮修复清单（2026-12-10，按用户指示落地）

### A. 创作工具插件 `awbot-app/plugins/dsh-go-creative-tools`

审查（SDK 与 docs/plugins 对照）发现并修复：

| 级别 | 问题 | 修复 |
|---|---|---|
| 高 | 表单值以 `data.xxx` 键合入，工具读不到（`lib/index.js` run 动作） | 合并时去掉 `data.` 前缀 |
| 高 | 选图按钮从未发出选择器效果，本地工具不可用 | `pick` 改为返回 `{ type: 'pickImage', action: 'picked' }`，回调单独放 `picked` |
| 高 | 预览图丢 `src`（读 `r.src` 而结果是 `r.preview.src`） | 渲染 `r.preview`，无预览时不画图 |
| 高 | PNG 解码无输出上限，可按不可信宽高分配巨量内存 | 限制 4000 万像素、inflate 输出 256 MiB，校验 IDAT 长度、短 IHDR |
| 中 | 预览 data URL 可能超过 64 KiB 图片上限 | 超过上限时返回 null 并降级，不渲染坏图 |
| 中 | 风格选项用中文标签作值，英文界面失效 | 选项改 `{ label, value }`，值用稳定 id |
| 中 | 注册工具却没声明 `inject = ['tools']` | 声明注入 |
| 中 | 模块级字节缓存跨实例共享 | 移入 `apply` 作用域 |
| 低 | 模型类工具文案说「按使用计费」但实际未接通 | 改为「需要模型服务，尚未接通」 |

验证：`node --test` 10/10 通过（新增「表单值生效」「选图打开选择器」两条），`check.mjs --load` 退出码 0。

### B. 手机连接（配对后平台显示离线）

诊断（`awbot_link`、`AWBotLinkService`、平台 `bot-host`）最可能原因：心跳循环里 `models.apply(reply)` 在 try 之外，keystore 抛异常时 `_run()` 静默退出，平台 30 s 后判离线。

修复：`awbot-app/packages/awbot_link/lib/src/link.dart` 给 `models.apply` 加 `catchError`，异常时置 `_needGrant` 并继续心跳。新增回归测试（`link_test.dart` + `support.dart` 的可控读失败），去掉修复时该测试失败，加回后 56 个测试全过。

仍需真机确认（未验证）：
- 后台保活：`AWBotLinkService` 未持 WakeLock，息屏后可能被系统延迟心跳；建议在系统里允许 AWBot 后台运行、忽略电池优化。
- 若平台出现两条同名设备（一次行在线一条离线），是每次扫码都新建主机行导致，需要在平台侧合并。

### C. Play Protect

见 §5：可削减的是 MANAGE_EXTERNAL_STORAGE、requestLegacyExternalStorage、SYSTEM_ALERT_WINDOW、REQUEST_IGNORE_BATTERY_OPTIMIZATIONS、CAMERA 这几项非必需项；自更新、无障碍、proot 所需的项目不能删。这些是产品取舍，尚未改动。

### D. Chrome 插件消息加固

`extensions/aipdd-enterprise/sender-guard.js`（新增）在后台 `onMessage` 分发前校验：只接受本插件自身来源；`AIPDD_RPA_*`、`AIPDD_AGENT_*` 控制指令还要求来自插件页面（无 `sender.tab`），`AIPDD_RPA_STOP` 与 `AIPDD_AGENT_RECORD_EVENT` 保留内容脚本来源。`background.js:467` 接入，`node --check` 通过；真实 Chrome 中的投递未验证。

### E. 插件随 APK 安装

按插件发现链路（运行时按 profile 的 Cordis loader 条目发现插件）最小接入：
- `awbot-app/runtime/lib/rtbuild.py`：新增 `--creative-tools`，暂存到 `/opt/dsh-go/dsh-go-creative-tools`，并写入 `/etc/dsh-app/dsh-web.patch.yml` 的加载行。
- `awbot-app/runtime/build-runtime.sh`：暂存插件（排除 `node_modules`）传入 assemble，并计入 runtimeVersion 哈希。
- 由于运行时变更，需要重建 rootfs 并重打 APK。

### F. 第三轮：创作工具插件功能化重写（用户反馈「像个半成品，全是 bug」）

上一轮修的是协议层 bug，但体验仍是半成品：图片工具没有先选图的入口，AI 工具点了只会弹「需要模型服务」的说明。本轮按「先选图、真处理、真落盘、没接通就不给按钮」重写。

**改动**

| 项 | 内容 |
|---|---|
| 目录 `lib/catalog.js` | 每个工具标注 `accept`（选 1 张 / 最多 4 张 / 不需要）与 `uses`（local/model/pending）；删掉水印、贴纸等占位工具；AI 分区拆出「画质增强、高清放大」两个真实可用的本机算法工具，文案明确「本机算法，非云端超分」 |
| 处理核心 `lib/run.js`（新增） | 手机端优先用运行时自带的 sharp 真实处理 JPEG/PNG/WebP（裁剪、旋转、限 KB 压缩阶梯、格式转换、滤镜、马赛克、边框、拼图、增强、放大），成品写入 `~/workspace/creative-out`；开发机无 sharp 时退回纯 JS 的 PNG 路径，不支持的输入如实报错 |
| 页面 `lib/view.js` | 本机工具页固定为「选图 → 参数 → 开始 → 结果预览/保存路径」；待接通工具页只有说明和返回，不再出现点了没用的运行/选图按钮；列表页区分「可用」与「待接通」徽标 |
| 入口 `lib/index.js` | `pick` 返回 `pickImage`（拼图最多 4 张，符合文件能力 1–4 上限）；`picked` 回调在 3 秒窗口内复制字节；新增 `copyPath` 复制保存路径；`creative_tool` 模型工具参数补全并校验输入 ≤8 MiB |
| 校验修复（真机 sharp 探针发现） | `failOn:'ignore'` 不是该构建的合法值（改 `'warning'`）；`gamma(0.92)` 超出 1.0–3.0 范围（复古滤镜改为 `gamma(1.08)`+modulate）；背景色把 `[r,g,b]` 数组直接展开导致 sharp「Unable to parse color」（统一 `bg()` 生成 `{r,g,b,alpha}`）——这三类只在真实 rootfs sharp 上暴露，纯 JS 测试测不到 |
| README | 中英文 README 重写为当前工具集与验证命令 |

**验证**

- `node --test`：21/21 通过（含全部本机工具的 runTool 端到端、视图合法性矩阵、「先选图」回归、待接通页不含运行按钮）。
- `check.mjs --load`：退出码 0。
- WSL 解包 `rootfs-x86_64.tar.xz` 内的真实 sharp 跑全部 10 个本机工具：输出尺寸/格式正确（裁剪 480×480、旋转 480×640、限 KB 压缩、WebP 转换、3 图拼图 1952×656、边框 664×504、放大 1280×960），预览均 <64 KiB，损坏输入如实报错（ALL-SHARP-TOOLS-OK）。
- 清理：删除审查期间在仓库内解包的 `awbot-app/opt/`（299 MB）与插件目录内探针用的 `node_modules/`（155 MB），均为本会话临时物。

**构建与产物**

- arm64 / x86_64 两套 rootfs 已重建（版本 `r15-dsh0.2.2-rc.1-node24.22.1-ubuntu24.04.5`，arm64 尾哈希 `8adacf3fb5a8`），解包确认 `opt/dsh-go/dsh-go-creative-tools/lib/run.js` 等文件与仓库逐哈希一致、`dsh-web.patch.yml` 加载行在位。
- 1.8.3 APK 已在 Windows 侧重打：`awbot-app/app/build/app/outputs/flutter-apk/app-arm64-release.apk`（220.9 MB，versionCode 12102239），包内 `assets/runtime/rootfs-arm64-v8a.tar.xz` 与新构建的 rootfs SHA-256 完全一致。WSL 侧构建因 `local.properties` 指向 Windows SDK 且无 JDK 不可行，维持 Windows 工具链。

**未验证**

- arm64 真机安装后：图片选择器（MediaStore Photo Picker）、sharp 实际处理、`~/workspace/creative-out` 落盘、厂商 ROM 上的 Play Protect 表现。
- 9 个模型类工具（抠图、证件照、消除、扩图、背景、生图、改文字、文生视频、图生视频）与视频裁剪（需 ffmpeg）保持「待接通」，接通模型服务半边后才有功能。
