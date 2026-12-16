# AI 剪映自动化：环境支持清单（M1 纯本地）

本文件是「创作 → AI 剪映自动化」卡片的环境交接说明（插件总览见 [`../README.md`](../README.md)）。代码已按“缺少环境时降级、不阻断草稿生成”实现；下面标为「需要环境支持」的项目留给后续 agent 处理，本插件不安装、不修改系统环境。

## 一、当前实现依赖（缺省时的行为）

| 依赖 | 用途 | 缺少时 |
| --- | --- | --- |
| AWBotDSH 文本模型 | 生成分镜 JSON | 直接报错，提示到「设置 → 模型」绑定文本模型 |
| 可选：修复/重写模型（`repairSelection`） | 分镜自检修复、单段重写 | 回落到主文本模型 |
| 可选：视觉模型（`visionSelection`） | 看图理解素材、预览回看自评 | 跳过这两步，规划与成片不受影响 |
| 剪映专业版 / CapCut | 草稿安装目标 | 草稿仍保存到 `vectcutDir`，安装报错并原样返回 `installError` |
| `ffmpeg`（PATH 中） | 预览视频渲染 | 跳过预览并写入任务日志，草稿不受影响 |
| `ffprobe` | 现有 `vectcut_*` 工具探测媒体 | 现有工具自行报错；自动化卡片会在规划阶段给出素材读取警告 |

取消与中断：

- 自动化以宿主后台任务（`ctx.jobs`）运行，「任务」页签的「取消」会停止该 job。
- 专用接口 `POST /api/drama/vectcut/automation/cancel`（body `{ id }`）会同时校验 job 与记录状态，并把自动化记录置为 `cancelled`；无关联 job、job 已结束或记录已结束都会返回明确错误。
- 卡片页目前只有「刷新状态」，没有单独的取消按钮；取消请用任务页签或上述接口。

## 二、需要环境支持（不在本插件内改）

1. **ffmpeg / ffprobe**
   - 要求：可执行文件在宿主的 `PATH` 中，支持 `libx264`（无 `libx264` 时自动退回 `mpeg4`）。
   - 验证：`ffmpeg -version`、`ffprobe -version` 均返回 0。
   - 不做：不自动下载、不写入系统 PATH、不内置二进制。
   - 可选后续：在「设置 → 影视生产设置 → 创作」增加 ffmpeg 路径项并传给 `spawn`（当前代码固定使用命令名 `ffmpeg`）。

2. **剪映专业版 / CapCut 安装**
   - macOS 探测顺序：`/Applications/JianyingPro.app`、`/Applications/剪映专业版.app`、`/Applications/VideoFusion-macOS.app`、`~/Applications/*`；CapCut 对应 `CapCut.app`。
   - Windows 探测顺序：`%ProgramFiles%\JianyingPro\JianyingPro.exe`、`%ProgramFiles(x86)%\JianyingPro\JianyingPro.exe`、`D:\JianyingPro\JianyingPro.exe`、`D:\JianyingPro_high\JianyingPro.exe`；CapCut 对应 `CapCut.exe`。
   - 环境变量覆盖（任一存在即可）：
     - 剪映：`JIANYING_PATH` / `JIANYING_EXE`
     - CapCut：`CAPCUT_EXE` / `CAPCUT_PATH`
   - 启动只支持 macOS（`open <App>.app`）与 Windows（`spawn` 可执行文件）；Linux 会明确报错。
   - 不做：不安装编辑器、不激活窗口前台（Windows 置前属于后续增强）。

3. **草稿目录**
   - 复用现有 `editorTargets()`：macOS 剪映容器目录、CapCut 默认目录；Windows `%LOCALAPPDATA%` 下对应目录。
   - 编辑器至少启动过一次才会创建草稿目录。
   - 尚未实现：读取剪映 `.scm/config.json` 的 `currentCustomDraftPath`（VectCut 桌面端有该逻辑）；自定义草稿位置目前请用「设置 → 创作 → AI 剪映自动化 → 剪辑草稿目录」作为输出目录，再手动导入。

