export const MARKETING_SKILL_NAME = 'awbotdsh-marketing'
export const MARKETING_SKILL_DESCRIPTION = 'AWBotDSH 营销工具：GEO 可见度、营销技能库、出海导航、多平台内容分发、公众号内容创作与发送、达人建联（AIworkin）与 AI Google 潜客（SerpAPI）。'
export const MARKETING_SKILL_WHEN = '用户要做品牌 GEO 监测、营销内容生成、多平台分发、公众号文章创作/发送、达人建联或 Google 网页潜客挖掘时使用。潜客数据挖掘（P2P 共享数据）在智慧分析插件，不在本插件。'

export const MARKETING_SKILL_CONTENT = String.raw`# AWBotDSH 营销工具（Agent 入口）

这个插件把营销工作台与本地数据暴露为一组 Agent 工具；面板是同一套数据的视图。

## 边界

- 文本生成、评分、平台文案、潜客整理统一走宿主模型网关（ctx.llm）；插件不保存模型 Key。
- 达人建联走 AIworkin 建联资源接口，使用本机 AIPDD API Key（与供需服务共用）；AI Google 潜客走 SerpAPI，需要本机配置 SerpAPI Key。两者缺失时返回可行动提示，不用其它搜索通道伪造结果。
- 内容分发、触达均为**半自动**：插件生成文案并给出发布/联系入口，实际发布或发送由用户在自己的账号里确认；不要声称已经自动发布。
- 媒体接口（可选，按次计费）：客户端启用「接口能力」插件并配对平台后，可用小红书/抖音/微信公众号的真实数据——GEO 的 platform_voice 看品牌平台声量，达人建联的 kol_prospect 搜索账号（verify=true 再拉近期作品，每账号再计一次），分发记录的 refresh 按发布链接刷新阅读/点赞/评论。每次成功查询计一次，空结果同样计费；调用前说明费用，不要连续翻页，也不要声称覆盖未接入的平台。
- 所有数据保存在 $DSH_HOME/awbotdsh-ecosystem/marketing；AIworkin 与 SerpAPI 的请求只携带用户自己的凭据。

## 工具

1. marketing_geo：GEO 项目、问题、报告、立即采集、自动采集开关。
2. marketing_skill：列出/运行营销技能；运行结果进入内容资产。
3. marketing_distribute：内容台账、生成平台文案、回写发布结果与效果；refresh 按发布链接用媒体接口刷新小红书/抖音/公众号表现（按次计费）。
4. marketing_wechat：公众号 AI 创作、发送配置、草稿箱与发布；发布前必须由用户确认。
5. marketing_connections：AIworkin 达人建联资源搜索/筛选/联系方式/新增到达人库。
6. marketing_leads：达人库与 AI Google 潜客的保存/评分/触达话术/跟进；google_prospect 先用模型规划搜索词、再读网页正文并整理候选潜客；kol_prospect 用媒体接口搜索三平台真实账号（按次计费）；import 批量沉淀。
7. marketing_nav：出海导航分类与站点增删查、JSON 目录导入。

## 推荐流程

- GEO：先 marketing_geo(action=projects) 看项目；没有就 create_project；录入问题后 collect_now 或开启自动采集；用 report 读指标与缺口。
- 内容：marketing_skill 先 list 选技能，再 run；需要多平台时 marketing_distribute 创建台账并 generate，然后把用户引导到面板复制/打开发布页。
- 公众号：marketing_wechat(action=config) 配置 AppID/AppSecret/封面素材 → action=create 生成文章 → action=save 修改 → action=send 进草稿箱；只有用户明确要求时才 action=publish。
- 达人：marketing_connections(list) 搜索并筛选（营销达人/社群/个人/企业）→ action=contact 查看联系方式 → action=add 新增到达人库 → marketing_leads(score/outreach/followup)；需要平台真实账号时用 marketing_leads(action=kol_prospect) 取小红书/抖音/公众号账号，verify=true 可再拉账号近期作品核验活跃度（额外按次计费），先确认费用。
- GEO 平台声量：marketing_geo(action=platform_voice) 用品牌/产品词搜索三平台公开内容，返回发帖数、互动合计与高互动样本；这是公开内容统计，不等于销量或市场份额。
- 分发表现：用户发布并回写发布链接后，可 marketing_distribute(action=refresh) 刷新阅读/点赞/评论；没有发布链接或平台不在三平台内时如实说明。
- AI Google 潜客：marketing_leads(action=google_prospect) → 从 candidates 里挑选 → import(type=GOOGLE)。
- 渠道搜客：面板「AI 获客 → 导入线索」按「区域 → 类型 → 平台」选渠道并写提示词，提交后成为后台任务（acq/task/start），按渠道检索公开内容、读页并由模型按提示词整理候选；任务在「获客任务」卡片里显示进度，可取消，完成后一键导入线索库。

## 失败处理

- 没有可用的平台模型配置时，明确提示用户先在平台「模型服务 → 模型设置」配置豆包等渠道，再连接 AWBotDSH 并同步到「GEO → 模型绑定」，不要伪造文案或评分。
- 达人接口缺 AIPDD Key：提示到「通用设置 → API 聚合设置」绑定；AI Google 潜客缺 SerpAPI Key：提示到「营销工具 · 设置」填写 https://serpapi.com/ 的 API Key。
- 搜索无结果时如实说明，并建议放宽关键词或改用手工新增线索。
`
