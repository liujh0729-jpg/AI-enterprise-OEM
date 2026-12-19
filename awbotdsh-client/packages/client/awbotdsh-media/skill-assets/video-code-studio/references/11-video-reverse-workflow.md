# 视频逆向拆解与提示词反推主流程（融合 rea-video 技能源码）

> 本手册完整吸收并适配开源项目 [JuneYaooo/rea-video](https://github.com/JuneYaooo/rea-video)（Apache-2.0）的核心逆向工程规范，**同时支持零外部依赖直接运行（内置 `scripts/reverse_video_probe.py` + 多模态 Agent 看图反推）与可选接入完整 `rea-video` Python CLI**，在 **GPT、Claude、Gemini** 平台均可直接执行。

---

## 一、逆向工程六大核心任务

当用户提供一条参考视频，要求「**反推视频提示词 / 拆解怎么做的 / 判断是不是 AI / 拉片复刻 / 做同款二创**」时，必须系统回答以下 6 个维度：

1. **底层画面来源判定（11 大分类 + AI 二次加工）**
   - 逐镜头从 11 类中判定：`live_action`（实拍）/ `film_footage`（影视片段）/ `ai_video`（AI 视频）/ `avatar`（数字人）/ `cg_3d`（3D 渲染）/ `anim_2d`（2D 动画）/ `stop_motion`（定格动画）/ `code_render`（代码模板渲染）/ `screen_capture`（录屏截图）/ `still_motion`（静态图推拉）/ `static_hold`（静帧）。
   - 若底层为实拍/定格，进一步核查是否经过 AI 二次加工（换脸、对口型、风格化重绘、AI 换装、抠像换背景、物体增删、美颜），记入 `ai_edits`（完整判别规则见 [12-visual-taxonomy-and-audio.md](./12-visual-taxonomy-and-audio.md)）。
2. **后期叠加层（剪辑包装）拆解**
   - 逐句字幕（起止时间轴、颜色、描边、底框、关键词高亮、入场动效）、花字、标题、章节牌、物体跟随标签、贴纸 / GIF / 表情包 / 画中画、常驻图层（角标、免责声明），以及哪些音效精准卡在文字弹出或贴纸出现上。
3. **用户真实素材 vs 参考素材严格区分**
   - **真实素材（嵌入像素）**：实拍片段、真实照片、网页/App 截图、录屏、版式内嵌播放片段 → 复刻时必须由用户提供原文件，**严禁写成「用 AI 生成」**。
   - **参考素材（生成依据）**：AI / 3D 画面里出现的商品、Logo、人物 → 记为复刻时要准备的参考图（`@图片N`）。
4. **声音全轨拆解与来源判别**
   - 拆清人声（TTS / AI 原生 / 真人、音色、语气）、BGM（风格 / BPM / 调性 / 段落 / 来源：AI 歌还是现成曲库）、音效（精确时间点 → 对应画面事件）以及切镜是否卡在节拍上。
5. **实拍镜头的拍摄、布光、调色与剪辑参数**
   - 景别、机位角度、手持/支架、正常/慢动作/延时；主光方向/软硬/光比/色温、补光/轮廓光/环境实用光源与户内外标注；调色风格（自然、青橙、日系、胶片、黑白、暗调）；跳剪、推近切、B-roll 插入节奏与器材清单。
6. **视频提示词反推与可执行复刻方案**
   - 按镜头或合并后的生成单元，输出可直接用于文生图/图生视频模型（Seedance / Veo / Kling / Runway / MiniMax / Sora 等）的**中英双语反推提示词**，以及用于代码渲染镜头（Canvas / Remotion / HyperFrames / Three.js）的**精确帧号动效规格**（模板见 [13-videomd-prompt-and-remake.md](./13-videomd-prompt-and-remake.md)）。

> **第一性原则**：每个结论都必须有画面或测量证据支撑；确定不了时如实标注「**待确认（倾向 X，约 Y%）**」并说明缺失证据，绝不编造确定答案。

---

## 二、两条执行路线

### 路线 1：零外部依赖标准流程（推荐，GPT / Claude / Gemini 通用）

直接运行本技能包内置的 `scripts/reverse_video_probe.py`（仅需系统 `python3` + `ffmpeg`/`ffprobe`，无需额外安装 Python 包）：

```bash
# ① 自动探查元数据、检测切镜、生成总览故事板 storyboard.jpg、逐镜首中尾三联图 shots/shot_XXX.jpg 与 VIDEO.md 骨架
python3 ~/.agents/skills/video-code-studio/scripts/reverse_video_probe.py ref.mp4 -o out/ref

# 可选：针对细微转场或快剪调低切镜阈值（默认 0.30），或指定高密抽帧窗口
python3 ~/.agents/skills/video-code-studio/scripts/reverse_video_probe.py ref.mp4 -o out/ref --scene-threshold 0.22
python3 ~/.agents/skills/video-code-studio/scripts/reverse_video_probe.py ref.mp4 -o out/ref --tiles-start 12.0 --tiles-end 13.5 --tiles-every 0.1
```

接着由多模态 Agent 逐层完成看图复核与提示词反推：
1. **建立全片总览**：读取 `out/ref/VIDEO.md` + `out/ref/storyboard.jpg`，把握整片题材、叙事节奏、角色/场景数量与制作风格。
2. **逐镜精细审图**：打开 `out/ref/shots/shot_XXX.jpg`（首、中、尾关键帧三联图），对照 [12-visual-taxonomy-and-audio.md](./12-visual-taxonomy-and-audio.md) 的 11 类画面与易混对照表，判定每一镜的制作方式、运镜、表演情绪、光影构图、破绽证据与叠加层文字。
3. **锁定全片一致资产（`cast`）与叙事线（`story`）**：把跨镜头出现的同一角色、同一场景、同一商品统一编号并写清可复刻的外观特征；总结每镜的叙事作用（抓注意 / 交代背景 / 补信息 / 给证据 / 转折 / 给结论 / 引导行动 / 渲染情绪）。
4. **逐镜/逐单元反推视频提示词**：按 [13-videomd-prompt-and-remake.md](./13-videomd-prompt-and-remake.md) 写出每镜的 `image_prompt`（首帧静态画质与构图）、`video_prompt` / `video_prompt_en`（运动、运镜、可见表情动作与音效描述）以及代码类镜头的 `code_spec`（精确帧号 `@N`、配色色值、元素入场缓动曲线）。
5. **写回交付**：更新完善 `out/ref/VIDEO.md` 并在对话中按标准模板交付完整拆解与反推提示词。

### 路线 2：可选接入完整 `rea-video` 专业 CLI（需要自动人声/配乐干声分离、OCR、ASR、HTML 报告时）

若本机已安装 `rea-video`（需 Python ≥ 3.10 与 `ffmpeg`），可执行完整自动化管线：

```bash
# ⓪ 读取用户长期偏好与历史纠正记忆
rea-video memory
# ① 无 VLM 时先用总览小格定切点、放大细节、逐镜挑关键帧（开了 VLM 时 decompose 自动完成）
rea-video survey ref.mp4 -o out/ref
# ② 全量拆解，输出 VIDEO.md + video/ 拆片包 + report.html + shots/ + stems/
rea-video decompose ref.mp4 -o out/ref --vlm --lang zh
# ③ 读取紧凑摘要（检查 VLM: 行确认是否真正生效）
rea-video summary out/ref/breakdown.json
# ④ 生成看图复核任务、人工/Agent 独立看图填答案并融合写回
rea-video review out/ref
rea-video apply-review out/ref --by agent
# ⑤ 按目标生成模型与换主体意图排复刻计划并重写最终提示词
rea-video plan out/ref --rewrite-prompts
```

---

## 三、看图复核规则与融合准则（核心防踩坑源码）

### 1. 没看过画面，绝不替工具下「实拍 vs AI」定论
帧率、噪声、设备元数据都能被插帧、转码、手机重导出改写。如果当前 Agent **无法看图**且**未配置 VLM**：
- 禁止仅凭像素统计（用色数、平坦块、噪声值）推翻工具判断——实测中盲猜常把 AI 铅笔素描误判成白底版式卡、把玻璃质感 3D 误判成代码界面。
- 回复开头必须坦诚告知用户「未经过视觉看图复核，无法确认实拍还是 AI」，只汇报时间轴切点、元数据（AIGC 标识 / 平台转码标记）、音轨响度与低置信待确认镜头。

### 2. 多来源证据融合优先级
- **强确定性硬证据**：规律的 `24→30` 重复帧（约 20% 重复帧，周期 4–6）、原生 `≥48fps` 高帧率、相机拍摄设备元数据、GB 45438 `AIGC` 隐式标识（`Label=1`）。
- **视觉看图绝对优势领域**：`anim_2d`（2D 动画）、`stop_motion`（定格动画）、`film_footage`（影视片段）工具像素层无法识别，必须以看图判断为准；同时 3D 渲染 vs 代码动效 vs 录屏的区分以看图为准。
- **平台二次转码视频（微信 / 抖音 / TikTok 下载件）**：若元数据含 `Tencent CAPD MTS`、`Wxmm_`、`vid:v...` 等转码痕迹，**传感器噪声证据失效**（不可因「无噪点」就判 AI）。此时以「是否有 `24→30` 重复帧 + AIGC 标识 + 看图核验真手/真文字/物理合理性」综合判断；若同时存在规律 `24→30` 重复帧与 AIGC 标识，即使看图未见明显破绽也不可改判为实拍，最多写「倾向 AI，实拍待确认」。
- **单镜头原片防误杀（反方证据原则）**：对只有一个连续镜头、无 AIGC 标识、无 `24→30` 重复帧的写实或手作质感视频（定格动画、俯拍生活片、微缩模型），在找到明确 AI 破绽（手指/牙齿畸变、文字乱码、纹理沸腾闪烁、物理错误）前，**严禁给出高置信 AI 判定**，必须同时列出正反两方证据且置信度不超过 70%。

### 3. 特殊时刻抓帧揭秘（魔术 / 反转 / 高光 / 穿帮）
当用户要求分析魔术手法、剧情反转、卡点高潮或穿帮瞬间时：
1. 先通读台词与故事板定大致秒段，再以 `0.05s–0.1s` 步长高密抽帧放大。
2. 固定抓取 4 个关键状态帧：**初始状态 → 手法/触发瞬间 → 变化瞬间（常早于镜头亮出或人物惊呼）→ 观众/角色反应**。
3. 用 3–6 步写清「画面看得见的客观变化」「推测的底层手法」「为什么观众第一眼没发现」；仅在确凿无疑时才标注重点位置。

---

## 四、绝对不可违背的五条红线

1. **不要只凭画风判断**：卡通 3D 风格既可能是 AI 视频，也可能是 Blender 渲染，必须核查形变、纹理闪烁与几何稳定性。
2. **不要把代码渲染画面里的文字算成「后期叠加层」**：在 Remotion / HTML / Canvas 渲染镜头中，排版文字本身就是底层画面。
3. **不要把用户的真实素材写成「可用 AI 生成」**：实拍、真实产品照、真实界面截图/录屏必须在素材清单中单列。
4. **不要把元数据缺失当成「不是 AI」的证据**：社交媒体平台转码几乎总会清除原始编码器与 AIGC 元数据。
5. **不要在用户明确确认费用前调用任何收费视频/图像生成 API**。
