import type { AutomationTemplate } from './automation-types.js'
import type { AutomationStyle, TemplateCaptionStyle, TemplateTitleStyle } from './types.js'

export interface AipddCutTemplate {
  readonly id: string
  readonly name: string
  readonly tagline: string
  readonly description: string
  readonly category: string
  readonly aspect: string
  readonly style: AutomationStyle
  readonly targetDurationSec: number
  readonly accent: string
  readonly captionStyle: TemplateCaptionStyle
  readonly titleStyle: TemplateTitleStyle
  readonly structure: readonly string[]
  readonly tips: readonly string[]
  /** 高质量示例分镜 JSON（可选）：只示范结构与粒度，拼进规划提示词。 */
  readonly examplePlan?: string
  readonly placeholders: readonly string[]
  readonly exampleBrief: string
}

export const AIPDDCUT_TEMPLATES: readonly AipddCutTemplate[] = [
  {
    id: 'koubo-three-act',
    name: '口播三幕',
    tagline: '开场钩子 · 三点讲清 · 行动号召',
    description: '适合知识分享、产品讲解和门店介绍。模型按三幕结构写口播，画面上方压标题条，下方压高亮字幕。',
    category: '口播',
    aspect: '9:16',
    style: 'voiceover',
    targetDurationSec: 30,
    accent: '#E33E3E',
    captionStyle: 'yellow',
    titleStyle: 'band',
    structure: [
      '第 1 幕（约 15%）：一句钩子，直接说痛点或结果，不要自我介绍。',
      '第 2 幕（约 65%）：三点讲清，每点一段，口播短句连贯，字幕和口播一致。',
      '第 3 幕（约 20%）：行动号召，给一个具体下一步。',
    ],
    tips: ['每段 2-6 秒', '字幕每段不超过 16 字', '价格、优惠只写用户提供的事实'],
    examplePlan: JSON.stringify({
      title: '通勤浓缩咖啡三招',
      segments: [
        { narration: '早上只有五分钟？三招让你背着包也喝上现磨。', caption: '5 分钟喝上现磨', durationSec: 4, visualHint: '咖啡杯特写，手提出门', emphasis: [0, 6], transition: { type: 'dissolve', durationSec: 0.5 } },
        { narration: '第一招，前一晚把豆磨好装进密封罐，早上直接倒。', caption: '豆子前晚磨好', durationSec: 6, visualHint: '磨豆与密封罐', emphasis: [3], keyframes: [{ atMs: 0, scale: 1 }, { atMs: 6000, scale: 1.15 }] },
        { narration: '第二招，用预热杯，水温稳了风味才不苦。', caption: '杯子先预热', durationSec: 6, visualHint: '热水冲杯冒热气' },
        { narration: '第三招，按压慢一点，十秒压到底，油脂更厚。', caption: '十秒慢慢压', durationSec: 6, visualHint: '压杆下压特写', transition: { type: 'fade', durationSec: 0.4 } },
        { narration: '三招记住，明天早上就试；想学更多点个关注。', caption: '明天早上就试', durationSec: 4, visualHint: '成品咖啡与字幕条' },
      ],
    }),
    placeholders: ['主题', '目标人群', '核心卖点', '行动号召'],
    exampleBrief: '用 30 秒讲清这款保温杯的三大卖点：24 小时保温、单手开盖、不烫嘴。面向通勤上班族，最后引导点击下方链接。',
  },
  {
    id: 'product-five-shot',
    name: '商品五镜头',
    tagline: '主图 · 细节 · 场景 · 卖点字卡 · 引导',
    description: '适合电商和本地生活。把商品图拆成五个镜头，每镜一个卖点，字幕用商品图配色。',
    category: '带货',
    aspect: '9:16',
    style: 'montage',
    targetDurationSec: 25,
    accent: '#1F6FEB',
    captionStyle: 'boxed',
    titleStyle: 'band',
    structure: [
      '镜头 1（约 3 秒）：商品主图 + 一句话卖点标题。',
      '镜头 2-3（各约 4 秒）：细节特写和真实使用场景，各配一句卖点。',
      '镜头 4（约 6 秒）：三点卖点字卡，节奏加快。',
      '镜头 5（约 5 秒）：价格或权益 + 明确行动号召。',
    ],
    tips: ['一张图可重复使用，但每段文案必须不同', '不要虚构原价、库存和疗效', '字幕不超过 14 字'],
    examplePlan: JSON.stringify({
      title: '便携榨汁杯五镜',
      segments: [
        { narration: '出门也能喝鲜榨，这个杯子装得下你的早餐。', caption: '出门鲜榨一杯', durationSec: 3, visualHint: '商品主图居中' },
        { narration: '六叶刀头，草莓整颗丢进去十秒就细。', caption: '六叶刀头十秒细', durationSec: 4, visualHint: '刀头细节特写' },
        { narration: '办公室、健身房、露营地，拧紧盖子随手带走。', caption: '随手带走不洒', durationSec: 4, visualHint: '三种场景快切' },
        { narration: '450 毫升刚好一杯，Type-C 充电，拆开就洗。', caption: '450ml 拆洗方便', durationSec: 6, visualHint: '容量与清洗字卡' },
        { narration: '今天下单还有清洗刷，点下方链接带走。', caption: '下单送清洗刷', durationSec: 5, visualHint: '价格权益与 CTA' },
      ],
    }),
    placeholders: ['商品名', '卖点', '使用场景', '价格权益'],
    exampleBrief: '为一款便携榨汁杯做 25 秒带货视频：450ml、Type-C 充电、六叶刀头、可拆洗。卖点讲清便携和清洗，最后引导下单。',
  },
  {
    id: 'store-tuangou',
    name: '门店团购引流',
    tagline: '门店图 · 优惠钩子 · 到店理由 · 引导',
    description: '适合餐厅、美业、休闲娱乐。用门店或菜品图做场景，字幕突出价格和到店理由。',
    category: '本地生活',
    aspect: '9:16',
    style: 'voiceover',
    targetDurationSec: 15,
    accent: '#D9480F',
    captionStyle: 'yellow',
    titleStyle: 'band',
    structure: [
      '开头（约 2 秒）：直接报优惠或到店理由，首帧就是门店/菜品。',
      '中段（约 9 秒）：套餐内容、适用人数、使用规则，按用户给的事实写。',
      '结尾（约 4 秒）：行动号召，提示团购入口或到店方式。',
    ],
    tips: ['价格、抵扣额、适用范围只能来自用户输入', '未提供的规则加一句“以活动详情为准”', '语速快、句子短'],
    placeholders: ['门店', '优惠', '套餐内容', '使用规则'],
    exampleBrief: '一家韩式烤肉店做 15 秒引流视频：99 元双人套餐，含烤肉拼盘、年糕和两杯饮料，限堂食，周末通用。',
  },
  {
    id: 'photo-story',
    name: '图文种草',
    tagline: '多图叙事 · 轻字幕 · 生活感',
    description: '适合小红书风格图文成片。用多张图片按叙事顺序排成时间线，字幕轻量、留白多。',
    category: '种草',
    aspect: '3:4',
    style: 'storyboard',
    targetDurationSec: 20,
    accent: '#7048E8',
    captionStyle: 'white',
    titleStyle: 'big',
    structure: [
      '开头：最有吸引力的一张图 + 一句主题。',
      '主体：按“起因-体验-结果”顺序每张图讲一句。',
      '结尾：总结感受，不强行带货。',
    ],
    tips: ['每段 2-4 秒', '字幕像笔记标题，不喊口号', '没有图片时用文字卡，不要编造画面'],
    placeholders: ['主题', '体验', '结论'],
    exampleBrief: '把周末 citywalk 的 6 张照片做成 20 秒图文视频，主题是“一个人逛老街也可以很治愈”，文案轻一点。',
  },
  {
    id: 'knowledge-card',
    name: '知识科普卡点',
    tagline: '一问一答 · 字卡节奏 · 清楚易懂',
    description: '适合科普、教程和避坑。用问题开场，每段一个知识点，字卡居中，方便暂停阅读。',
    category: '知识',
    aspect: '9:16',
    style: 'storyboard',
    targetDurationSec: 40,
    accent: '#0B7285',
    captionStyle: 'boxed',
    titleStyle: 'minimal',
    structure: [
      '开头（约 3 秒）：抛出一个具体问题。',
      '主体（约 30 秒）：4-6 个知识点，每个一段，先结论后解释。',
      '结尾（约 5 秒）：一句话总结或提醒。',
    ],
    tips: ['每个知识点只讲一件事', '术语先给白话解释', '不确定的结论不要写死'],
    placeholders: ['问题', '知识点', '结论'],
    exampleBrief: '做一条 40 秒科普：为什么手机充电到 80% 更耐用？讲清锂电池循环、发热和日常充电习惯，最后给三条建议。',
  },
  {
    id: 'montage-beat',
    name: '素材卡点混剪',
    tagline: '素材优先 · 短句字幕 · 节奏明快',
    description: '适合旅行、活动和产品混剪。先把用户素材排成节奏，再补短字幕，不强行讲故事。',
    category: '混剪',
    aspect: '9:16',
    style: 'montage',
    targetDurationSec: 15,
    accent: '#2B8A3E',
    captionStyle: 'yellow',
    titleStyle: 'minimal',
    structure: [
      '每 1.5-3 秒切一个素材，首段用最有冲击力的画面。',
      '字幕只写关键词或短句，不写长旁白。',
      '结尾留一个完整画面，方便循环。',
    ],
    tips: ['素材顺序按景别和动作变化排', '没有素材时改为纯文字卡点', '不要给素材编造不存在的内容'],
    placeholders: ['主题', '关键词'],
    exampleBrief: '把 8 段旅行视频混剪成 15 秒卡点视频，主题是“海边的一天”，字幕只写地点和关键词。',
  },
  {
    id: 'drama-suspense-trailer',
    name: '剧情悬念预告',
    tagline: '冲突开场 · 反转递进 · 留钩子',
    description: '适合剧情号和短剧预告。第一镜直接抛冲突，中间推进人物关系，结尾停在未解的问题上，引导接着看正片。',
    category: '剧情',
    aspect: '9:16',
    style: 'montage',
    targetDurationSec: 20,
    accent: '#C92A2A',
    captionStyle: 'boxed',
    titleStyle: 'big',
    structure: [
      '镜头 1（约 3 秒）：直接抛冲突或反转，首帧用最有表情的近景。',
      '镜头 2-4（各约 3 秒）：交代人物关系和矛盾点，每镜一句台词。',
      '镜头 5（约 2 秒）：一个关键反转或提问，画面停半秒。',
      '镜头 6（约 3 秒）：留悬念，提示正片在合集或主页。',
    ],
    tips: ['台词短、情绪强，不写旁白解说', '不剧透结局，只给一个未解的钩子', '每镜都有信息增量，避免重复画面'],
    examplePlan: JSON.stringify({
      title: '她发现了那个电话',
      segments: [
        { narration: '晚饭桌上，他把辞职信压在碗底。', caption: '碗底的信', durationSec: 3, visualHint: '近景，手压信封' },
        { narration: '她笑着说恭喜，眼睛却没离开他的手机。', caption: '笑着，却盯着手机', durationSec: 3, visualHint: '女主面部特写' },
        { narration: '半夜，手机亮了：一个陌生号码，第三次来电。', caption: '第三次来电', durationSec: 3, visualHint: '手机屏幕亮起' },
        { narration: '他躲进阳台，压低声音说“再给我一周”。', caption: '再给我一周', durationSec: 3, visualHint: '阳台背影，压低声音' },
        { narration: '她翻开他的旧账本，最后一页写着她母亲的名字。', caption: '她母亲的名字', durationSec: 3, visualHint: '账本翻页特写' },
        { narration: '他究竟瞒了她什么？正片在合集里。', caption: '正片在合集', durationSec: 3, visualHint: '定帧 + 悬念字幕' },
      ],
    }),
    placeholders: ['人物关系', '冲突点', '悬念'],
    exampleBrief: '为一部都市情感短剧做 20 秒预告：女主发现丈夫瞒着她辞职创业，冲突在晚饭桌上爆发，结尾停在丈夫接起一个陌生电话。',
  },
  {
    id: 'review-compare',
    name: '测评对比',
    tagline: '并列对比 · 实测结论 · 选购建议',
    description: '适合数码、家电和工具类测评。同条件并列对比两款产品，逐项给结论，最后说明各自适合谁。',
    category: '测评',
    aspect: '9:16',
    style: 'voiceover',
    targetDurationSec: 40,
    accent: '#1864AB',
    captionStyle: 'white',
    titleStyle: 'band',
    structure: [
      '开头（约 3 秒）：一句话说明测评对象和结论方向。',
      '第 2 段（约 10 秒）：并排展示两款的关键参数，只讲可见差异。',
      '第 3 段（约 15 秒）：按同一组测试条件逐项对比，每项给一个结论。',
      '第 4 段（约 7 秒）：说明各自适合谁，给一个明确建议。',
    ],
    tips: ['对比条件保持一致，不挑有利的单项', '结论只基于用户提供的实测事实', '不写“最好”“第一”这类绝对化说法'],
    placeholders: ['测评对象', '对比项', '实测结论', '选购建议'],
    exampleBrief: '测评两款 200 元价位的降噪耳机：续航、通话降噪、佩戴舒适度三项对比，条件是每天通勤 4 小时用一周，最后按需求分别给建议。',
  },
  {
    id: 'tutorial-steps',
    name: '教程步骤',
    tagline: '目标前置 · 分步演示 · 结果复盘',
    description: '适合软件操作、手工和家电使用教程。先给成品结果，再一步一镜讲清操作，结尾提醒易错点。',
    category: '教程',
    aspect: '9:16',
    style: 'storyboard',
    targetDurationSec: 45,
    accent: '#087F5B',
    captionStyle: 'boxed',
    titleStyle: 'minimal',
    structure: [
      '开头（约 3 秒）：先给出完成后的结果。',
      '第 2-5 段（各约 8 秒）：每步一个操作，字幕写动作和关键参数。',
      '第 6 段（约 6 秒）：回看成品，提醒容易出错的环节。',
    ],
    tips: ['每步只做一件事，字幕写清点击或输入什么', '步骤顺序按实际操作，不跳步', '关键参数用数字，不写“少量”“适量”'],
    placeholders: ['目标', '步骤', '易错点'],
    exampleBrief: '用 45 秒演示把手机照片批量导出成 1080P 视频：先展示成品，再分四步讲选择、参数设置、导出和检查，最后提醒横竖屏比例。',
  },
  {
    id: 'hiring-voiceover',
    name: '招聘口播',
    tagline: '岗位一句话 · 要求讲清 · 联系方式',
    description: '适合门店和中小团队直招。开口就讲清岗位和地点，中段讲职责、要求和待遇，结尾给应聘方式。',
    category: '招聘',
    aspect: '9:16',
    style: 'voiceover',
    targetDurationSec: 30,
    accent: '#5F3DC4',
    captionStyle: 'yellow',
    titleStyle: 'band',
    structure: [
      '开头（约 3 秒）：一句话说清岗位和地点。',
      '中段（约 18 秒）：三件事——做什么、要求什么、给什么。',
      '结尾（约 9 秒）：应聘方式和截止时间。',
    ],
    tips: ['薪资、福利只能写用户给出的内容', '要求写硬性条件，不写“有激情”这类空话', '给一个明确联系方式或投递入口'],
    placeholders: ['岗位', '城市', '职责要求', '联系方式'],
    exampleBrief: '为一家社区咖啡店招全职咖啡师：工作内容是出品和日常清洁，要求一年以上经验，薪资和排班按门店实际写，结尾给店长微信和面试时间。',
  },
  {
    id: 'festival-promo',
    name: '节日营销',
    tagline: '节日氛围 · 权益组合 · 限时提醒',
    description: '适合节日节点做门店或电商活动。氛围画面开场，逐个讲清权益，最后压时间和参与方式。',
    category: '营销',
    aspect: '9:16',
    style: 'montage',
    targetDurationSec: 20,
    accent: '#E67700',
    captionStyle: 'yellow',
    titleStyle: 'big',
    structure: [
      '镜头 1（约 2 秒）：节日氛围画面 + 活动主题。',
      '镜头 2-4（各约 4 秒）：主推商品或套餐，每镜一个权益点。',
      '镜头 5（约 3 秒）：时间、门槛和参与方式。',
      '镜头 6（约 3 秒）：行动号召，提醒截止时间。',
    ],
    tips: ['活动时间、门槛、库存只能来自用户输入', '不夸大折扣力度，不写“史上最低”', '价格和日期单独一行，方便一眼看清'],
    placeholders: ['节日', '活动主题', '主推商品', '活动时间'],
    exampleBrief: '为中秋做 20 秒门店活动视频：月饼礼盒买二送一，9 月 20 日至 28 日到店自提可用，首帧是门店和礼盒，最后提醒截止日期。',
  },
  {
    id: 'podcast-clip',
    name: '播客访谈切片',
    tagline: '观点开场 · 原声片段 · 结论收束',
    description: '适合播客和访谈切片。直接用信息量最大的一句原话开场，保留原声，字幕只补关键词，结尾引流完整节目。',
    category: '访谈',
    aspect: '1:1',
    style: 'voiceover',
    targetDurationSec: 35,
    accent: '#A61E4D',
    captionStyle: 'white',
    titleStyle: 'minimal',
    structure: [
      '开头（约 3 秒）：直接放最有信息量的一句原话。',
      '主体（约 24 秒）：按观点推进，保留原声，字幕补关键词。',
      '结尾（约 8 秒）：一句话结论 + 完整节目入口。',
    ],
    tips: ['切片只讲一个观点，不铺陈背景', '保留口语，不逐字改写嘉宾原话', '字幕每段不超过 16 字'],
    placeholders: ['节目主题', '嘉宾', '核心观点'],
    exampleBrief: '把一期 60 分钟播客剪成 35 秒切片：嘉宾讲远程团队最怕信息不同步，保留三段原声，结尾引导收听完整节目。',
  },
]

