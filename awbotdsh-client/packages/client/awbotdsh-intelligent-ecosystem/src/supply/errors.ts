/** 供需服务的可识别失败：路由按 code 映射 HTTP 状态，面板按 code 决定是否回到 Key 引导。 */
export const SUPPLY_KEY_REQUIRED = 'AIPDD_KEY_REQUIRED'
export const SUPPLY_KEY_INVALID = 'AIPDD_KEY_INVALID'
export const SUPPLY_PLATFORM_REJECTED = 'AIWORKIN_REJECTED'
export const SUPPLY_UNAVAILABLE = 'AIWORKIN_UNAVAILABLE'

export class SupplyError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 400,
  ) {
    super(message)
    this.name = 'SupplyError'
  }
}

export class SupplyKeyRequiredError extends SupplyError {
  constructor(message = '尚未配置 AIPDD API Key：请先在「小世界 → 供需服务 → 设置」填写才能使用') {
    super(message, SUPPLY_KEY_REQUIRED, 428)
    this.name = 'SupplyKeyRequiredError'
  }
}

export class SupplyKeyInvalidError extends SupplyError {
  constructor(message = 'AIPDD API Key 无效或已过期，请重新填写') {
    super(message, SUPPLY_KEY_INVALID, 401)
    this.name = 'SupplyKeyInvalidError'
  }
}

export class SupplyPlatformError extends SupplyError {
  constructor(message: string, readonly detail?: string) {
    super(message, SUPPLY_PLATFORM_REJECTED, 502)
    this.name = 'SupplyPlatformError'
  }
}

export class SupplyUnavailableError extends SupplyError {
  constructor(message: string) {
    super(message, SUPPLY_UNAVAILABLE, 503)
    this.name = 'SupplyUnavailableError'
  }
}

/** 把任意失败收口成可展示的中文消息；平台原始错误最多保留 400 字。 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 800)
  return String(error).slice(0, 800)
}
