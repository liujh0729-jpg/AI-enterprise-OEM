/**
 * 飞书接入 Skill 文案（精简版）：只引导使用 feishu_* 工具，不整包注册 lark-cli 的 20+ 官方 skill。
 * 高亮身份、确认与 dry-run、扫码授权、凭据边界与结果裁剪。
 */
export const FEISHU_SKILL_NAME = 'awbotdsh-feishu'
export const FEISHU_SKILL_DESCRIPTION = 'AWBotDSH 飞书接入：用 feishu_* 工具读写飞书消息、文档、云空间、多维表格、日程、会议、邮箱、任务与画板，包含扫码授权与 CLI 状态查询'
export const FEISHU_SKILL_WHEN_TO_USE = '用户要发飞书消息、读写飞书云文档/多维表格/云空间、查看或创建日程、查会议纪要、收发飞书邮箱、管理飞书任务或画板，或要完成飞书接入配置与扫码授权时使用。'

export const FEISHU_SKILL_CONTENT = String.raw`# 飞书接入（lark-cli 封装）

本插件把官方 lark-cli 1.0.101 收敛成受控工具：先查状态，再选业务工具；凭据与授权都由本插件托管。

## 先看状态

1. \`feishu_status\`：确认 CLI 是否可用、AppID/AppSecret 是否已保存（不会返回密钥）、当前身份（user/bot）、scopes、待完成授权与审计条数。
2. 未配置：提示用户在飞书接入设置里填 AppID / AppSecret / brand（feishu 或 lark）。AppSecret 只存宿主凭据服务，不要向用户复述或写入任何文件。
3. 未授权：调用 \`feishu_status\` 看到 \`pendingAuth\` 或让用户走扫码授权（auth/start）。展示 \`verificationUrl\` 与二维码（\`qrDataUrl\` 为 PNG data URL），等用户确认扫码后再轮询（auth/poll）。二维码内容不要改写或编码。

## 工具分工

- \`feishu_status\`：配置、CLI、授权、设置、待授权、审计条数。
- \`feishu_im\`：send/reply/search/chats/history/download。
- \`feishu_docs\`：read/create/update/search。
- \`feishu_drive\`：search/upload/download/export/import/createFolder/permission/members。
- \`feishu_base\`：tables/table/fields/records/get/query/create/update/upsert/delete（写记录用 JSON）。
- \`feishu_calendar\`：agenda/create/update/freebusy/rsvp/search。
- \`feishu_meeting\`：active/history/detail/participants/notes/transcript/recording（只读）。
- \`feishu_mail\`：list/search/get/send/reply/draft（默认存草稿，send=true 才发送）。
- \`feishu_task\`：list/search/create/update/complete/reopen。
- \`feishu_whiteboard\`：get/export/update。
- \`feishu_cli\`：仅白名单 shortcut 兜底；不接受裸 api 路径、未知命令或 as/dry-run/format/yes/jq 保留参数。

## 身份与权限

- 默认身份由设置 \`defaultIdentity\` 决定（user 或 bot），单次调用可用 \`as\` 覆盖。文档、多维表格、日程、邮箱、会议通常需要 user 身份；应用机器人能力用 bot。
- 返回 \`missingScopes\` 时说明缺少的权限，引导重新授权并带上对应 scope / domains；不要伪造结果或换用未授权渠道。
- 业务域可在设置里启用/停用；被停用时返回 \`FEISHU_DOMAIN_DISABLED\`。

## 写操作与确认

- 所有写操作（发消息、建文档、上传/导入、写记录、改日程、改邮件/任务/画板等）默认需要用户确认：先调用 \`dryRun=true\` 让 CLI 预览请求并给用户看要点，用户明确同意后再传 \`confirm=true\`。
- 未确认直接调用写操作会返回 \`CONFIRMATION_REQUIRED\`，不要反复重试或绕过；按 hint 向用户确认。
- 高风险写操作（删除、移出协作者、结束会议、清空邮件等）由本插件在用户 confirm 后补 \`--yes\`；不要自行添加 \`--yes\`。
- 发送邮件优先存草稿；只有用户明确确认收件人和正文后才传 \`send=true\` 立即发送。

## 失败处理

- 工具错误返回 \`{ok:false, code, error, hint, missingScopes}\`：按 hint 行动；\`CLI_NOT_FOUND\` 先安装随包 CLI（cli/install），\`CLI_TIMEOUT\` 可稍后重试，网络错误检查代理后重试。
- 超长结果会返回 \`{truncated:true, note, preview}\`：缩小范围、减少 limit 或分页后再查，不要把截断内容当完整数据。
- 不确定文档/表格/会议的 ID 时，先用 search / list 动作定位，再执行读写。
`