/**
 * 一键自动化的内置预设。
 * 每个模板固定镜头数、时长、风格和建议素材类型，选模板即可得到结构一致的草稿。
 */
export const AUTOMATION_TEMPLATES: readonly AutomationTemplate[] = [
  {
    id: 'ad-30s',
    name: '广告 30 秒',
    tagline: '3 秒抓眼 · 卖点快切 · 行动号召',
    description: '适合信息流广告和电商投放。8 个短镜头快节奏推进，字幕短、重点前置，最后一句明确引导。',
    shotCount: 8,
    targetDurationSec: 30,
    style: 'montage',
    aspect: '9:16',
    mediaKinds: ['video', 'image'],
    mediaHint: '本机产品视频或商品图各 3-8 张，首帧用最有冲击力的画面',
    accent: '#E33E3E',
    captionStyle: 'yellow',
    titleStyle: 'band',
    structure: [
      '镜头 1（约 3 秒）：钩子，直接抛结果或痛点，首帧就是产品。',
      '镜头 2-5（各约 3 秒）：一个镜头一个卖点，字幕不超过 12 字。',
      '镜头 6-7（各约 4 秒）：使用场景或对比，节奏加快。',
      '镜头 8（约 4 秒）：价格权益 + 明确行动号召。',
    ],
    tips: ['每段 2-5 秒，总长控制在 30 秒左右', '不要虚构原价、库存和功效', '字幕短句可读，不用长旁白'],
  },
  {
    id: 'product-oral',
    name: '产品口播',
    tagline: '一人讲解 · 三点卖点 · 自然收尾',
    description: '适合门店介绍和知识型产品讲解。5 段口播配产品图，先讲清是什么，再讲三点卖点，最后给下一步。',
    shotCount: 5,
    targetDurationSec: 45,
    style: 'voiceover',
    aspect: '9:16',
    mediaKinds: ['image', 'video'],
    mediaHint: '产品主图、细节图和真实使用场景各 1-3 张；可加一段口播音频',
    accent: '#1F6FEB',
    captionStyle: 'white',
    titleStyle: 'minimal',
    structure: [
      '第 1 段（约 8 秒）：一句话说清产品是什么、给谁用。',
      '第 2-4 段（各约 10 秒）：三点卖点，每段一个，口播与字幕一致。',
      '第 5 段（约 7 秒）：总结 + 一个具体行动号召。',
    ],
    tips: ['每段 6-15 秒，口播句子可直接朗读', '卖点只写用户提供的事实', '字幕每段不超过 18 字'],
  },
  {
    id: 'drama-teaser',
    name: '短剧预告',
    tagline: '冲突开场 · 悬念推进 · 留钩子',
    description: '适合短剧和剧情号预告。7 个镜头堆冲突与悬念，结尾留一个未解的钩子，引导用户看正片。',
    shotCount: 7,
    targetDurationSec: 20,
    style: 'montage',
    aspect: '9:16',
    mediaKinds: ['video', 'image'],
    mediaHint: '剧情片段或剧照 4-10 张，优先选有冲突和表情的近景',
    accent: '#D9480F',
    captionStyle: 'boxed',
    titleStyle: 'big',
    structure: [
      '镜头 1（约 3 秒）：直接抛冲突或反转台词。',
      '镜头 2-5（各约 3 秒）：人物关系与矛盾升级，镜头间留悬念。',
      '镜头 6（约 2 秒）：一个关键转折或提问。',
      '镜头 7（约 3 秒）：留钩子，提示正片在哪里看。',
    ],
    tips: ['总长 20 秒左右，每个镜头都有信息增量', '台词短、情绪强，不写旁白解说', '不要剧透结局'],
  },
  {
    id: 'image-mix',
    name: '图文混剪',
    tagline: '多图叙事 · 轻字幕 · 留白',
    description: '适合图文号和小红书风格。10 张图片按叙事顺序排成时间线，字幕像笔记标题，留白多、节奏慢。',
    shotCount: 10,
    targetDurationSec: 20,
    style: 'storyboard',
    aspect: '3:4',
    mediaKinds: ['image'],
    mediaHint: '本机图片 6-12 张，按起因-体验-结果的顺序上传',
    accent: '#7048E8',
    captionStyle: 'white',
    titleStyle: 'minimal',
    structure: [
      '第 1 张（约 2 秒）：最有吸引力的一张图 + 一句主题。',
      '第 2-8 张（各约 2 秒）：按叙事顺序每张讲一句，字幕短。',
      '第 9-10 张（各约 2 秒）：总结感受，不强行带货。',
    ],
    tips: ['每段 1.5-3 秒，字幕像笔记标题', '没有图片时用文字卡，不要编造画面', '整体色调统一，留白多'],
  },
]

