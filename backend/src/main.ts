import './config';
import { serve } from '@hono/node-server';
import { validateConfig } from './config';
import { createApp } from './http/app';
import { createServices } from './http/services';
import { RpaTaskScheduler } from './rpa/rpa-task.scheduler';
import { RpaChromeScheduleScheduler } from './rpa/rpa-chrome-schedule.scheduler';
import { BotHostScheduleScheduler } from './bot-host/bot-host-schedule.scheduler';
import { WorkbuddyPlanScheduler } from './workbuddy/workbuddy-plan.scheduler';
import { WorkbuddyCloudScheduler } from './workbuddy/workbuddy-cloud.scheduler';
import { ContentAgentScheduleScheduler } from './content/agent-schedule.scheduler';
import { OkrDailyScheduler } from './okr/okr.scheduler';
import { OnsiteScheduler } from './onsite/onsite.scheduler';
import { RentalScheduler } from './rental/rental.scheduler';
import { ParkBillingScheduler } from './park/park.scheduler';
import { BrandScheduler } from './brand-mall/brand.scheduler';
import { TakeoutScheduler } from './takeout/takeout.scheduler';
import { MpScheduler } from './marketplace/mp.scheduler';
import { CardShopScheduler } from './card-shop/card-shop.scheduler';
import { ApiPlazaScheduler } from './api-plaza/api-plaza.scheduler';
import { MediaTaskScheduler } from './model-plaza/media.scheduler';
import { KuaidiScheduler } from './kuaidi/kuaidi.scheduler';
import { CircleScheduler } from './circle/circle.scheduler';
import { ErrandScheduler } from './errand/errand.scheduler';
import { OaReminderScheduler } from './oa/oa.scheduler';
import { TencentQidianScheduler } from './tencent-qidian/tp.scheduler';
import { PointsDailyScheduler } from './points/points-daily.scheduler';
import { ModerationPollScheduler } from './moderation/moderation-poll.scheduler';
import { UsageRetentionScheduler } from './gaps/usage-retention.scheduler';
import { SubscriptionScheduler } from './gaps/subscription.scheduler';
import { ServiceMarketScheduler } from './service-market/service-market.scheduler';
import { WorkflowScheduler } from './workflow/workflow.scheduler';
import { TaskAssignmentScheduler } from './task-center/task-assignment.scheduler';

