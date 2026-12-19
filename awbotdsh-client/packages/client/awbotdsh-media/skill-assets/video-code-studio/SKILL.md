---
name: video-code-studio
description: >-
  全景 AI 编程做视频、视频逆向拆解反推提示词与纯代码动画导演技能（GPT、Claude、Gemini、Muse、豆包、千问、MiniMax 全平台都适用；整合 662 个开源视频 Skill、10 大分类手册、16 项实测基准，并深度内嵌融合 rea-video 视频逆向拆解与 VIDEO.md 源码）。
  当用户需要以下任一任务时激活本技能：(1) 逆向拆解参考视频、判断实拍/AI/3D/2D/代码渲染、反推视频提示词（文生图 Image Prompt / 图生视频 Video Prompt / 纯代码动效规格）或输出 VIDEO.md 复刻方案；
  (2) 使用纯代码（HTML5 Canvas / Remotion / HyperFrames / Manim / Three.js / FFmpeg）生成或渲染 2D/3D 动画、宣传片、科普解说、短视频、动效 Logo 或 MV；
  (3) 根据具体视频需求从 662 个开源 AI 视频技能中按分类、星数、技术栈与安全评级精准选型、检索或对比。
---

# Video Code Studio — 全景 AI 视频导演、提示词反推与 662 技能路由库

> **适用平台**：**GPT（Codex / ChatGPT）、Claude（Claude Code / Claude Desktop）、Gemini（Antigravity / Gemini CLI）、Muse、豆包、千问（Qwen）、MiniMax 全平台都适用！**