/** 精选模板映射成同一套自动化模板结构，保持两条模板体系都能用。 */
export function fromFeaturedTemplate(template: AipddCutTemplate): AutomationTemplate {
  return {
    id: template.id,
    name: template.name,
    tagline: template.tagline,
    description: template.description,
    shotCount: template.structure.length,
    targetDurationSec: template.targetDurationSec,
    style: template.style,
    aspect: template.aspect,
    mediaKinds: ['image', 'video', 'audio'],
    mediaHint: '按模板结构使用本机图片/视频素材，无素材时生成纯文字草稿',
    accent: template.accent,
    captionStyle: template.captionStyle,
    titleStyle: template.titleStyle,
    structure: template.structure,
    tips: template.tips,
    ...(template.examplePlan === undefined ? {} : { examplePlan: template.examplePlan }),
  }
}

/**
 * 模板的唯一索引：内置自动化模板在前，精选模板随后。
 * 两组共存于同一个目录，查询、列举与错误提示都只读这张表。
 */
const TEMPLATE_INDEX: ReadonlyMap<string, AutomationTemplate> = new Map([
  ...AUTOMATION_TEMPLATES.map(template => [template.id, template] as const),
  ...AIPDDCUT_TEMPLATES.map(template => [template.id, fromFeaturedTemplate(template)] as const),
])

