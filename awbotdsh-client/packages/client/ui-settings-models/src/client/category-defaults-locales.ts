/**
 * Copy for the per-category model defaults editor. Its own namespace
 * (`settings.model-defaults`) because the editor is a self-contained footer
 * contribution, registered beside the Models section's dictionaries.
 */

/** English strings (the key-set source of truth for this pair). */
export const en = {
  title: 'Default model per category',
  intro: 'Pick the model each capability uses by default. Categories without a pick inherit the provider or deployment default.',
  empty: 'No models are available yet. Add a model provider above to pick a default.',
  other: 'Other',
  otherHint: 'Capabilities without their own default follow the text model.',
  current: 'Default: {model}',
  inherited: 'Inheriting',
  setDefault: 'Set as default',
  restore: 'Restore inheritance',
  saving: 'Saving…',
  saveFailed: 'The default could not be saved. Try again.',
  readOnly: 'The settings document is read-only in this deployment.',
  kindImage: 'Image',
  kindVideo: 'Video',
  kindAudio: 'Audio',
  kindMusic: 'Music',
  kindText: 'Text',
  kindVision: 'Vision understanding',
  kindRepair: 'Storyboard repair',
  kindEmbedding: 'Embedding',
  kindEnhance: 'Super resolution',
  kindThreeD: '3D model',
}

/** Chinese strings. */
export const zh: typeof en = {
  title: '各分类默认模型',
  intro: '为每个能力选择默认模型；未选择时继承提供商或部署默认。',
  empty: '暂无可用的模型。先在上方添加模型提供商，再选择默认。',
  other: '其它',
  otherHint: '没有单独默认的能力跟随文本模型。',
  current: '默认：{model}',
  inherited: '继承中',
  setDefault: '设为默认',
  restore: '恢复继承',
  saving: '保存中…',
  saveFailed: '默认模型未保存成功，请重试。',
  readOnly: '当前部署的设置文档为只读。',
  kindImage: '图片',
  kindVideo: '视频',
  kindAudio: '音频',
  kindMusic: '音乐',
  kindText: '文本',
  kindVision: '视觉理解',
  kindRepair: '分镜修复',
  kindEmbedding: '向量',
  kindEnhance: '超清',
  kindThreeD: '3D 模型',
}

/** Key-set type of the category-defaults dictionary. */
export type CategoryDefaultsKey = keyof typeof en