async function bootstrap() {
  validateConfig();
  const services = createServices();
  const rpaScheduler = new RpaTaskScheduler(services.rpaTaskService);
  // 浏览器代理计划任务：到点让本人某台在线设备跑一个目标（离线当轮跳过）
  const chromeScheduleScheduler = new RpaChromeScheduleScheduler(
    services.rpaChrome.schedule,
  );
  // Bot 主机：到点给本人某台主机下发一轮指令，并收口客户端没回话的超时指令。
  const botHostScheduler = new BotHostScheduleScheduler(services.botHost);
  const workbuddyScheduler = new WorkbuddyPlanScheduler(
    services.workbuddyPlanService,
  );
  // Workbuddy 企业云定时：到点按所属账号直接下发，错过不补跑、失败只留痕
  const workbuddyCloudScheduler = new WorkbuddyCloudScheduler(
    services.workbuddyCloudService,
  );
  const agentScheduler = new ContentAgentScheduleScheduler(
    services.contentAgentScheduleService,
  );
  const okrScheduler = new OkrDailyScheduler(services.okrMetrics);
  const oaScheduler = new OaReminderScheduler(services.oa);
  const tpScheduler = new TencentQidianScheduler(services.tencentQidian);
  const pointsScheduler = new PointsDailyScheduler(services.points.billing);
  // 账号套餐账期：到期转 14 天只读宽限、宽限结束回收席位
  const subscriptionScheduler = new SubscriptionScheduler(
    services.gaps.subscription,
  );
  // 积分商城：实物发货超期自动确认收货
  const serviceMarketScheduler = new ServiceMarketScheduler(
    services.serviceMarketService,
  );
  // 创意社区运行：轮询 Comfy Cloud 作业并把产物转存进本站 OSS（签名 URL 约 6 小时失效）
  const communityScheduler = services.community.scheduler;
  // 视频模版：按后台策略从 AIworkin 平台补充模版（上游接口未上线时只记 SKIPPED）
  const videoTemplateScheduler = services.videoTemplate.scheduler;
  // 内容生成任务：DB 唯一真值，定时捞 PENDING 起跑（画布 / 三个工作台 / 小工具共用）
  const contentJobPool = services.contentJob.pool;
  // 视频内容安全：送审是异步的，轮询结论写回数字资产台账
  const moderationScheduler = new ModerationPollScheduler(
    services.digitalAsset,
  );
  // 使用埋点：按后台留存天数定期清理过期事件
  const usageRetentionScheduler = new UsageRetentionScheduler(
    services.gaps.usage,
  );
  // AI 获客：监控源到点建批次、跟进到期发送、超时批次收口
  const acquisitionScheduler = services.acquisition.scheduler;
  // 企微 SCRM：群发到点、继承轮询、SOP 定时/逾期提醒、活码日切再平衡
  const scrmScheduler = services.scrm.scheduler;
  // 微信服务号：失败推送重试（绑定/关注/退订由回调即时处理，不需要周期任务）
  const wechatMpScheduler = services.wechatMp.scheduler;
  // 工作流：按图里的 trigger.schedule 节点定时起运行（外部 Webhook 触发不开放）
  const workflowScheduler = new WorkflowScheduler(services.workflow);
  // 机构待派超时落实（D4=A）：24 小时没人接的机构队列任务自动落到在职职员
  const taskAssignmentScheduler = new TaskAssignmentScheduler(
    services.taskRouter,
    services.taskCenter,
  );
  // GEO 独立站：每月 1 日出账、欠费宽限停服与复活、域名到期复检
  const geoSiteScheduler = services.geoSite.scheduler;
  // 建站工具启动账期：过渡期转首期、到期续扣、欠费超宽限停服与充值后复活
  const toolLaunchScheduler = services.toolLaunch.scheduler;
  // 上门服务：待支付订单也占档期，所以超时未付必须准时回收，否则档期会被僵尸单堆满
  const onsiteScheduler = new OnsiteScheduler(services.onsite.orders);
  // 租赁：超时未付款关单 + 企微事件外发
  const rentalScheduler = new RentalScheduler(
    services.rental.orders,
    services.rental.scrm,
  );
  const parkBillingScheduler = new ParkBillingScheduler(services.park.leases);
  // 电商小程序：下单即扣库存，超时未付必须回收；券票到期要翻状态，否则端上显示成可用
  const brandScheduler = new BrandScheduler(
    services.brand.orders,
    services.brand.coupons,
    services.brand.scrm,
  );
  // 外卖：独立数据域的订单回收与 SCRM 外发，不与商城调度混用
  const takeoutScheduler = new TakeoutScheduler(
    services.takeout.orders,
    services.takeout.scrm,
  );
  // 多店铺商城：企微事件外发箱（与品牌商城同端口，按商户记账）
  const mpScheduler = new MpScheduler(services.marketplace.scrm);
  // 卡密商城：下单即锁卡，超时未付必须关单并把卡密放回库存
  const cardShopScheduler = new CardShopScheduler(services.cardShop.orders);
  // API 广场：上游 pending/502 的调用要拿 task_id 核对，否则扣分与成本会一直悬着
  const apiPlazaScheduler = new ApiPlazaScheduler(services.apiPlaza.reconcile);
  // 模型广场：MediaKit/方舟异步任务收敛 + 可选火山账单自动对账
  const mediaScheduler = new MediaTaskScheduler(
    services.modelPlaza.media,
    services.modelPlaza.billing,
  );
  // 快递寄件：超时未付订单要关掉，否则「待支付」会一直占着用户的下单位
  const kuaidiScheduler = new KuaidiScheduler(services.kuaidi.orders);
  // 圈子社区：推荐位热度按时间衰减重算，避免老帖长期霸榜
  const circleScheduler = new CircleScheduler(services.circle.prisma);
  // 跑腿：超时未付关单 + 过期优惠券翻状态
  const errandScheduler = new ErrandScheduler(
    services.errand.prisma,
    services.errand.orders,
  );
  // 智慧分析：有启用订阅的账号按间隔重算热点（幂等，先清自动热点再重建）
  const insightScheduler = services.insight.scheduler;
  try {
    await services.prisma.$connect();
    // OSS 配置缓存：后台保存过则用库里的配置，否则回退 .env（URL 生成是同步调用）
    await services.ossSettings.load();
    await services.external.onModuleInit();
    rpaScheduler.onModuleInit();
    chromeScheduleScheduler.onModuleInit();
    botHostScheduler.onModuleInit();
    workbuddyScheduler.onModuleInit();
    workbuddyCloudScheduler.onModuleInit();
    agentScheduler.onModuleInit();
    okrScheduler.onModuleInit();
    oaScheduler.onModuleInit();
    tpScheduler.onModuleInit();
    pointsScheduler.onModuleInit();
    subscriptionScheduler.onModuleInit();
    serviceMarketScheduler.onModuleInit();
    moderationScheduler.onModuleInit();
    usageRetentionScheduler.onModuleInit();
    communityScheduler.onModuleInit();
    videoTemplateScheduler.onModuleInit();
    contentJobPool.onModuleInit();
    acquisitionScheduler.onModuleInit();
    scrmScheduler.onModuleInit();
    wechatMpScheduler.onModuleInit();
    workflowScheduler.onModuleInit();
    taskAssignmentScheduler.onModuleInit();
    geoSiteScheduler.onModuleInit();
    toolLaunchScheduler.onModuleInit();
    insightScheduler.onModuleInit();
    onsiteScheduler.onModuleInit();
    rentalScheduler.onModuleInit();
    parkBillingScheduler.onModuleInit();
    brandScheduler.onModuleInit();
    takeoutScheduler.onModuleInit();
    mpScheduler.onModuleInit();
    cardShopScheduler.onModuleInit();
    apiPlazaScheduler.onModuleInit();
    mediaScheduler.onModuleInit();
    kuaidiScheduler.onModuleInit();
    circleScheduler.onModuleInit();
    errandScheduler.onModuleInit();
  } catch (error) {
    rpaScheduler.onModuleDestroy();
    chromeScheduleScheduler.onModuleDestroy();
    botHostScheduler.onModuleDestroy();
    workbuddyScheduler.onModuleDestroy();
    workbuddyCloudScheduler.onModuleDestroy();
    agentScheduler.onModuleDestroy();
    okrScheduler.onModuleDestroy();
    oaScheduler.onModuleDestroy();
    tpScheduler.onModuleDestroy();
    pointsScheduler.onModuleDestroy();
    subscriptionScheduler.onModuleDestroy();
    serviceMarketScheduler.onModuleDestroy();
    moderationScheduler.onModuleDestroy();
    usageRetentionScheduler.onModuleDestroy();
    communityScheduler.onModuleDestroy();
    videoTemplateScheduler.onModuleDestroy();
    contentJobPool.onModuleDestroy();
    acquisitionScheduler.onModuleDestroy();
    scrmScheduler.onModuleDestroy();
    wechatMpScheduler.onModuleDestroy();
    workflowScheduler.onModuleDestroy();
    taskAssignmentScheduler.onModuleDestroy();
    geoSiteScheduler.onModuleDestroy();
    toolLaunchScheduler.onModuleDestroy();
    insightScheduler.onModuleDestroy();
    onsiteScheduler.onModuleDestroy();
    rentalScheduler.onModuleDestroy();
    parkBillingScheduler.onModuleDestroy();
    brandScheduler.onModuleDestroy();
    takeoutScheduler.onModuleDestroy();
    mpScheduler.onModuleDestroy();
    cardShopScheduler.onModuleDestroy();
    apiPlazaScheduler.onModuleDestroy();
    mediaScheduler.onModuleDestroy();
    kuaidiScheduler.onModuleDestroy();
    circleScheduler.onModuleDestroy();
    errandScheduler.onModuleDestroy();
    await services.prisma.$disconnect();
    throw error;
  }
  const app = createApp(services);
  const server = serve({
    fetch: app.fetch,
    port: Number(process.env.PORT || 1690),
    hostname: process.env.HOST || '127.0.0.1',
  });
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    rpaScheduler.onModuleDestroy();
    chromeScheduleScheduler.onModuleDestroy();
    botHostScheduler.onModuleDestroy();
    workbuddyScheduler.onModuleDestroy();
    workbuddyCloudScheduler.onModuleDestroy();
    agentScheduler.onModuleDestroy();
    okrScheduler.onModuleDestroy();
    oaScheduler.onModuleDestroy();
    tpScheduler.onModuleDestroy();
    pointsScheduler.onModuleDestroy();
    subscriptionScheduler.onModuleDestroy();
    serviceMarketScheduler.onModuleDestroy();
    moderationScheduler.onModuleDestroy();
    usageRetentionScheduler.onModuleDestroy();
    communityScheduler.onModuleDestroy();
    videoTemplateScheduler.onModuleDestroy();
    contentJobPool.onModuleDestroy();
    acquisitionScheduler.onModuleDestroy();
    scrmScheduler.onModuleDestroy();
    wechatMpScheduler.onModuleDestroy();
    workflowScheduler.onModuleDestroy();
    taskAssignmentScheduler.onModuleDestroy();
    geoSiteScheduler.onModuleDestroy();
    toolLaunchScheduler.onModuleDestroy();
    insightScheduler.onModuleDestroy();
    onsiteScheduler.onModuleDestroy();
    rentalScheduler.onModuleDestroy();
    parkBillingScheduler.onModuleDestroy();
    brandScheduler.onModuleDestroy();
    takeoutScheduler.onModuleDestroy();
    mpScheduler.onModuleDestroy();
    cardShopScheduler.onModuleDestroy();
    apiPlazaScheduler.onModuleDestroy();
    mediaScheduler.onModuleDestroy();
    kuaidiScheduler.onModuleDestroy();
    circleScheduler.onModuleDestroy();
    errandScheduler.onModuleDestroy();
    server.close(() => {
      void services.prisma.$disconnect().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 30_000).unref();
  };
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
}

void bootstrap().catch((error) => {
  console.error('Enterprise API 启动失败，请检查配置和数据库连接');
  console.error(error);
  process.exitCode = 1;
});