/**
 * 解析模板 id（内置自动化模板或精选模板）。
 * @param id - 模板 id；空字符串返回 undefined。
 */
export function templateById(id: string): AutomationTemplate | undefined {
  const key = id.trim()
  return key === '' ? undefined : TEMPLATE_INDEX.get(key)
}

/** 所有可用模板 id（内置 + 精选），用于错误提示。 */
export function automationTemplateIds(): string[] {
  return [...TEMPLATE_INDEX.keys()]
}

/** 内置自动化模板的只读列表副本，供服务端/工具列举。 */
export function listAutomationTemplates(): AutomationTemplate[] {
  return [...AUTOMATION_TEMPLATES]
}

export interface TemplateSummary {
  readonly id: string
  readonly name: string
  readonly tagline: string
  readonly description: string
  readonly category: string
  readonly aspect: string
  readonly style: AutomationStyle
  readonly targetDurationSec: number
  readonly accent: string
  readonly structure: readonly string[]
  readonly tips: readonly string[]
  readonly placeholders: readonly string[]
  readonly exampleBrief: string
  /** 模板来源：精选模板固定为 'featured'，与用户自建模板（'custom'）区分。 */
  readonly source: 'featured'
}

export function listTemplates(): TemplateSummary[] {
  return AIPDDCUT_TEMPLATES.map(template => ({
    id: template.id,
    name: template.name,
    tagline: template.tagline,
    description: template.description,
    category: template.category,
    aspect: template.aspect,
    style: template.style,
    targetDurationSec: template.targetDurationSec,
    accent: template.accent,
    structure: template.structure,
    tips: template.tips,
    placeholders: template.placeholders,
    exampleBrief: template.exampleBrief,
    source: 'featured',
  }))
}

/** Extra instructions appended to the planning prompt for a template. */
export function templateGuidance(template: AipddCutTemplate): string[] {
  return [
    `模板：${template.name}（${template.tagline}）。`,
    '结构要求：',
    ...template.structure.map(line => `- ${line}`),
    '画面与字幕：',
    ...template.tips.map(line => `- ${line}`),
  ]
}

const FEATURED_IDS: ReadonlySet<string> = new Set(AIPDDCUT_TEMPLATES.map(template => template.id))

/**
 * 精选模板的案例短片相对路径（包内 assets/template-previews/<id>.mp4）。
 * 只认精选模板 id；自建模板与未知 id 返回 null。
 */
export function featuredTemplatePreviewRelative(id: string): string | null {
  const key = (id || '').trim()
  return FEATURED_IDS.has(key) ? `assets/template-previews/${key}.mp4` : null
}