4. **磁盘与权限**
   - 预览输出在 `$DSH_HOME/awbotdsh-media/vectcut-automation/<id>/preview.mp4`。
   - 1080×1920、30 秒预览通常为几十 MB；长素材请预留磁盘。
   - macOS `open` 与 Windows `spawn` 不需要管理员权限。

## 三、验收步骤

1. 设置文本模型：Harness「设置 → 模型」选择默认模型；剪辑草稿目录在「设置 → 创作 → AI 剪映自动化」里配置。
2. `ffmpeg -version` 可执行（需要预览时）。
3. 安装并启动一次剪映/CapCut，确认草稿目录存在。
4. 创作首页「AI 剪映自动化」卡片（首页第 3 张）：
   - 默认进入模板库；剪辑草稿目录在首页「设置 → 创作 → AI 剪映自动化」里填写；
   - 点「创建模板」（或任一模板卡的「使用模板」）进入深度制作；
   - 输入主题与 1-2 个本机绝对路径素材；
   - 生成分镜方案 → 生成草稿；
   - 预期：出现「已安装到 … 草稿目录」，可点「打开剪映」；开启预览时出现 `<video>`。
5. 失败排查：
   - 没有文本模型：任务失败信息包含「尚未配置文本模型」。
   - 没有编辑器：`installError` 提示编辑器官网/路径；草稿目录仍已生成。
   - 没有 ffmpeg：任务完成且日志提示跳过预览。

验证状态：预览跳过、取消与编辑器探测等路径已有宿主侧测试覆盖（`tests/vectcut-automation.host.spec.ts`）；尚未在未安装剪映/CapCut 的机器上完成端到端实机验收。Linux 只支持保存草稿与安装，拉起编辑器会明确报错。

## 四、明确不做（M1 边界）

- 不生成图片/视频/语音（M2 再接 AIPDD）。
- 不做剪映 UI 自动化、内存注入或脚本注入。
- 不访问网络，不接收 URL 素材，只读本机绝对路径。
- 不自动安装 ffmpeg、编辑器或修改系统配置。

## 五、工作区布局（2026-12）

「AI 剪映自动化」是三个页签的工作区：模板库（默认）/ 预设库 / 草稿库。

- **模板库**（默认）：12 个内置精选模板与用户自建模板（「我的」）在同一网格混排，可按 全部 / 精选 / 我的 与品类筛选；顶部「创建模板」进入创建模式。创建类型为口播模板（voiceover）/ 图文模板（storyboard）/ 混剪模板（montage）。精选模板卡片带 4 秒静音循环案例短片，短片已随包存放在 `assets/template-previews/<id>.mp4`，运行时由本地 `/api/drama/vectcut/template/preview` 读取，**不访问外网**。
- **深度制作**：点「创建模板」或模板卡的「使用模板」后进入同一套表单——主题/口播稿、本机素材、画幅、风格、时长 → 分镜方案 → 生成草稿 → 预览并安装到剪映/CapCut；创建模式填写模板名会先保存为「我的模板」，保存失败只提示、不阻断生成。结果区提供安装到剪映、打开剪映/CapCut、保存为我的模板、保存为预设、重新规划。
- **预设库**：内置 8 个文字预设（开场钩子、三点卖点、价格权益、片尾 CTA、对比测评、门店信息、教程步骤、剧情悬念）排在前面并标记「内置」，不可删除、不可改名，可直接 inspect/套用；用户自建预设在后面。新建入口是「从最近生成创建」，只列已完成（done）且带 projectId 的自动化记录，按该记录的项目提取占位符；预设库没有「从项目提取」下拉。
- **草稿库**：扫描 `vectcutDir/drafts`，显示名称、封面、时长、画布、轨道/素材数和更新时间；支持安装到编辑器、重命名、复制、删除、导入外部草稿目录。
- **设置**：工作区没有独立设置按钮；剪辑草稿目录（`settings.json` 的 `vectcutDir`）在首页「设置 → 创作 → AI 剪映自动化」配置，项目目录与素材同步在同一创作分区的「目录与同步」。剪映/CapCut 与 ffmpeg 的探测结果在生成结果里给出。

