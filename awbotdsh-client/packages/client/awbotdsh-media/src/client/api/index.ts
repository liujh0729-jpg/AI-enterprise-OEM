/**
 * 浏览器侧 typed SDK：页面只调这里，不直接 fetch。
 *
 * 分层：`paths`（地址）→ `dto`（线上形状 + 契约类型）→ `http`（唯一 fetch 出口）
 * → 本目录的领域方法 → 页面/编辑器。错误一律是 {@link ApiError}。
 *
 * 任务状态走 `tasks.ts`：`subscribeJobEvents` 优先 SSE，失败或环境不支持时降级轮询。
 */
export * from './paths.js'
export * from './dto.js'
export * from './errors.js'
export * from './state.js'
export * from './models.js'
export * from './tools.js'
export * from './project.js'
export * from './artifacts.js'
export * from './assets.js'
export * from './stage.js'
export * from './garment.js'
