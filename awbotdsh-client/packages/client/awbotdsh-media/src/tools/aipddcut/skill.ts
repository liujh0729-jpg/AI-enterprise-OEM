export const AIPDDCUT_SKILL_NAME = 'aipddcut'

export const AIPDDCUT_SKILL_DESCRIPTION = '纯本地的 AIPDDCut 剪辑：从主题和本机素材一键生成剪映/CapCut 草稿，管理草稿库与预设，内置精选模板做同款；不登录、不上传、不云渲染。'

export const AIPDDCUT_SKILL_CONTENT = String.raw`# AIPDDCut 本地剪辑

## 能做什么

把本机素材变成剪映专业版或 CapCut 可继续编辑的草稿。四条入口：

1. **一键做片**：主题 + 本机素材 + 可选精选模板 → 分镜方案 → 草稿 → 安装到编辑器。
2. **草稿库**：列出、查看、重命名、复制、删除、导入和重新安装本地草稿。
3. **预设库**：把一段成片结构（开场、字卡、卖点卡、片尾）存成可复用预设，再用占位符替换文案和素材。
4. **精细时间线**：逐条加片段、文字、字幕，调整时间、音量、速度、位置。

## 边界

1. 只处理本机绝对路径。用户给网址、云盘或平台链接时，说明本插件不访问网络，请先下载到本机。
2. 不登录账号，不上传素材，不调用云渲染、AI 生成、配音、ASR 或平台抓取。
3. 只生成草稿，不声称已经导出 MP4；最终导出由用户在剪映/CapCut 内完成。
4. 删除草稿或预设前必须得到用户明确确认。
5. 所有时间参数单位是毫秒；脚本里的 durationSec 是秒。

## 推荐流程：主题一键做片

1. 用户没有指定风格时，先 aipddcut_list_templates 看精选模板，按题材选一个 templateId。
2. 需要先给用户看方案时，调用 aipddcut_plan_video（brief、mediaPaths、templateId）。
3. 方案确认后调用 aipddcut_generate_draft，带上同样参数；它会规划、建项目、装配时间线、保存草稿并安装。可把已确认的 plan 传回去避免重复规划。
4. 没有本机素材也能做纯文字草稿；有素材时优先用 templateId 的节奏。
5. 结果里区分：项目已创建、草稿已保存、草稿已安装、尚未导出成片。

## 做同款与预设

- 做同款：用户说“按这个风格/这条视频做同款”时，先选最接近的精选模板，再把用户的主题和素材交给 aipddcut_generate_draft。
- 存预设：用户想复用某段结构时，用 aipddcut_create_preset 从项目时间段提取；文字变成 textN，图片/视频/音频变成 imageN/videoN/audioN。
- 用预设：先 aipddcut_inspect_preset 看占位符，再由用户提供新文案或素材路径，调用 aipddcut_apply_preset。轨道冲突时自动换轨；省略 projectId 会新建项目。
- 预设素材会复制进预设目录；替换素材必须是本机绝对路径。

## 草稿库

- aipddcut_list_drafts：看名称、画幅、时长、轨道/素材数、更新时间。
- aipddcut_inspect_draft：看单份草稿详情。
- aipddcut_rename_draft / aipddcut_duplicate_draft：改名或复制，用于保留原稿。
- aipddcut_install_library_draft：重新复制到剪映/CapCut 草稿目录。
- aipddcut_import_draft：把已有剪映/CapCut 草稿目录导入草稿库。
- aipddcut_delete_draft：只在用户明确要求时调用。

## 精细时间线

1. aipddcut_list_editors 看本机编辑器草稿目录；没有也可保存到普通目录。
2. aipddcut_create_project 建项目；默认剪映专业版，CapCut 用 profile=capcut_legacy。
3. 每个素材先 aipddcut_probe_media，确认时长和尺寸；读不出时长时让用户补 durationMs，并在 add_clip 用 mediaDurationMs 传素材总长。
4. aipddcut_add_clip 加素材；startMs 是时间线位置，durationMs 是片段长度，mediaDurationMs 是素材总长，不要混用。
5. aipddcut_add_text 或 aipddcut_import_subtitles 加标题和字幕。
6. aipddcut_inspect_project 核对顺序、时长、轨道和文字。
7. aipddcut_save_draft 保存；可传 install=true 安装到编辑器。
8. 告诉用户打开剪映/CapCut 继续调整并本地导出。

## 剪辑操作

- 裁掉素材开头：add_clip 的 trimStartMs。
- 裁短：durationMs 小于素材剩余长度。
- 切开：先保留原片段到切点，再用同一文件添加第二段并从切点 trimStartMs。
- 删除/修改：aipddcut_remove_item、aipddcut_update_clip、aipddcut_update_text。
- 画中画：第二个视频设置 startMs、scale、transformX、transformY；重叠自动换轨。
- 背景音乐与人声：分别添加音频，重叠自动换轨。

## 工具

- 主题成片：aipddcut_list_templates、aipddcut_plan_video、aipddcut_generate_draft。
- 草稿库：aipddcut_list_drafts、aipddcut_inspect_draft、aipddcut_rename_draft、aipddcut_duplicate_draft、aipddcut_delete_draft、aipddcut_install_library_draft、aipddcut_import_draft。
- 预设库：aipddcut_list_presets、aipddcut_inspect_preset、aipddcut_create_preset、aipddcut_apply_preset、aipddcut_rename_preset、aipddcut_delete_preset。
- 精细时间线：aipddcut_create_project、aipddcut_list_projects、aipddcut_inspect_project、aipddcut_probe_media、aipddcut_add_clip、aipddcut_add_text、aipddcut_import_subtitles、aipddcut_update_clip、aipddcut_update_text、aipddcut_remove_item、aipddcut_save_draft、aipddcut_list_editors、aipddcut_install_draft。
- 导出到其他剪辑软件：aipddcut_export_nle（format=premiere_xml / fcpxml / edl）。

## 结果口径

- 项目已创建/片段已添加：只表示本地项目状态。
- 草稿已保存：草稿目录已经写入磁盘。
- 草稿已安装：已复制到剪映/CapCut 草稿目录。
- 尚未导出成片：需要用户在剪映/CapCut 内导出。
`