本技能完整整合两大核心开源能力：
1. **662 技能全景库**（源自 [zhuyansen/awesome-claude-video-skills](https://github.com/zhuyansen/awesome-claude-video-skills) `2026-12-11` 快照，覆盖 **10 大分类**与 **16 项端到端同题实测**）。
2. **视频逆向拆解与提示词反推内核**（深度融合 [JuneYaooo/rea-video](https://github.com/JuneYaooo/rea-video) Apache-2.0 技能源码与 `VIDEO.md` 开放格式，配合 AWBotDSH 音视频插件的 TS 视频逆向工具（切镜测量、证据台账、画面方式判定），可将任意参考视频逐镜拆解并反推出文生图、图生视频与纯代码动画提示词）。

> **渐进式加载原则**：不要一次性读取所有参考手册。先根据用户意图锁定对应模式（选型 → 模式 A；反推提示词/拆解参考视频 → 模式 B；纯代码直接出片 → 模式 C），再按需打开对应 `references/*.md`，或调用 AWBotDSH 音视频插件的 `creation_*` / `reverse_*` 工具。

---

## 一、10 大分类路由矩阵（全量 662 个技能）

| 分类 ID | 分类名称 | 数量 | 核心适用场景 | 首选 SAFE 标杆（按星数/实测） | 完整分类手册 |
|---|---|---:|---|---|---|
| `general` | 🧱 框架与通用工具包 | 122 | 底层渲染引擎（HyperFrames / Remotion / Manim / Canvas）、通用视频导演框架 | `heygen-com/hyperframes`, `hypit-ai/hypit`, `nexu-io/openmotion`, `remotion-dev/skills` | [01-general-frameworks.md](./references/01-general-frameworks.md) |
| `promo` | 📣 产品宣传与演示 | 123 | SaaS/App 发布片、商业广告、功能演示、Landing Page 动效片 | `feitangyuan/onetake`, `Tejashmakwana/motionmaxxing`, `echris6/motion-video-kit`, `op7418/guizang-product-video-skill` | [02-promo-and-demos.md](./references/02-promo-and-demos.md) |
| `explainer` | 🎓 讲解科普 | 116 | 科普视频、论文/仓库转视频、Vox 风格信息图、教学旁白课程 | `EverMind-AI/Raven/skills/git-story-film`, `Alisa0808/vox-director`, `vincentsch/explainroo`, `HeyChengC/vibe-knowledge-film` | [03-explainers.md](./references/03-explainers.md) |
| `editing` | ✂️ 剪辑与后期 | 76 | 已有素材粗剪、自动字幕、去气口静音、B-roll 插入、剪映/达芬奇联动 | `FireRedTeam/FireRed-OpenStoryline`, `0xsline/OpenChatCut`, `Agentchengfeng/chengfeng-videocut-skills`, `JimLiu/baocut` | [04-editing.md](./references/04-editing.md) |
| `shorts` | 📱 短视频与口播 | 93 | 抖音/小红书/Reels/Shorts 9:16 竖屏爆款、火柴人动画、口播切片 | `kaomei/stickman-video-director`, `artemnovitckii/claude-animation-skills`, `adunext/adu-motion-video`, `lumtekvn/lumreels` | [05-shorts-and-social.md](./references/05-shorts-and-social.md) |
| `avatar` | 🧑‍💼 数字人 | 11 | 虚拟主播、AI 数字人口播、口型同步（Lip-Sync） | `cclank/lanshu-create-ai-presenter-video`, `heygen-com/skills`, `Upload-Post/avatar-mix` | [06-avatars.md](./references/06-avatars.md) |
| `story` | 📖 故事与动画 | 44 | 2D/3D 动画短片、手绘卡通、AI 漫剧、多镜头连贯短剧 | `lemomo-ai/lemo-opuscar`, `alchaincyf/huashu-art-motion`, `JohnHeibel/ClaudeAnimationBase`, `gnipbao/story-to-handdrawn-video` | [07-stories-and-animation.md](./references/07-stories-and-animation.md) |
| `motion` | 🎞 动效与 Logo | 45 | Logo 演绎、动态排版、Lottie/SVG 界面微动效、GIF 工厂 | `diffusionstudio/lottie`, `alexgreensh/anidoodle`, `nolangz/pixel2motion`, `WoYun520/gif-factory` | [08-motion-graphics.md](./references/08-motion-graphics.md) |
| `craft` | 📝 剧本与学习 | 10 | 编剧脚本、爆款拉片拆解、视频逆向复刻分析 | `jtydhr88/screenwriting-skills`, `eternityspring/reelbench-skills`, `gnipbao/minimax-h3-video-reverse-skill` | [09-scripts-and-learning.md](./references/09-scripts-and-learning.md) |
| `music` | 🎵 音乐视频 | 22 | 代码 MV、歌词卡点、节拍同步视觉、手绘/黑胶音乐短片 | `JohnHeibel/PDoomVideo`, `EGSECDA/vocaloid-style-mv-pipeline`, `Joker-chichi/claude-mv-skill`, `10291124jcjc-dotcom/ancient-rap-battle` | [10-music-videos.md](./references/10-music-videos.md) |

### 专项内置源码手册与工具
- 📊 **16 项端到端同题实测与 Opus 5.5 标杆样片**：[00-benchmarks-and-opus-showcase.md](./references/00-benchmarks-and-opus-showcase.md)
- 🔍 **视频逆向拆解与提示词反推主流程（融合 `rea-video` 源码）**：[11-video-reverse-workflow.md](./references/11-video-reverse-workflow.md)
- 🧠 **11 类画面制作方式、7 类 AI 加工、转场与声音/素材核查手册**：[12-visual-taxonomy-and-audio.md](./references/12-visual-taxonomy-and-audio.md)
- 📝 **视频提示词反推模板、开放 `VIDEO.md` 规范与多路线复刻指南**：[13-videomd-prompt-and-remake.md](./references/13-videomd-prompt-and-remake.md)
- ⚙️ **可执行能力**：目录检索、切镜测量、证据台账与配方验证都由 AWBotDSH 音视频插件的 TS 工具实现（本技能只带手册与数据）。
- 📦 **全量 662 条双语 JSON 词库**：[skills_catalog.json](./resources/skills_catalog.json)

---

## 二、三大核心执行模式

### 模式 A：开源 Skill 精准选型与安全复用
1. **明确需求形态**：锁定 10 大分类之一、画幅（16:9 / 9:16）、有无实拍素材及是否零付费 API。
2. **检索与对比**：在对应 `references/01..10-*.md` 与 `resources/skills_catalog.json` 里筛出 3–5 个 `SAFE` 候选，结合 [00-benchmarks-and-opus-showcase.md](./references/00-benchmarks-and-opus-showcase.md) 的实测耗时与观感给出推荐。
3. **安全审查红线**：全库 `SAFE` 640 个、`CAUTION` 22 个。默认优先推荐 `SAFE`；若涉及 `CAUTION` 仓库，必须显式提示风险与审计链接，**未经用户明确同意严禁自动执行其安装或远程脚本**。

### 模式 B：视频逆向拆解与提示词反推（参考融合 `rea-video` 完整源码）
当用户发来一条参考视频，要求「**反推视频提示词 / 拉片拆解 / 判断是否 AI 生成 / 换主体二创复刻**」时：
1. **先读核心规范**：按需加载 [11-video-reverse-workflow.md](./references/11-video-reverse-workflow.md)、[12-visual-taxonomy-and-audio.md](./references/12-visual-taxonomy-and-audio.md) 与 [13-videomd-prompt-and-remake.md](./references/13-videomd-prompt-and-remake.md)。
2. **跑 TS 测量管线**：调用 AWBotDSH 音视频插件的视频逆向工具，对参考视频做切镜、抽帧与音轨测量，生成镜头表、接触印样与证据台账（数值先行，再看图）。
3. **多模态看图复核（严禁瞎猜）**：
   - 必须亲眼查看 `storyboard.jpg` 与 `shots/shot_XXX.jpg`，从 **11 类底层画面** + **7 类 `ai_edits` AI 二次加工**中给出带视觉证据的判定（确定不了如实写「待确认 + 倾向概率」）。
   - 严格区分**后期叠加层**（字幕/花字/贴纸，代码画面内文字不算叠加层）与**用户真实素材 vs 参考素材**（真实素材绝不写成「AI 生成」）。
   - 若为魔术/高光/穿帮，用 `--tiles-start/--tiles-end` 抓出「初始 → 手法 → 变化 → 反应」四帧图解。
4. **反推可落地的三类提示词**：
   - **AI 视频反推**：锁定全片 `cast` 角色/场景描述，按连续多镜头合并为**生成单元**，输出 `image_prompt` + 中英双语 `video_prompt`（首帧模式精简静态背景、只写可见表情动作、绝不把字幕花字写进生成提示词）。
   - **纯代码动画反推**：提取精确 `@帧号` 节奏表、配色 Hex、元素层级与缓动曲线，无缝移交下方**模式 C** 还原工程。
   - **换主体二创**：写出 `intent.yaml` 并在 `adapt` 中逐镜校验新主体的物理部件/状态/材质是否成立，避免动作穿帮。

### 模式 C：零依赖纯代码自主导演成片 SOP
当用户希望直接「纯代码制作动画/宣传片/科普视频」或将模式 B 反推的代码镜头落地重做时，严格执行 6 步闭环：
1. **锁定交付契约**：确认时长、分辨率（`1920×1080` / `1080×1920`）、帧率（`30/60fps`）、有无配乐配音与交付路径，并调用 `reverse_toolbox` 体检本机 `ffmpeg` / `ffprobe` 与系统字体。
2. **确定性技术栈选型**：2D 动画/特效/书法排版 → `HTML5 Canvas 2D + Headless Chrome 并行渲染`；数学几何 → `Manim`；Web 组件化演示 → `Remotion` / `HyperFrames`；3D 运镜 → `Three.js / WebGL`（全帧严格由 `frame` 确定性驱动）。
3. **编排多幕分镜表**：明确起止秒数（或反推的原片 `@帧号`）、景别运镜、特效与音画卡点。
4. **关键帧视觉自检（强制）**：全量渲染前先抽样输出 8–12 张关键帧 PNG 并逐张看图审片，排查遮挡、字体缺失、比例穿帮与构图出框，修复通过后再全片渲染。
5. **音画对轨**：无外部素材时用代码程序化合成 48kHz 立体声配乐与帧同步音效（RMS 约 `-14 dBFS`，峰值 `< -0.5 dBFS`）；解说类先出 TTS 音频反推镜头时长。
6. **并行渲染与 `ffprobe` 终验**：H.264 (`yuv420p`) + AAC (`256kbps`, `48kHz`) 封装 `+faststart` MP4，必须运行 `ffprobe` 核验全部参数达标后交付。
