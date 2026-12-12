export const VECTCUT_SKILL_NAME = 'aipdd-vectcut'

export const VECTCUT_SKILL_DESCRIPTION = '纯本地的 AIPDD-VectCut 剪辑：读取本机视频、图片、音频和字幕，生成可继续编辑的剪映/CapCut 草稿；不登录、不上传、不云渲染。'

export const VECTCUT_SKILL_CONTENT = String.raw`# AIPDD-VectCut 本地剪辑

## 能做什么

用本机素材搭建视频时间线，并保存为剪映专业版或 CapCut 可打开的草稿。支持：
- 视频、图片、音频导入；时间线位置、裁剪起点、时长、音量、变速、缩放、位移、旋转。
- 标题和普通文字；颜色、字号、粗体、背景色、位置。
- SRT/VTT 字幕文件导入。
- 自动避让轨道：同一轨道时间重叠时自动放到下一条同类轨道。
- 保存草稿到指定目录，或复制到本机已安装的剪映/CapCut 草稿目录。

## 边界

1. 只处理本机绝对路径。用户给网址、云盘链接、平台视频链接时，先说明本插件不访问网络，请先把文件下载到本机。
2. 不登录任何账号，不上传素材，不调用云渲染、AI 生成、配音、ASR 或平台抓取。
3. 本插件只负责生成草稿，不声称已经导出 MP4。最终导出由用户在剪映/CapCut 内完成。
4. 不要删除或覆盖用户已有草稿，除非用户明确要求覆盖。
5. 所有时间参数单位是毫秒。

## 标准流程

1. 先用 vectcut_list_editors 看本机剪映/CapCut 草稿目录。没有检测到时仍可保存到普通目录，但要告诉用户需要安装并启动一次剪映/CapCut。
2. 用 vectcut_create_project 建项目。默认剪映专业版；CapCut 用 profile=capcut_legacy。
3. 每个素材先 vectcut_probe_media，确认真实时长和尺寸。若容器无法读时长，再让用户补充 durationMs，并在 add_clip 里用 mediaDurationMs 传入素材总时长。
4. 用 vectcut_add_clip 逐个加入素材。按口播/画面顺序设置 startMs；不传 startMs 表示接在同类素材最后。durationMs 是片段长度，mediaDurationMs 是素材总长度，两者不要混用。
5. 用 vectcut_add_text 或 vectcut_import_subtitles 加标题和字幕。
6. 用 vectcut_inspect_project 核对片段顺序、时长、轨道和文字。
7. 用 vectcut_save_draft 保存；确认有本机编辑器后可传 install=true 安装。若 installError 非空，原草稿仍已保存，按错误提示处理。
8. 告诉用户打开剪映/CapCut 的本地草稿，继续调整并本地导出。

## 剪辑操作

- 裁掉素材开头：add_clip 的 trimStartMs。
- 裁短：durationMs 小于素材剩余长度即可。
- 切开一段：保留原片段到切点，再用同一文件添加第二段，设置 trimStartMs 从切点开始。
- 去掉片段：vectcut_remove_item。
- 调整片段：vectcut_update_clip；调整文字：vectcut_update_text。
- 画中画/叠加：给第二个视频设置 startMs 和 scale、transformX、transformY；重叠时自动分配新视频轨道。
- 背景音乐与人声叠加：分别添加音频，重叠时自动分配新音频轨道。

## 工具

- vectcut_create_project：建本地项目。
- vectcut_list_projects：列本地项目。
- vectcut_inspect_project：看项目全部片段。
- vectcut_probe_media：读本机媒体时长/尺寸。
- vectcut_add_clip：加视频/图片/音频。
- vectcut_add_text：加文字。
- vectcut_import_subtitles：导入 SRT/VTT。
- vectcut_update_clip / vectcut_update_text：改片段。
- vectcut_remove_item：删片段。
- vectcut_save_draft：生成剪映/CapCut 草稿。
- vectcut_list_editors：查本机编辑器草稿目录。
- vectcut_install_draft：把已保存草稿复制到本机编辑器。

## 结果口径

汇报时区分：
- 项目已创建/片段已添加：只表示本地项目状态。
- 草稿已保存：草稿目录已经写入磁盘。
- 草稿已安装：已复制到剪映/CapCut 草稿目录。
- 尚未导出成片：需要用户在剪映/CapCut 内导出。
`
