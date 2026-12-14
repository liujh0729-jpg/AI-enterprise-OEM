# 图片编辑器完成说明

本文件是插件说明（[`../README.md`](../README.md)）中「图片编辑」的细节补充。

## 1. 交付状态

编辑器已作为 `@aipdd/dsh-awbotdsh-media` 的一部分完成，展示名为「AI图像创作 / AI image creation」，可从创作首页「AI图像创作」卡片进入；原「图像创作工具」卡片已移除，图像能力并入编辑器右侧「AI图像工具」。源码、单元测试、构建产物和说明文档均在包内。

- 插件版本：`1.8.3`
- DSH 清单版本：`0.5.0`
- 新增运行时依赖：`ag-psd ^34.2.6`
- 构建产物：`lib/client.js` 约 `1.15 MB`，gzip 约 `271 KB`；宿主 `lib/index.js` 约 `906 KB`

## 2. 已完成功能

### 2.1 编辑器主体

- 首页卡片、全屏编辑器、多标签文档。
- 菜单栏、工具栏、选项栏、图层/组面板、属性面板、状态栏、命令面板、标尺/网格/参考线/导航器。
- 撤销/重做（最多 24 步）、项目保存/打开、多标签切换。

### 2.2 图层与合成

- 图片、绘画、文字、形状、路径、调整图层。
- 嵌套组、拖拽入组/改父级、解散组时提升子组和图层。
- 组可见性、不透明度、混合模式（独立组画布合成）。
- 多选图层、对齐画布、水平/垂直分布、Delete 删除所选。
- 图层蒙版、剪贴蒙版、蒙版编辑。
- 图层样式：描边、投影、内阴影、外发光、内发光、颜色叠加、渐变叠加、斜面和浮雕、光泽。
- 自由变换：画布手柄缩放/旋转，Shift 保持比例，Alt 中心缩放。
- 画布大小、图像大小、裁剪、翻转。

### 2.3 工具

移动、选框、套索、魔棒、裁剪、画笔、橡皮、图章、污点修复、模糊、渐变、形状、钢笔、文字、吸管、抓手、缩放。

- 画笔：大小、不透明度、硬度、平滑。
- 图章：Alt 设置源点、对齐模式。
- 污点修复：环形取样、柔和修补、大小/强度。
- 钢笔：逐点创建、闭合、拖动锚点、双击删除锚点。
- 文字：字体、字号、颜色、宽度、对齐、行距、字距。

### 2.4 选区

- 矩形/椭圆/套索/魔棒，Shift 加选、Alt 减选、Shift+Alt 交集。
- 羽化、扩展/收缩、对比度、密度。
- 选区转蒙版；绘画、调色、内容感知填充和 AI 均受选区约束。

### 2.5 调色与滤镜

- 色相/饱和度、亮度/对比度、曝光、阴影/高光、自然饱和度。
- 色阶、曲线（RGB/R/G/B）、色彩平衡、自动白平衡。
- 锐化、降噪、噪点、暗角、扫描线、高斯模糊、黑白、反相。
- 3D LUT：加载 `.cube`，强度可调，随项目保存。
- 污点修复、内容感知填充（本地扩散）。
- 调整图层：非破坏性作用于下方合成像素，支持蒙版和不透明度。

### 2.6 文件与格式

- 导入：PNG/JPEG/WebP/GIF 首帧、PSD/PSB、`.pcomp.json`、拖拽/粘贴。
- EXIF 方向自动纠正（手机照片）。
- 导出：PNG、JPEG、WebP、AVIF、TIFF、单页 PDF、分层 PSD/PSB。
- AVIF 不支持时自动回退 WebP/PNG。
- PSD 导入：图层、嵌套组、蒙版、位置、不透明度、混合模式、可映射图层效果、可编辑横排文字。
- PSD 导出：像素图层、嵌套组、蒙版、可见性、不透明度、混合模式、剪贴标记、可映射图层样式。
- PSD/PSB 识别按扩展名和 `8BPS` 文件头；MIME 为空也可导入。
- 与创作项目互通（`project-assets.ts`）：可把当前文档按 PNG/JPEG/WebP/AVIF/TIFF/PDF/PSD 直接保存到所选创作项目的资产库（复用 `/api/drama/asset-upload` 与宿主资产写入路径，不覆盖已有资产），也可列出项目中已有图片并导入当前画布；未建项目时提示先建项目。

### 2.7 AI图像工具

编辑器右侧「AI图像工具」吸收工具箱的 5 个图像能力，实现见 `src/client/editor/ai-tools.ts`（目录、字段、提交输入、结果导入）与 `src/client/editor/ai.ts`（目录读取、提交/轮询/取消）：

- `image-generate` 文生图：提示词 + 尺寸；无文档时结果直接成为新文档。
- `image-edit` 图生图 / 参考编辑：当前画布 + 提示词 + 尺寸；选区自动成为蒙版（可调羽化）。
- `image-watermark` 去水印 / 文字 / 图标：水印、文字、图标、全部或自定义；选区自动转换为归一化区域框。
- `image-restore` 修复 / 放大：通用、细节、人像三种侧重与输出尺寸。
- `image-smart-erase` 智能消除：字幕、角标、全部叠加层；选区自动成为蒙版。

规则：

- 输入始终用编辑器当前文档（合成画布），不要求再上传同一张图；选区优先作为蒙版/区域。
- 结果作为新图层进入撤销历史；没有打开文档时作为新文档打开。
- 模型必须显式解析（手动选择 → 创作默认 → 全局默认 → 目录默认）；都不存在时提示前往「设置 → 模型」，不静默取目录首项；面板同时显示模型与渠道。
- 提交/轮询/取消复用编辑器自己的 HTTP 模块，页面组件里没有裸 `fetch`。
- 先确认后调用，不新增 Key、不伪造结果；右侧面板可折叠，窄屏下整栏可关闭。

