# Studio 领域层

## 概述

Studio 是「创作」插件里的纯函数领域层：借鉴开源剪辑/预演项目（OpenReel、MONOFORM、Popost、China）的设计与格式覆盖，用本仓库自己的领域类型重新实现，算法确定性、无 I/O、不读写文件、不做渲染。

UI 与适配器只消费它导出的契约（类型、常量、函数）：模型推理、音频解码、编码执行都留在适配器一侧，Studio 只接收已经结构化的数据并返回可测试的结果。

## 模块

### captions/

- `qc.ts`：字幕质检；输入 `CaptionCue[]`（id、入出点秒、文本）与可选阈值，输出带类型（CPS、WPM、每行字数、行数、过短/过长、间隙、重叠、空文本）、实际值、阈值与中文提示的 `CaptionIssue[]`，并提供按 cue 分组的 `groupIssues`。
- `resegment.ts`：阅读速度重分段；保持每条 cue 的原时间段，先向后续静音借时长，再在句、逗、词边界按文本长度拆分，输出仍在限制内的 `CaptionCue[]`。
- `formats.ts`：字幕格式互通；解析 SRT、WebVTT、SBV、TTML、EBU STL（字节）与 SCC，序列化 SRT、VTT、SBV，时间码统一换算为秒，坏行跳过而不抛异常。
- `diarization.ts`：说话人分离；对带嵌入向量的语音分段做余弦相似度聚类并按首次出现编号，输出说话人区间、外观档案（颜色、字幕位置）与带说话人前缀的标签文本。
- `translate.ts`：翻译工作流；负责分批、生成目标语言提示词、解析模型回复、合并译文、回填缺口，并串联重分段与 QC，模型调用由适配器提供。

### templates/

- `placeholders.ts`：模板占位符与保留语义；声明可指向的目标（简介、媒体提示、名称、画幅、目标时长、字幕文本）与默认值，应用时只改占位符声明的字段，校验未知目标、缺值与越界，并支持 `{{key}}` 内联填充。
- `categories.ts`：模板类别；与模板类型正交的题材维度，提供中英标签、白名单规范化、按类型给默认类别与按类别筛选模板。

### audio/

- `mix.ts`：音频工程；由人声区间与闪避配置（深度、attack、release）实时算出增益包络并查询任意时刻增益，从能量包络做峰值检测得到节拍标记，并生成单遍 loudnorm 滤镜参数、解析 ffmpeg 输出中的响度测量。

### interchange/

- `export.ts`：互操作导出；把时间轴条目导出为 OTIO（JSON）、FCPXML 1.9 与 CMX3600 EDL 文本，带源区间、记录区间与时间码换算，特效与转场明确省略而不伪造。

### multicam/

- `sync.ts`：多机位音频同步；输入各素材的音量包络，去均值归一化后与主素材做互相关，输出是否对齐、偏移秒数与 0..1 置信度，置信度不足时如实返回未对齐。
- `auto-edit.ts`：按说话人自动切机位；输入经同步得到的各机位起点与说话人区间，切点落在说话人切换处，合并相邻同机位片段、并入过短片段，输出切点表并可转成时间轴条目。

### motion/

- `easing.ts`：缓动库；无依赖的三次贝塞尔求解（Newton + 二分）与具名缓动集合（ease、quad/cubic/quart/quint/sine/expo/circ 的 in/out/inout、back、elastic、bounce），全部满足两端收敛。
- `text-animation.ts`：文字动画与卡拉OK；按动效名与进度生成透明度、位移、缩放、模糊等属性帧，由逐词时间戳生成高亮区间、查询当前高亮词、输出 ASS `\k` 卡时间，并可采样缓动曲线。
- `variables.ts`：模板变量；声明数字、颜色、文本、选项变量并规范化，实例化时求值（支持变量间引用、深度上限防环）并做范围钳制。

### color/

