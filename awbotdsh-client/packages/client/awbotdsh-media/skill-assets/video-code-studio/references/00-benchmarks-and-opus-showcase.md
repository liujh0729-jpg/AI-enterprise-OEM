# 端到端实测基准与标杆样片参考

> 数据来源：[zhuyansen/awesome-claude-video-skills](https://github.com/zhuyansen/awesome-claude-video-skills)（快照日期：`2026-12-11`，共收录 `662` 个开源视频技能与工具包）

## 一、核心选型结论（16 个 Skill 端到端同题实测）

实测条件：在同一隔离沙箱中由编码 Agent 完成「15 秒应用宣传片（5 句固定文案、1920×1080、30fps、无付费视频/图像/语音 API 密钥）」，全部 16 个 Skill 及无 Skill 基线均通过 4 项检查（可播放、时长尺寸合规、文案可读、画面运动），差异主要在**耗时、是否有声、视觉辨识度**：

- 🥇 **最快出有声非模板成片**：[vincentsch/explainroo](https://github.com/vincentsch/explainroo)（2.0 分钟，有声，有独特视觉风格）
- 🥈 **最强贯穿全片创意**：[feitangyuan/onetake](https://github.com/feitangyuan/onetake)（8.5 分钟，有声，一镜到底连贯叙事；若追求高饱满度插画风可选 [echris6/motion-video-kit](https://github.com/echris6/motion-video-kit)，耗时约 21.8 分钟）
- 🥉 **最稳 Remotion 自定义设计底座**：[remotion-dev/skills](https://github.com/remotion-dev/skills)（4.5 分钟，渲染稳定；需由用户/导演明确提供风格方向，否则偏默认模板感）
- ⚠️ **选型避坑提示**：
  - `heygen-com/hyperframes` 星数最高且画面有风格，但 15 秒短片实测耗时 `23.5 分钟`，偏重型；
  - `Barty-Bart/motion-graphics` 更适合叠加在**真人实拍素材**之上；
  - **简单宣传片/自定义 2D 动画并不强制依赖第三方 Skill**（无 Skill 基线仅 4.4 分钟即全项通过），Skill 的核心价值在于**固定风格、成熟镜头配方或已有素材流水线**。

## 二、16 项端到端实测完整对比表（按耗时升序）

| # | 仓库 | 实测星数 | 检查通过 | 文案可读 | 声音 | 视觉观感 | 制作耗时 | 实测证据 |
|---:|---|---:|:---:|:---:|:---:|---|---:|:---:|
| 1 | [vincentsch/explainroo](https://github.com/vincentsch/explainroo) | 523 | 4/4 | 5/5 | 有 | 有自己的样子 | 2.0 分钟 | [查看](https://agentskillshub.top/best-runs/video/vincentsch__explainroo.html) |
| 2 | [wshuyi/remotion-video-skill](https://github.com/wshuyi/remotion-video-skill) | 394 | 4/4 | 5/5 | 无 | 接近不装 skill 的成片 | 3.4 分钟 | [查看](https://agentskillshub.top/best-runs/video/wshuyi__remotion-video-skill.html) |
| 3 | [vibe-motion/skills](https://github.com/vibe-motion/skills) | 1,315 | 4/4 | 5/5 | 有 | 有自己的样子 | 4.4 分钟 | [查看](https://agentskillshub.top/best-runs/video/vibe-motion__skills.html) |
| 4 | [remotion-dev/skills](https://github.com/remotion-dev/skills) | 5,005 | 4/4 | 5/5 | 无 | 接近不装 skill 的成片 | 4.5 分钟 | [查看](https://agentskillshub.top/best-runs/video/remotion-dev__skills.html) |
| 5 | [Barty-Bart/motion-graphics](https://github.com/Barty-Bart/motion-graphics) | 580 | 4/4 | 5/5 | 无 | 有自己的样子 | 4.7 分钟 | [查看](https://agentskillshub.top/best-runs/video/Barty-Bart__motion-graphics.html) |
| 6 | [digitalsamba/claude-code-video-toolkit](https://github.com/digitalsamba/claude-code-video-toolkit) | 2,198 | 4/4 | 5/5 | 有 | 接近不装 skill 的成片 | 5.5 分钟 | [查看](https://agentskillshub.top/best-runs/video/digitalsamba__claude-code-video-toolkit.html) |
| 7 | [diffusionstudio/lottie](https://github.com/diffusionstudio/lottie) | 5,493 | 4/4 | 5/5 | 无 | 接近不装 skill 的成片 | 5.6 分钟 | [查看](https://agentskillshub.top/best-runs/video/diffusionstudio__lottie.html) |
| 8 | [hypit-ai/hypit](https://github.com/hypit-ai/hypit) | 20,799 | 4/4 | 5/5 | 有 | 接近不装 skill 的成片 | 6.5 分钟 | [查看](https://agentskillshub.top/best-runs/video/hypit-ai__hypit.html) |
| 9 | [iart-ai/motion-skills](https://github.com/iart-ai/motion-skills) | 610 | 4/4 | 5/5 | 有 | 有自己的样子 | 6.5 分钟 | [查看](https://agentskillshub.top/best-runs/video/iart-ai__motion-skills.html) |
| 10 | [charlie947/motion-graphics-skills](https://github.com/charlie947/motion-graphics-skills) | 174 | 4/4 | 5/5 | 有 | 接近不装 skill 的成片 | 7.0 分钟 | [查看](https://agentskillshub.top/best-runs/video/charlie947__motion-graphics-skills.html) |
| 11 | [howseen-ai/claude-motion-design](https://github.com/howseen-ai/claude-motion-design) | 408 | 4/4 | 5/5 | 有 | 有自己的样子 | 7.9 分钟 | [查看](https://agentskillshub.top/best-runs/video/howseen-ai__claude-motion-design.html) |
| 12 | [feitangyuan/onetake](https://github.com/feitangyuan/onetake) | 2,080 | 4/4 | 5/5 | 有 | 有自己的样子 | 8.5 分钟 | [查看](https://agentskillshub.top/best-runs/video/feitangyuan__onetake.html) |
| 13 | [calesthio/OpenMontage](https://github.com/calesthio/OpenMontage) | 64,239 | 4/4 | 5/5 | 无 | 有自己的样子 | 8.6 分钟 | [查看](https://agentskillshub.top/best-runs/video/calesthio__OpenMontage.html) |
| 14 | [op7418/guizang-product-video-skill](https://github.com/op7418/guizang-product-video-skill) | 762 | 4/4 | 5/5 | 有 | 有自己的样子 | 8.6 分钟 | [查看](https://agentskillshub.top/best-runs/video/op7418__guizang-product-video-skill.html) |
| 15 | [echris6/motion-video-kit](https://github.com/echris6/motion-video-kit) | 1,080 | 4/4 | 5/5 | 无 | 有自己的样子 | 21.8 分钟 | [查看](https://agentskillshub.top/best-runs/video/echris6__motion-video-kit.html) |
| 16 | [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes) | 60,291 | 4/4 | 5/5 | 无 | 有自己的样子 | 23.5 分钟 | [查看](https://agentskillshub.top/best-runs/video/heygen-com__hyperframes.html) |

## 三、高复杂度纯代码标杆项目（Claude Opus 5.5 实作案例）

| 仓库 | 星数 | 核心亮点 | 安全评级 |
|---|---:|---|:---:|
| [lemomo-ai/lemo-opuscar](https://github.com/lemomo-ai/lemo-opuscar) | 28.5k | Opus 5.5 x 39 种影片风格：风格提示词 + 纯代码样片 + 导演与技术指南 | [SAFE](https://agentskillshub.top/skill/lemomo-ai/lemo-opuscar/) |
| [JohnHeibel/ClaudeAnimationBase](https://github.com/JohnHeibel/ClaudeAnimationBase) | 3.6k | 用 Claude 制作手绘卡通动画的入门套件：p5.js + p5.brush、Clawd 角色、31 种表演情绪和给模型的指南 | [SAFE](https://agentskillshub.top/skill/JohnHeibel/ClaudeAnimationBase/) |
| [JohnHeibel/PDoomVideo](https://github.com/JohnHeibel/PDoomVideo) | 3.1k | Claude Opus 5.5 音乐视频《I'm Upping My P(doom)》的源代码 | [SAFE](https://agentskillshub.top/skill/JohnHeibel/PDoomVideo/) |
| [ledbetterljoshua/functional-emotions-video](https://github.com/ledbetterljoshua/functional-emotions-video) | 83 | Claude Opus 5.5 制作的《Functional Emotions》手绘风音乐视频：自研 GPU 笔触渲染器、7 个并行章节 agent | [SAFE](https://agentskillshub.top/skill/ledbetterljoshua/functional-emotions-video/) |

## 四、安全评级说明与使用红线

- 当前全量 662 个技能中：`SAFE` 共 **640** 个，`CAUTION` 共 **22** 个。
- **`SAFE`**：README 与脚本常规安全检查未发现明显风险，可直接参考或按需拉取其 `SKILL.md`。
- **`CAUTION`**：可能涉及远程脚本执行、非官方二进制、广泛文件系统/网络权限或闭源服务凭证。**严禁在未向用户明确提示并审查脚本前自动安装或运行任何 `CAUTION` 级仓库的脚本！**
