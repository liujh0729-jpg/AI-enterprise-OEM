import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { httpRequest, TransportError } from '../http/transport';

/** 数字资产 / 媒体产物的单件上限：1GB（上传、直传签名、下载共用同一口径）。 */
export const MEDIA_DOWNLOAD_MAX_BYTES = 1024 * 1024 * 1024;

/** 通用媒体直链下载：只经统一传输层，供模型产物落本站 OSS 或旧资产迁移使用。 */
export async function downloadMediaBytes(
  url: string,
  maxBytes = MEDIA_DOWNLOAD_MAX_BYTES,
): Promise<Buffer> {
  let response;
  try {
    response = await httpRequest<Uint8Array>(url, {
      timeoutMs: 300_000,
      readAs: 'bytes',
      operation: 'content:downloadMedia',
      maxBytes,
    });
  } catch (error) {
    if (error instanceof TransportError) {
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        '下载生成结果失败：链接不可访问或超时',
      );
    }
    throw error;
  }
  if (!response.ok) {
    throw new BusinessException(
      ErrorCode.SERVICE_UNAVAILABLE,
      `下载生成结果失败（HTTP ${response.status}）`,
    );
  }
  if (!response.data.length) {
    throw new BusinessException(
      ErrorCode.SERVICE_UNAVAILABLE,
      '下载生成结果失败：内容为空',
    );
  }
  return Buffer.from(response.data);
}