- `grade.ts`：调色；解析并三线性采样 Adobe `.cube` 三维 LUT，单调三次曲线求值，HSL 互转与调整，lift/gamma/gain 色轮分级，并提供串联整条调色管线的入口。

### effects/

- `effects.ts`：特效参数模型与转场权重；内置特效的参数声明（范围、默认、单位）与任意输入到合法参数的收敛，判断特效是否生效，按转场种类与进度 t 计算 A/B 混合权重并钳制转场时长。

### export/

- `plan.ts`：导出规划与审片；把时间轴切成可独立编码的段并标记是否可直通复制、汇总直通比例，按已完成量与耗时估算剩余进度并格式化，维护带时间点、镜头与状态（open/resolved/wontfix）的审片意见与汇总。

### presets/

- `draft-presets.ts`：调色/特效预设转 AIPDDCut 草稿参数；把调色参数换算成片段关键帧、转场、蒙版与文字动画等可表达字段，不能直接表达的部分明确列出，交由调用方提示用户到剪映里处理。

## 验证

纯函数逻辑由 `packages/client/awbotdsh-media/tests/` 下的 host spec 覆盖：

- `captions-domain.host.spec.ts`、`captions-formats-diarization.host.spec.ts`
- `templates-placeholders.host.spec.ts`
- `audio-mix.host.spec.ts`
- `interchange-export.host.spec.ts`
- `multicam-sync.host.spec.ts`
- `motion-domain.host.spec.ts`
- `color-grade.host.spec.ts`
- `effects-domain.host.spec.ts`
- `export-plan.host.spec.ts`
- `studio-batch2.host.spec.ts`
- `draft-presets.host.spec.ts`

这些 spec 只覆盖纯函数与数据契约，尚未在浏览器内做端到端验证：真实渲染、音频解码与模型调用的效果未经实测。

## MCP 暴露

- HTTP 端点：`packages/client/awbotdsh-media/src/api/mcp-endpoint.ts` 在 `/api/drama/mcp` 上提供 MCP JSON-RPC 子集（`initialize`、`tools/list`、`tools/call`、`ping` 与通知），工具命名空间为 `mcp__awbotdsh-media__*`，实现直接复用 `src/tools.ts` 的 `dramaTools`，鉴权沿用 `/api/drama` 前缀的所有者校验。
- stdio 桥：`packages/client/awbotdsh-media/assets/stage/mcp-stdio.mjs` 把标准输入输出的 JSON-RPC 行转发到该端点；配置来自环境变量或 `$DSH_HOME/awbotdsh-media/mcp-connection.json`（字段 `endpoint`、`cookie`、`launchToken`）。
- MCP Hub 登记（「技能-MCP」页，位于 awbotdsh-market 插件）示例：

```json
{"awbotdsh-media": {"command": "node", "args": ["<plugin>/assets/stage/mcp-stdio.mjs"], "env": {"AWBOTDSH_MCP_ENDPOINT": "http://127.0.0.1:<port>", "AWBOTDSH_MCP_LAUNCH_TOKEN": "<token>"}}}
```

`args` 里填 `mcp-stdio.mjs` 的绝对路径；`endpoint` 是 DSH 服务地址。

凭据来源二选一：

- `cookie` / `AWBOTDSH_MCP_COOKIE`：从已登录的浏览器会话复制 cookie（`名称=值`）。
- `launchToken` / `AWBOTDSH_MCP_LAUNCH_TOKEN`：启动 URL 里的 token，桥会用它在 `/connect?token=` 换取会话 cookie。

两者都缺失时，桥向 stderr 输出可操作提示并以非零码退出。

## 已知限制

- SCC 只做文本与时间码解析，未实现 CEA-608 解码。
- 响度归一为单遍 loudnorm，不做两遍测量的精确归一。
- 闪避包络目前只写入时间轴记录，尚未作为 ffmpeg 的音量曲线执行。
- 多机位同步需要音频解码适配器提供音量包络。
- 全部模块未在真实浏览器或真实模型上做端到端验证。
