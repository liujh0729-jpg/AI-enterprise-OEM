/** 模型广场的能力分类：文本 / 图片 / 视频 / 音频 / 向量 / 3D / 其他。 */

export type PlazaCategory =
  'text' | 'image' | 'video' | 'audio' | 'embedding' | 'threeD' | 'other';

export const PLAZA_CATEGORIES: PlazaCategory[] = [
  'text',
  'image',
  'video',
  'audio',
  'embedding',
  'threeD',
  'other',
];

export function isPlazaCategory(value: unknown): value is PlazaCategory {
  return (
    typeof value === 'string' &&
    PLAZA_CATEGORIES.includes(value as PlazaCategory)
  );
}

/** 是否为 3D 生成端点：/3d、/3d/*、/images/3d、/images/3d/*。 */
export function is3DEndpoint(endpoint: string): boolean {
  const path = String(endpoint || '')
    .trim()
    .toLowerCase();
  return (
    path === '/3d' ||
    path.startsWith('/3d/') ||
    path === '/images/3d' ||
    path.startsWith('/images/3d/')
  );
}

/** 按端点推导分类；管理员显式填写的合法分类优先。 */
export function categoryOf(
  endpoints: string[],
  explicit?: unknown,
): PlazaCategory {
  if (isPlazaCategory(explicit)) return explicit;
  const paths = endpoints.map((item) => item.toLowerCase());
  // 3D 端点必须排在 /images 之前：/images/3d 也以 /images 开头。
  if (paths.some(is3DEndpoint)) return 'threeD';
  if (paths.some((item) => item.startsWith('/images'))) return 'image';
  if (paths.some((item) => item.startsWith('/videos'))) return 'video';
  if (paths.some((item) => item.startsWith('/audio'))) return 'audio';
  if (paths.some((item) => item.startsWith('/embeddings'))) return 'embedding';
  if (paths.some((item) => item.startsWith('/chat'))) return 'text';
  if (paths.some((item) => item.startsWith('/systemone'))) return 'text';
  return 'other';
}
