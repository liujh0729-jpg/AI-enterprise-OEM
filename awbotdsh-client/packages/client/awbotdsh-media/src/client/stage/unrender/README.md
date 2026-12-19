# unrender：照相机与画面审查算法

本目录的算法移植自 [Unrender](https://github.com/chingswy/unrender)（Image to Blender Code）。

```
MIT License

Copyright (c) 2026 chingswy
```

原项目是 Python + Blender + OpenCV/SciPy 的 agent 技能；这里只移植与其渲染环境无关的纯数学与图像测量部分，
改写为 TypeScript 纯函数（输入 typed array，不依赖 DOM），供 3D 导演台的相机解算与白模/目标视频对比使用：

- `camera.ts`：像素与相机射线的映射、世界点投影、按画幅和镜头毫米数求焦距。
- `orientation.ts`：用带标注的平行线段拟合相机朝向（消失点约束）。
- `compare.ts`：参考画面与渲染画面的对齐对比（MAE/MSE/剪影 IoU/残差热区）。
- `response.ts`：曝光 EV、白平衡与单调响应曲线的拟合。

移植时保留了原算法语义，按本仓库规范改为 camelCase、显式类型与中文 JSDoc；数值优化用本仓库已有的纯 TS 实现
（见 `src/client/stage/tracking` 的矩阵工具），不引入 SciPy 等新依赖。
