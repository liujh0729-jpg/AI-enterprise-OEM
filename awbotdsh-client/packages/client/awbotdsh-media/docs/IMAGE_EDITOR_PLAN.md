# 图片编辑器方案

## 1. 目标

在 `@aipdd/dsh-awbotdsh-media`（创作插件）内提供「AI图像创作 / AI image creation」入口（原「图片编辑」，现已成为唯一图像入口），提供不依赖外部域名、完全在 AWBotDSH 客户端本地运行的 Photoshop/Compositor 风格照片编辑器。

- 首页「AI图像创作」卡片进入全屏编辑器；原「图像创作工具」卡片已移除，图像能力并入编辑器右侧「AI图像工具」。
- 编辑器作为 React client 插件的一部分加载，不部署独立站点。
- AI 能力复用 AWBotDSH 内置 AIPDD 网关，不新增 Key、不新增独立网关。
- 项目、图层、蒙版和导出均在本地完成。

## 2. 架构

### 2.1 入口与宿主

- 首页卡片：`panel/app.js` + `panel/events.js`，通过 `postMessage` 通知宿主打开编辑器。
- Client 入口：`src/client/index.ts`，维护 `Workbench` 的 `image-editor` 模式并挂载 `ImageEditor`。
- 编辑器：`src/client/editor/ImageEditor.tsx`，使用 React 19 与 Canvas 2D 组合渲染。
- 面板/iframe 只负责首页入口；编辑器不依赖 iframe 内的 `/drama` 页面。

### 2.2 数据模型

核心模型在 `src/client/editor/types.ts`：

- `EditorDoc`：宽度、高度、图层、图层组、当前图层。
- `Layer`：
  - `ImageLayer`：图片
  - `PaintLayer`：绘画画布
  - `TextLayer`：可编辑文字
  - `ShapeLayer`：可编辑矩形/椭圆/直线
  - `PathLayer`：贝塞尔路径
  - `AdjustmentLayer`：非破坏性调整图层
- `LayerBase`：可见性、不透明度、混合模式、位置、变换、蒙版、图层样式、组、剪贴标记、调整参数。
- `GroupNode`：`parentId` 组成组树，支持嵌套、可见性、不透明度、混合模式和展开状态。
- 选择模型：矩形/椭圆/路径；栅格化后用于蒙版、AI 和内容感知填充。
- 项目文件：`.pcomp.json`，由 `project-file.ts` 序列化；图片、绘画和蒙版以 PNG data URL 内嵌。

### 2.3 渲染

- 使用 Canvas 2D 在离屏画布上按图层合成。
- 组使用独立组画布，组不透明度/混合模式作用于整组；嵌套组递归合成。
- 调整图层作用于同一画布中已经合成的下方像素，支持蒙版和不透明度。
- 图层按 `doc.layers` 自下而上绘制；PSD 导入时反转 PSD 的自上而下顺序。
- 导出统一走 `compositeDoc`，保证画布、PNG/JPEG/WebP/AVIF/TIFF/PDF/PSD 的画面一致。

## 3. 功能范围

### 3.1 工具

移动、选框、套索、魔棒、裁剪、画笔、橡皮、图章、污点修复、模糊、渐变、形状、钢笔、文字、吸管、抓手、缩放。

### 3.2 图层与合成

- 图层排序、复制/粘贴、重命名、删除、多选、对齐、水平/垂直分布。
- 嵌套组、组可见性/不透明度/混合模式、拖拽入组/改父级。
- 蒙版、剪贴蒙版、图层样式（描边、投影、内阴影、内外发光、颜色/渐变叠加、斜面和浮雕、光泽）。
- 调整图层、自由变换手柄、画布/图像大小、裁剪。

### 3.3 选区与局部调整

- 矩形/椭圆/套索/魔棒，Shift 加选、Alt 减选、Shift+Alt 交集。
- 羽化、扩展/收缩、对比度、密度。
- 选区转图层蒙版，用于局部调色、绘画、内容感知填充和 AI。

### 3.4 调色与滤镜

- 色相/饱和度、亮度/对比度、曝光、阴影/高光、自然饱和度、锐化、降噪。
- 色阶、曲线、色彩平衡、3D LUT。
- 噪点、暗角、扫描线、高斯模糊、黑白、反相。
- 污点修复（环形取样）、内容感知填充（本地扩散）。

### 3.5 文字、路径和形状

- 文字：字体、字号、颜色、自动换行、对齐、行距、字距。
- 路径：逐点创建、闭合、拖动锚点、双击删除。
- 形状：矩形、椭圆、直线、填充/描边/圆角/方向。

### 3.6 文件

- 导入：PNG/JPEG/WebP/GIF 首帧、PSD/PSB、项目文件。
- 导出：PNG、JPEG、WebP、AVIF、TIFF、单页 PDF、分层 PSD/PSB。
- PSD 导入保留图层、嵌套组、蒙版、位置、不透明度、混合模式、可映射的图层效果和可编辑横排文字。
- PSD 导出保留像素图层、嵌套组、蒙版、可见性、不透明度、混合模式、剪贴标记和可映射图层样式；调整图层保留在最终合成画面。

### 3.7 AI图像工具

复用宿主 AIPDD 网关的 5 个图像工具 kind：`image-generate`、`image-edit`、`image-watermark`、`image-restore`、`image-smart-erase`：

- 当前画布即输入，选区自动成为蒙版或区域；文生图不需要画布。
- 模型必须显式解析并展示渠道；无显式默认时提示「设置 → 模型」，不静默取目录首项。
- 结果作为新图层或新文档进入编辑历史。
- 先确认后调用，失败时明确报错，不伪造产物。

## 4. 依赖与限制

- 新增运行时依赖：`ag-psd@^34.2.6`（MIT），构建时打入客户端包。
- 编辑器完全本地运行，不需要域名、服务端或 API Key。
- Canvas 2D 渲染，超大图和复杂 PSD 仍会受内存/主线程限制。
- PSD 不支持 Multichannel、Duotone、LAB；CMYK/16-bit 会转换为 8-bit RGB。
- PSD 专有混合模式和部分效果只能近似映射。
- RAW/Camera Raw 需要额外解码库；当前未接入。
- 完整 ICC 色彩管理、16-bit/CMYK 编辑、GPU 渲染尚未实现。

## 5. 验证策略

- 所有算法模块保持 DOM-free，配套 Vitest 单测。
- 客户端与宿主分别执行 `tsc -p tsconfig.client.json --noEmit`、`tsc -p tsconfig.host.json --noEmit`。
- 构建：`tsdown`。
- 浏览器端用 Chrome 实测 PSD 导入、PSD 导出回读、调整图层、剪贴蒙版和组混合模式。