数据位置：

- 项目：`$DSH_HOME/awbotdsh-vectcut/projects`
- 草稿：`$DSH_HOME/awbotdsh-vectcut/drafts`（或「设置 → 创作 → AI 剪映自动化 → 剪辑草稿目录」）
- 我的模板：`$DSH_HOME/awbotdsh-vectcut/templates/<id>/template.json`
- 预设：`$DSH_HOME/awbotdsh-vectcut/presets/<presetId>/{preset.json,assets}`
- 自动化记录与预览：`$DSH_HOME/awbotdsh-media/vectcut-automation`

## 六、Agent 调用边界

- 主题成片：`vectcut_list_templates` → `vectcut_plan_video` → `vectcut_generate_draft`；后两者接受 `templateId`。
- 局部改写：`vectcut_replan_segment`（传入已有 `plan`、`segmentIndex`、`instruction`）只重写目标段，其余段与素材分配保持不变；返回的新方案可再传给 `vectcut_generate_draft` 的 `plan`。
- 分镜质量闭环：规划后先按提示词契约做机器校验（段数、单段时长、字幕长度与重复、空段、总时长偏差），有问题自动修复一轮；修复失败沿用首版并写警告。配置视觉模型时，规划前会看图理解素材、预览后会对成片截帧做审片自评，结果写进任务日志。
- 草稿库：`vectcut_list_drafts`、`vectcut_inspect_draft`、`vectcut_rename_draft`、`vectcut_duplicate_draft`、`vectcut_delete_draft`、`vectcut_install_library_draft`、`vectcut_import_draft`。
- 预设库：`vectcut_list_presets`、`vectcut_inspect_preset`、`vectcut_create_preset`（按 `projectId` 从已完成生成记录提取）、`vectcut_apply_preset`、`vectcut_rename_preset`、`vectcut_delete_preset`；内置预设只读，删除/改名会直接报错。自建模板的增删改只走面板与 `POST /api/drama/vectcut/templates`，不另开 Agent 工具。
- 删除草稿/预设不可恢复，Agent 必须先得到用户明确确认。
- 仍不访问网络、不做剪映 UI 自动化；预设与草稿都只在本机读写。

## 七、模板内容参考（VectCut 安装包静态分析）

对 `VectCut-Setup-latest-x64.exe`（Electron + NSIS 安装包）做过一次只读静态分析，用来对齐模板品类与文案风格。记录如下，供后续调模板时参考：

- 内置 manifest 数量：视频 72、图片 42、音频 35、数字人/网感字幕 14。
- 随包分发的字幕模板（caption templates）包括 `karaoke`、`word-highlight`、`popping-word`、`moving-pill`、`kit-*` 等。

用途与边界：

- 只作为品类划分与文案风格的参考，**没有复制**它的素材、字体、模板文件或 prompt 文本。
- 分析工具限制：REA 的深层 provider 不可用，改用便携 7-Zip 解包安装包的静态载荷后查看清单；**没有运行安装器**，也没有注入或反编译其运行时逻辑。
- 模板案例短片：视频模板清单的 `previewVideoUrl` 指向演示视频 CDN；已按品类下载并转码为 4 秒 360×640 静音预览，随包存放于 `assets/template-previews/`。运行时只读本地文件，不联网；替换案例素材时覆盖同名 mp4 即可。
- 因此本文档不对其运行行为、许可授权或素材版权做任何结论；需要商用素材时另行确认来源与许可。