### 2.8 视图与多语言

- R/G/B 通道显示开关。
- 主色提取调色板，点击作为画笔/形状颜色。
- 编辑器主界面支持中/英/日/法/西/俄/阿/越。
- 工具名、工具提示、混合模式、快捷键、导出预设、AI图像工具的全部文案都以英文原文为键放进 `editor-translations.ts` 的 8 语言表；只有带运行时插值的模板串保留中英双语兜底（`tests/editor-translations.client.spec.ts` 校验 `L(zh, en)` 与表内 `en:` 的每个英文键都在字典里）。

## 3. 代码结构

### 3.1 入口

- `panel/app.js`、`panel/events.js`：首页「AI图像创作」卡片和打开事件（原「图像创作工具」卡片已移除，`open-image-tools` 只作旧深链兼容）。
- `src/client/index.ts`：`image-editor` 工作台模式。
- `src/client/editor/ImageEditor.tsx`：编辑器 UI、交互和状态编排。
- `src/client/editor/project-assets.ts`：编辑器与创作项目资产库的互通（保存/列出项目图片）。
- `src/client/editor/editor.module.css`：编辑器样式。

### 3.2 核心模型

- `types.ts`：图层/文档模型、合成、调整、路径、文字、形状绘制。
- `layer-groups.ts`：组树、有效可见性/不透明度。
- `layer-transform.ts`：图层变换矩阵。
- `project-file.ts`：`.pcomp.json` 序列化。
- `psd-import.ts`、`psd-text.ts`、`psd-effects.ts`：PSD 导入。
- `psd-export.ts`、`psd-export-effects.ts`：PSD/PSB 导出。

### 3.3 算法模块

- `selection-path.ts`、`selection-mask.ts`、`selection-combine.ts`、`selection-edge.ts`、`magic-wand.ts`
- `text-layout.ts`、`text-typography.ts`
- `shape-geometry.ts`、`gradient-geometry.ts`、`pen-geometry.ts`
- `layer-align.ts`、`transform-handles.ts`
- `adjustments-lut.ts`、`curve-points.ts`、`color-balance.ts`、`auto-tone.ts`、`pixel-filters.ts`
- `tone-adjust.ts`、`spot-heal.ts`、`inpaint.ts`、`layer-style-extra.ts`
- `channel-view.ts`、`palette.ts`、`cube-lut.ts`
- `pdf-export.ts`、`tiff-export.ts`、`raster-export.ts`
- `exif.ts`、`editor-translations.ts`
- `ai.ts`

### 3.4 测试

`tests/` 下与编辑器相关的测试覆盖了上述纯模块、项目文件、PSD、EXIF、TIFF、通道、调色板、翻译和 UI 冒烟。

## 4. 验证结果

- `tsc -p tsconfig.client.json --noEmit`：通过
- `tsc -p tsconfig.host.json --noEmit`：通过
- `vitest`：**882 通过 / 1 失败 / 1 跳过**
  - 唯一失败：`tests/comfyui-installer.host.spec.ts:62`，期望 `盘符根目录`，实际 `请选择本机的绝对安装目录`。该失败与图片编辑器无关，是仓库既有断言。
- `tsdown`：通过
  - `lib/client.js` 约 `1.15 MB`，gzip 约 `271 KB`
  - `lib/index.js` 约 `906 KB`
- 浏览器实测通过：
  - PSD 导入
  - PSD 导出回读
  - 调整图层合成
  - 剪贴蒙版
  - 组混合模式

## 5. 主线整合步骤

1. 把本包放到主线的 `packages/client/awbotdsh-media`（或主线对应插件目录）。
2. 确认 `package.json` 的 `dependencies` 包含 `ag-psd`，执行工作区安装：
   ```bash
   pnpm install
   ```
3. 构建客户端与宿主：
   ```bash
   pnpm --filter @aipdd/dsh-awbotdsh-media bundle
   ```
   或在仓库根执行现有的 client 构建流程。
4. 运行：
   ```bash
   pnpm --filter @aipdd/dsh-awbotdsh-media test
   ```
5. 如主线有 `docs/dev-kit/project.json` 最小验证命令，按该文件执行；至少应包含客户端 `tsc`、`tsdown` 和插件测试。
6. 启动宿主后从首页「AI图像创作」进入，验证：打开图片、PSD 导入、图层组、调整图层、导出 PSD、AI 面板。

## 6. 已知限制

- RAW / Camera Raw 未接入，需要额外解码库。
- 完整 ICC 色彩管理、16-bit/CMYK 编辑、GPU 渲染未实现。
- PSD 不支持 Multichannel、Duotone、LAB；CMYK/16-bit 读取后转 8-bit RGB。
- PSD 专有混合模式、部分图层效果只能近似。
- 调整图层不写入 PSD 图层树，只保留在最终合成画面。
- 图案叠加只有渲染模块，尚无图案库/选择器 UI。
- 超大图片和复杂 PSD 仍受 Canvas 2D 与主线程内存限制。

## 7. 包内文件

打包包含：

- `src/`：完整源码
- `tests/`：单元测试
- `lib/`：宿主与客户端构建产物
- `panel/`、`assets/`、`locale/`、`scripts/`
- `README.md`、`LICENSE`、`icon.svg`、`cordis.patch.yml`
- `package.json`、`tsconfig*.json`、`tsdown.config.ts`
- `docs/IMAGE_EDITOR_PLAN.md`（方案）
- `docs/IMAGE_EDITOR_COMPLETION.md`（本文件）
- `PACKAGE_MANIFEST.txt`（文件清单与构建信息）

包内排除 `node_modules`、隐藏文件、`.DS_Store` 和临时缓存。
