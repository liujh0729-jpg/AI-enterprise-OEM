import { Context } from 'hono';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { createRoute } from '@hono/zod-openapi';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { endpoints, z } from '@enterprise/contracts';
import type { CurrentUser } from '../auth/current-user';
import type { Services } from './services';
import type { ApiEnv } from './types';
import { serializeResponse } from './response';
import { ok } from '../common/api';
import { streamSSE } from 'hono/streaming';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { withoutRequestAbort } from '../common/request-context';
import { upstreamTokenOrNull } from '../common/upstream-token';
import { toCsv } from '../crm/crm.helpers';
import type { GenerateSkillInput } from '../content/skill-generator.service';
import { mimeOf } from '../content/aipdd-asset.client';
import { registerAiCodeRoutes } from '../ai-code/ai-code.routes';

/** SSE 保活间隔：必须小于反向代理的空闲超时（Next dev 30 秒 / Nginx 60 秒）。 */
const SSE_HEARTBEAT_MS = 10_000;

const errorResponse = {
  description: 'Request rejected',
  content: {
    'application/json': {
      schema: z.object({
        code: z.number(),
        message: z.string(),
        data: z.unknown(),
      }),
    },
  },
};

type Input = {
  user: CurrentUser;
  param: Record<string, string>;
  query: Record<string, unknown>;
  json: Record<string, unknown>;
  token: string;
  /** 条款留痕 / 埋点需要；由请求头取，缺省空串。 */
  ip: string;
  userAgent: string;
  /** 需要写响应头 / Cookie 的端点（如代理商切换签发会话）才用。 */
  context: Context<ApiEnv>;
};

type Handler = (input: Input) => Promise<unknown>;

type RouteInputs = {
  param: Record<string, string>;
  query: Record<string, unknown>;
  json: Record<string, unknown>;
};

/**
 * 动态注册时按 operationId 索引端点定义。endpoints 是数百条端点组成的联合类型，
 * 直接索引会超出 TS 的比较复杂度上限；这里按 OpenAPI 路由所需的最小形状取一个视图，
 * 校验与匹配行为仍由 createRoute 的 zod schema 在运行期完成。
 */
type EndpointDef = {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  params: z.ZodObject<z.ZodRawShape>;
  query: z.ZodObject<z.ZodRawShape>;
  body: z.ZodTypeAny;
  response: z.ZodTypeAny;
};

const endpointDefs = endpoints as unknown as Record<string, EndpointDef>;

/**
 * 自动化路由由端点契约在循环里动态注册，`req.valid` 的静态 input 类型不可见；
 * 校验本身仍由 createRoute 的 zod schema 在运行期完成，这里只补类型形状。
 */
function validated<K extends keyof RouteInputs>(
  context: Context<ApiEnv>,
  target: K,
): RouteInputs[K] {
  const valid = context.req.valid.bind(context.req) as (
    key: K,
  ) => RouteInputs[K];
  return valid(target);
}

/**
 * 契约层已由 createRoute 的 zod schema 校验过 query / body；
 * 动态注册拿不到逐端点的静态类型，这里把校验后的记录收窄到处理器声明的形状，
 * 与 validated 同属一处类型补充，避免散落的强制断言。
 */
function readValidated<T>(value: Record<string, unknown>): T {
  return value as T;
}

/**
 * 需要 AIPDD 上游凭证（用户绑定的 API Key）的端点白名单：只有这些 handler 会读取 input.token。
 * 其余端点（平台管理、本地数据增删改查等）不解析上游 Key——未绑定 Key 的账号不应被 403 拦住，
 * 例如「活码监管」只查本地库，平台管理员本来就不需要绑定 AIPDD Key。
 * 新增读取 i.token 的 handler 时必须登记到这里，否则会拿到空 token。
 */
const UPSTREAM_TOKEN_OPERATIONS = new Set<string>([
  // 营销工具：RPA / Workbuddy / 潜客挖掘 / 大数据
  'Rpa_generateScript',
  'Rpa_llm',
  'Rpa_saveLlm',
  'Rpa_llmModels',
  'Rpa_paramsChat',
  'OpenApi_rpaGenerateScript',
  'Workbuddy_setting',
  'Workbuddy_saveSetting',
  'Workbuddy_models',
  'Workbuddy_clarify',
  'Lead_settings',
  'Lead_saveSettings',
  'Lead_removeSerperKey',
  'Lead_models',
  'Lead_chat',
  'Lead_createTask',
  'Lead_startTask',
  // 跨境电商商品页优化：规划与出图都要经模型网关取用户绑定的上游凭证
  'EcomPdp_plan',
  'EcomPdp_generate',
  // 国内电商商品页优化：同样要经模型网关取用户绑定的上游凭证
  'DomesticPdp_plan',
  'DomesticPdp_generate',
  // 内容创作：模型设置、数字资产、任务与专家
  'Content_settings',
  'Content_saveSettings',
  'Content_testChannel',
  'Content_models',

  // 资产 AI 理解 / 打标 / 找相似要取用户绑定的上游模型凭证
  'Content_extractDigitalAsset',
  'Content_autoTagDigitalAsset',
  'Content_similarDigitalAssets',
  'Content_registerAsset',
  'Content_createJob',
  'Content_runCanvasNode',
  'Content_createExpert',
  'Content_librarySearch',
  'Content_libraryPublish',
  'Content_runScheduleNow',
  // 视频模版：复刻生成走内容作业通道，需要用户绑定的上游凭证
  // （后台同步是平台级动作，用 AIWORKIN_VIDEO_TEMPLATE_TOKEN，不走用户 Key，故不在此列）
  'VideoTemplate_generate',
  // 多维表格 AI 与附件、OA 预审
  'LowCode_aiFill',
  'LowCode_aiAsk',
  'LowCode_aiSettings',
  'LowCode_aiChannels',
  'LowCode_aiModels',
  'LowCode_assets',
  'LowCode_uploadAsset',
  'Oa_preReview',
  // AI 获客：线索评分与接待质检走用户绑定的上游模型凭证
  'Acquisition_scoreLead',
  'Acquisition_runQc',
]);

/**
 * 多维表格 / RPA / Workbuddy / AI 调用账号 / Google 潜客线索挖掘 / 大数据查询 / 飞书同步 /
 * 阿里云智能外呼 / 阿里云邮件推送 / 智能体记忆这些模块的路由。
 * 契约在 packages/contracts/src/automation.ts、agent.ts 统一登记，这里按 operationId 挂处理器，
 * 避免几百个端点在 routes.ts 里重复一遍同样的样板。
 */
export function registerAutomationRoutes(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  const c = services.controllers;
  const handlers: Record<string, Handler> = {
    // ---------- 多维表格（界面侧） ----------
    DataTable_list: async (i) => c.dataTableController.list(i.user),
    DataTable_create: async (i) => c.dataTableController.create(i.user, i.json),
    DataTable_landRows: async (i) =>
      c.dataTableController.landRows(i.user, i.json),
    DataTable_get: async (i) =>
      c.dataTableController.get(i.user, i.param['id']),
    DataTable_update: async (i) =>
      c.dataTableController.update(i.user, i.param['id'], i.json),
    DataTable_remove: async (i) =>
      c.dataTableController.remove(i.user, i.param['id']),
    DataTable_grants: async (i) =>
      c.dataTableController.listGrants(i.user, i.param['id']),
    DataTable_saveGrants: async (i) =>
      c.dataTableController.saveGrants(i.user, i.param['id'], i.json),
    DataTable_addField: async (i) =>
      c.dataTableController.addField(i.user, i.param['id'], i.json),
    DataTable_addFields: async (i) =>
      c.dataTableController.addFields(i.user, i.param['id'], i.json),
    DataTable_reorderFields: async (i) =>
      c.dataTableController.reorderFields(i.user, i.param['id'], i.json),
    DataTable_updateField: async (i) =>
      c.dataTableController.updateField(
        i.user,
        i.param['id'],
        i.param['fieldId'],
        i.json,
      ),
    DataTable_removeField: async (i) =>
      c.dataTableController.deleteField(
        i.user,
        i.param['id'],
        i.param['fieldId'],
      ),
    DataTable_rows: async (i) =>
      c.dataTableController.listRows(
        i.user,
        i.param['id'],
        Number(i.query['page'] ?? 1),
        Number(i.query['pageSize'] ?? 50),
      ),
    DataTable_addRow: async (i) =>
      c.dataTableController.createRow(i.user, i.param['id'], i.json),
    DataTable_updateRow: async (i) =>
      c.dataTableController.updateRow(
        i.user,
        i.param['id'],
        i.param['rowId'],
        i.json,
      ),
    DataTable_removeRow: async (i) =>
      c.dataTableController.deleteRow(i.user, i.param['id'], i.param['rowId']),

    // ---------- 多维表格 AI：AI 列 / 问数 / 一句话建表 / AI 视图 ----------
    DataTable_aiFillColumn: async (i) =>
      c.dataTableController.aiFillColumn(i.user, i.param['id'], i.json),
    DataTable_aiAsk: async (i) =>
      c.dataTableController.aiAsk(i.user, i.param['id'], i.json),
    DataTable_aiPlanTable: async (i) =>
      c.dataTableController.aiPlanTable(i.user, i.json),
    DataTable_aiPlanView: async (i) =>
      c.dataTableController.aiPlanView(i.user, i.param['id'], i.json),

    // ---------- 多维表格视图（网格 / 看板 / 汇总） ----------
    DataTable_views: async (i) =>
      c.dataTableController.listViews(i.user, i.param['id']),
    DataTable_saveView: async (i) =>
      c.dataTableController.saveView(i.user, i.param['id'], i.json),
    DataTable_removeView: async (i) =>
      c.dataTableController.removeView(
        i.user,
        i.param['id'],
        i.param['viewId'],
      ),

    // ---------- 多维表格 ↔ 飞书多维表格同步 ----------
    DataTable_feishuSyncs: async (i) =>
      c.dataTableFeishuController.list(i.user, i.param['id']),
    DataTable_createFeishuSync: async (i) =>
      c.dataTableFeishuController.save(i.user, i.param['id'], i.json),
    DataTable_updateFeishuSync: async (i) =>
      c.dataTableFeishuController.save(i.user, i.param['id'], {
        ...i.json,
        sync_id: i.param['syncId'],
      }),
    DataTable_removeFeishuSync: async (i) =>
      c.dataTableFeishuController.remove(
        i.user,
        i.param['id'],
        i.param['syncId'],
      ),
    DataTable_previewFeishuSync: async (i) =>
      c.dataTableFeishuController.preview(i.user, i.param['id'], i.json),
    DataTable_testFeishuSync: async (i) =>
      c.dataTableFeishuController.test(
        i.user,
        i.param['id'],
        i.param['syncId'],
      ),
    DataTable_runFeishuSync: async (i) =>
      c.dataTableFeishuController.run(i.user, i.param['id'], i.param['syncId']),
    DataTable_feishuSyncLogs: async (i) =>
      c.dataTableFeishuController.logs(
        i.user,
        i.param['id'],
        i.param['syncId'],
      ),

    // ---------- 多维表格（机器通道） ----------
    OpenApi_dataTables: async (i) => c.dataTableOpenController.list(i.user),
    OpenApi_dataTable: async (i) =>
      c.dataTableOpenController.structure(i.user, i.param['id']),
    OpenApi_dataTableRows: async (i) =>
      c.dataTableOpenController.rows(
        i.user,
        i.param['id'],
        i.query['limit'] === undefined ? undefined : Number(i.query['limit']),
        i.query['offset'] === undefined ? undefined : Number(i.query['offset']),
      ),
    OpenApi_dataTableCreateRow: async (i) =>
      c.dataTableOpenController.createRow(i.user, i.param['id'], i.json),
    OpenApi_dataTableCreateRows: async (i) =>
      c.dataTableOpenController.createRows(i.user, i.param['id'], i.json),
    OpenApi_dataTableUpdateRow: async (i) =>
      c.dataTableOpenController.updateRow(
        i.user,
        i.param['id'],
        i.param['rowId'],
        i.json,
      ),

    // ---------- CRM（机器通道）：按 Key 所属账号的标准 CRM 线索接口 ----------
    OpenApi_crmLeads: async (i) =>
      ok(await c.openApiCrmController.leads(i.user, i.query)),
    OpenApi_crmCreateLead: async (i) =>
      ok(await c.openApiCrmController.createLead(i.user, i.json)),

    // ---------- RPA（界面侧） ----------
    Rpa_scripts: async (i) => c.rpaController.listScripts(i.user, i.query),
    Rpa_generateScript: async (i) =>
      c.rpaController.generate(i.user, i.json, i.token),
    Rpa_script: async (i) => c.rpaController.getScript(i.user, i.param['id']),
    Rpa_createScript: async (i) => c.rpaController.createScript(i.user, i.json),
    Rpa_updateScript: async (i) =>
      c.rpaController.updateScript(i.user, i.param['id'], i.json),
    Rpa_removeScript: async (i) =>
      c.rpaController.deleteScript(i.user, i.param['id']),
    Rpa_accounts: async (i) => c.rpaController.listAccounts(i.user, i.query),
    Rpa_createAccount: async (i) =>
      c.rpaController.createAccount(i.user, i.json),
    Rpa_updateAccount: async (i) =>
      c.rpaController.updateAccount(i.user, i.param['id'], i.json),
    Rpa_removeAccount: async (i) =>
      c.rpaController.deleteAccount(i.user, i.param['id']),
    Rpa_tasks: async (i) => c.rpaController.listTasks(i.user, i.query),
    Rpa_createTask: async (i) => c.rpaController.createTask(i.user, i.json),
    Rpa_createTasks: async (i) => c.rpaController.createBatch(i.user, i.json),
    Rpa_executions: async (i) =>
      c.rpaController.listExecutions(i.user, i.query),
    Rpa_task: async (i) => c.rpaController.getTask(i.user, i.param['id']),
    Rpa_updateTask: async (i) =>
      c.rpaController.updateTask(i.user, i.param['id'], i.json),
    Rpa_removeTask: async (i) =>
      c.rpaController.deleteTask(i.user, i.param['id']),
    Rpa_cancelTask: async (i) =>
      c.rpaController.cancelTask(i.user, i.param['id']),
    Rpa_requeueTask: async (i) =>
      c.rpaController.requeueTask(i.user, i.param['id']),
    Rpa_taskExecutions: async (i) =>
      c.rpaController.taskExecutions(i.user, i.param['id']),
    Rpa_llm: async (i) => c.rpaController.llmSetting(i.user, i.token),
    Rpa_saveLlm: async (i) => c.rpaController.saveLlm(i.user, i.json, i.token),
    Rpa_removeLlm: async (i) => c.rpaController.deleteLlm(i.user),
    Rpa_llmModels: async (i) => c.rpaController.llmModels(i.user, i.token),
    Rpa_paramsChat: async (i) =>
      c.rpaController.paramsChat(i.user, i.json, i.token),
    Rpa_settings: async (i) => c.rpaController.getSettings(i.user),
    Rpa_saveSettings: async (i) => c.rpaController.saveSettings(i.user, i.json),

    // ---------- RPA（机器通道） ----------
    OpenApi_rpaScripts: async (i) =>
      c.rpaOpenController.listScripts(i.user, i.query),
    OpenApi_rpaScript: async (i) =>
      c.rpaOpenController.getScript(i.user, i.param['id']),
    OpenApi_rpaGenerateScript: async (i) =>
      c.rpaOpenController.generate(i.user, i.json, i.token),
    OpenApi_rpaCreateScript: async (i) =>
      c.rpaOpenController.createScript(i.user, i.json),
    OpenApi_rpaAccounts: async (i) =>
      c.rpaOpenController.listAccounts(i.user, i.query),
    OpenApi_rpaTasks: async (i) =>
      c.rpaOpenController.listTasks(i.user, i.query),
    OpenApi_rpaTask: async (i) =>
      c.rpaOpenController.getTask(i.user, i.param['id']),
    OpenApi_rpaCreateTask: async (i) =>
      c.rpaOpenController.createTask(i.user, i.json),
    OpenApi_rpaExecutions: async (i) =>
      c.rpaOpenController.listExecutions(i.user, i.query),
    OpenApi_rpaClaimExecution: async (i) =>
      c.rpaOpenController.claim(i.user, i.json),
    OpenApi_rpaFinishExecution: async (i) =>
      c.rpaOpenController.finish(i.user, i.param['id'], i.json),

    // ---------- 本地 Chrome 插件 RPA（界面侧） ----------
    RpaChrome_devices: async (i) => c.rpaChromeController.listDevices(i.user),
    RpaChrome_setDevice: async (i) =>
      c.rpaChromeController.setDevice(i.user, i.param['clientId'], i.json),
    RpaChrome_removeDevice: async (i) =>
      c.rpaChromeController.removeDevice(i.user, i.param['clientId']),
    RpaChrome_sessions: async (i) =>
      c.rpaChromeController.sessions(i.user, i.query),
    RpaChrome_activeSessions: async (i) =>
      c.rpaChromeController.activeSessions(i.user, i.query),
    RpaChrome_session: async (i) =>
      c.rpaChromeController.session(i.user, i.param['id']),
    RpaChrome_startSession: async (i) =>
      c.rpaChromeController.startSession(i.user, i.json),
    RpaChrome_pauseSession: async (i) =>
      c.rpaChromeController.pauseSession(i.user, i.param['id']),
    RpaChrome_resumeSession: async (i) =>
      c.rpaChromeController.resumeSession(i.user, i.param['id']),
    RpaChrome_stopSession: async (i) =>
      c.rpaChromeController.stopSession(i.user, i.param['id']),
    RpaChrome_retryStep: async (i) =>
      c.rpaChromeController.retryStep(i.user, i.param['id']),
    RpaChrome_settings: async (i) => c.rpaChromeController.settings(i.user),
    RpaChrome_saveSettings: async (i) =>
      c.rpaChromeController.saveSettings(i.user, i.json),
    RpaChrome_gaps: async (i) => c.rpaChromeController.gaps(i.user, i.query),
    RpaChrome_reportGap: async (i) =>
      c.rpaChromeController.reportGap(i.user, i.json),
    RpaChrome_agents: async (i) =>
      c.rpaChromeController.agents(i.user, i.query),
    RpaChrome_agent: async (i) =>
      c.rpaChromeController.agentDetail(i.user, i.param['id']),
    RpaChrome_saveAgent: async (i) =>
      c.rpaChromeController.saveAgent(i.user, i.json),
    RpaChrome_appendMessage: async (i) =>
      c.rpaChromeController.appendMessage(i.user, i.param['id'], i.json),
    RpaChrome_skills: async (i) =>
      c.rpaChromeController.skills(i.user, i.query),
    RpaChrome_saveSkill: async (i) =>
      c.rpaChromeController.saveSkill(i.user, i.json),
    RpaChrome_removeSkill: async (i) =>
      c.rpaChromeController.removeSkill(i.user, i.param['id']),
    RpaChrome_recordings: async (i) => c.rpaChromeController.recordings(i.user),
    RpaChrome_saveRecording: async (i) =>
      c.rpaChromeController.saveRecording(i.user, i.json),
    RpaChrome_removeRecording: async (i) =>
      c.rpaChromeController.removeRecording(i.user, i.param['id']),
    RpaChrome_extracts: async (i) =>
      c.rpaChromeController.extracts(i.user, i.query),
    RpaChrome_saveExtract: async (i) =>
      c.rpaChromeController.saveExtract(i.user, i.json),
    RpaChrome_landRows: async (i) =>
      c.rpaChromeController.landRows(i.user, i.json),
    RpaChrome_schedules: async (i) =>
      c.rpaChromeController.schedules(i.user, i.query),
    RpaChrome_saveSchedule: async (i) =>
      c.rpaChromeController.saveSchedule(i.user, i.json),
    RpaChrome_removeSchedule: async (i) =>
      c.rpaChromeController.removeSchedule(i.user, i.param['id']),
    RpaChrome_runSchedule: async (i) =>
      c.rpaChromeController.runSchedule(i.user, i.param['id']),

    // ---------- Workbuddy ----------
    Workbuddy_cloudCommands: async (i) =>
      c.workbuddyController.cloudCommands(i.user, i.param['id']),
    Workbuddy_sendCloudCommand: async (i) =>
      c.workbuddyController.sendCloudCommand(i.user, i.param['id'], i.json),
    Workbuddy_syncCloudCommand: async (i) =>
      c.workbuddyController.syncCloudCommand(i.user, i.param['id']),
    Workbuddy_cloudSchedules: async (i) =>
      c.workbuddyController.cloudSchedules(i.user, i.param['id']),
    Workbuddy_createCloudSchedule: async (i) =>
      c.workbuddyController.createCloudSchedule(i.user, i.param['id'], i.json),
    Workbuddy_cloudSchedule: async (i) =>
      c.workbuddyController.cloudSchedule(i.user, i.param['id']),
    Workbuddy_updateCloudSchedule: async (i) =>
      c.workbuddyController.updateCloudSchedule(i.user, i.param['id'], i.json),
    Workbuddy_removeCloudSchedule: async (i) =>
      c.workbuddyController.removeCloudSchedule(i.user, i.param['id']),
    Workbuddy_cloudScheduleRuns: async (i) =>
      c.workbuddyController.cloudScheduleRuns(i.user, i.param['id']),
    Workbuddy_runCloudSchedule: async (i) =>
      c.workbuddyController.runCloudSchedule(i.user, i.param['id']),
    Workbuddy_accounts: async (i) => c.workbuddyController.listAccounts(i.user),
    Workbuddy_addAccount: async (i) =>
      c.workbuddyController.createAccount(i.user, i.json),
    Workbuddy_updateAccount: async (i) =>
      c.workbuddyController.updateAccount(i.user, i.param['id'], i.json),
    Workbuddy_removeAccount: async (i) =>
      c.workbuddyController.removeAccount(i.user, i.param['id']),
    Workbuddy_verifyAccount: async (i) =>
      c.workbuddyController.verifyAccount(i.user, i.param['id']),
    Workbuddy_setting: async (i) =>
      c.workbuddyController.setting(i.user, i.token),
    Workbuddy_saveSetting: async (i) =>
      c.workbuddyController.saveSetting(i.user, i.json, i.token),
    Workbuddy_removeSetting: async (i) =>
      c.workbuddyController.removeSetting(i.user),
    Workbuddy_models: async (i) =>
      c.workbuddyController.models(i.user, i.token),
    Workbuddy_agents: async (i) =>
      c.workbuddyController.listAgents(i.user, i.query),
    Workbuddy_agentDetail: async (i) =>
      c.workbuddyController.agentDetail(i.user, i.query),
    Workbuddy_createAgent: async (i) =>
      c.workbuddyController.createAgent(i.user, i.json),
    Workbuddy_updateAgent: async (i) =>
      c.workbuddyController.updateAgent(i.user, i.json),
    Workbuddy_removeAgent: async (i) =>
      c.workbuddyController.removeAgent(i.user, i.json),
    Workbuddy_agentVersions: async (i) =>
      c.workbuddyController.agentVersions(i.user, i.query),
    Workbuddy_createAgentVersion: async (i) =>
      c.workbuddyController.createAgentVersion(i.user, i.json),
    Workbuddy_catalogModels: async (i) =>
      c.workbuddyController.builtinModels(i.user, i.query),
    Workbuddy_catalogSkills: async (i) =>
      c.workbuddyController.skills(i.user, i.query),
    Workbuddy_catalogExperts: async (i) =>
      c.workbuddyController.experts(i.user, i.query),
    Workbuddy_catalogConnectors: async (i) =>
      c.workbuddyController.connectors(i.user, i.query),
    Workbuddy_plans: async (i) =>
      c.workbuddyController.listPlans(i.user, i.query),
    Workbuddy_createPlan: async (i) =>
      c.workbuddyController.createPlan(i.user, i.json),
    Workbuddy_plan: async (i) =>
      c.workbuddyController.getPlan(i.user, i.param['id']),
    Workbuddy_updatePlan: async (i) =>
      c.workbuddyController.updatePlan(i.user, i.param['id'], i.json),
    Workbuddy_removePlan: async (i) =>
      c.workbuddyController.removePlan(i.user, i.param['id']),
    Workbuddy_clarify: async (i) =>
      c.workbuddyController.clarify(i.user, i.json, i.token),
    Workbuddy_materialize: async (i) =>
      c.workbuddyController.materialize(i.user, i.param['id'], i.json),
    Workbuddy_addPlanTask: async (i) =>
      c.workbuddyController.addTask(i.user, i.param['id'], i.json),
    Workbuddy_dispatchPlan: async (i) =>
      c.workbuddyController.dispatch(i.user, i.param['id']),
    Workbuddy_syncPlan: async (i) =>
      c.workbuddyController.sync(i.user, i.param['id']),
    Workbuddy_updateTask: async (i) =>
      c.workbuddyController.updateTask(i.user, i.param['id'], i.json),
    Workbuddy_removeTask: async (i) =>
      c.workbuddyController.removeTask(i.user, i.param['id']),
    Workbuddy_taskEvents: async (i) =>
      c.workbuddyController.taskEvents(i.user, i.param['id']),
    Workbuddy_followUpTask: async (i) =>
      c.workbuddyController.followUp(i.user, i.param['id'], i.json),
    Workbuddy_cancelTask: async (i) =>
      c.workbuddyController.cancelTask(i.user, i.param['id']),

    // ---------- Bot 主机（Agent-Bot：AWBotDSH 客户端领指令在本机执行） ----------
    BotHost_list: async (i) => c.botHostController.list(i.user, i.query),
    BotHost_pair: async (i) => c.botHostController.pair(i.user, i.json),
    BotHost_createPairQr: async (i) =>
      c.botHostController.createPairQr(i.user, i.json),
    BotHost_setStatus: async (i) =>
      c.botHostController.setStatus(i.user, i.param['hostId'], i.json),
    BotHost_remove: async (i) =>
      c.botHostController.remove(i.user, i.param['hostId']),
    BotHost_rotateToken: async (i) =>
      c.botHostController.rotateToken(i.user, i.param['hostId']),
    BotHost_channels: async (i) =>
      c.botHostController.channels(i.user, i.param['hostId']),
    BotHost_workspaces: async (i) =>
      c.botHostController.workspaces(i.user, i.param['hostId']),
    BotHost_fingerprints: async (i) =>
      c.botHostController.fingerprints(i.user, i.param['hostId']),
    BotHost_modelGrant: async (i) =>
      c.botHostController.modelGrant(i.user, i.param['hostId']),
    BotHost_conversation: async (i) =>
      c.botHostController.conversation(i.user, i.param['hostId']),
    BotHost_send: async (i) =>
      c.botHostController.send(i.user, i.param['hostId'], i.json),
    BotHost_cancel: async (i) =>
      c.botHostController.cancel(i.user, i.param['commandCode']),
    BotHost_schedules: async (i) => c.botHostController.schedules(i.user),
    BotHost_createSchedule: async (i) =>
      c.botHostController.createSchedule(i.user, i.json),
    BotHost_updateSchedule: async (i) =>
      c.botHostController.updateSchedule(i.user, i.param['id'], i.json),
    BotHost_removeSchedule: async (i) =>
      c.botHostController.removeSchedule(i.user, i.param['id']),
    BotHost_runSchedule: async (i) =>
      c.botHostController.runSchedule(i.user, i.param['id']),
    BotHost_scheduleRuns: async (i) =>
      c.botHostController.scheduleRuns(i.user, i.param['id']),

    // ---------- AI 调用账号 ----------
    AiCall_accounts: async (i) => c.aiCallController.list(i.user, i.query),
    AiCall_account: async (i) => c.aiCallController.get(i.user, i.param['id']),
    AiCall_bindings: async (i) =>
      c.aiCallController.bindings(
        i.user,
        readValidated<{
          kind: 'DESKTOP' | 'AWBOT' | 'WORKBUDDY';
          principalId: number;
        }>(i.query),
      ),
    AiCall_saveBindings: async (i) =>
      c.aiCallController.saveBindings(
        i.user,
        readValidated<{
          kind: 'DESKTOP' | 'AWBOT' | 'WORKBUDDY';
          principalId: number;
          accountIds: number[];
        }>(i.json),
      ),
    AiCall_createAccount: async (i) =>
      c.aiCallController.create(i.user, i.json),
    AiCall_saveAccountAgents: async (i) =>
      c.aiCallController.saveAgents(
        i.user,
        i.param['id'],
        readValidated<{
          bindings: {
            kind: 'DESKTOP' | 'AWBOT' | 'WORKBUDDY';
            principalId: number;
          }[];
        }>(i.json),
      ),
    AiCall_updateAccount: async (i) =>
      c.aiCallController.update(i.user, i.param['id'], i.json),
    AiCall_removeAccount: async (i) =>
      c.aiCallController.remove(i.user, i.param['id']),
    OpenApi_aiCallAccounts: async (i) =>
      c.aiCallOpenController.list(
        i.user,
        readValidated<{
          kind: 'DESKTOP' | 'AWBOT' | 'WORKBUDDY';
          agentId: number;
          platform?: string;
        }>(i.query),
      ),
    OpenApi_aiCallCredentials: async (i) =>
      c.aiCallOpenController.credentials(
        i.user,
        i.param['id'],
        readValidated<{
          kind: 'DESKTOP' | 'AWBOT' | 'WORKBUDDY';
          agentId: number;
        }>(i.query),
      ),

    // ---------- Google 潜客线索挖掘 ----------
    Lead_settings: async (i) =>
      c.leadProspectingController.settings(i.user, i.token),
    Lead_saveSettings: async (i) =>
      c.leadProspectingController.saveSettings(i.user, i.json, i.token),
    Lead_removeSerperKey: async (i) =>
      c.leadProspectingController.removeSerperKey(i.user, i.token),
    Lead_createTable: async (i) =>
      c.leadProspectingController.createTable(i.user, i.json),
    Lead_tables: async (i) => c.leadProspectingController.tables(i.user),
    Lead_models: async (i) =>
      c.leadProspectingController.models(i.user, i.token),
    Lead_chat: async (i) =>
      c.leadProspectingController.chat(i.user, i.json, i.token),
    Lead_messages: async (i) => c.leadProspectingController.messages(i.user),
    Lead_tasks: async (i) =>
      c.leadProspectingController.listTasks(i.user, i.query),
    Lead_createTask: async (i) =>
      c.leadProspectingController.createTask(i.user, i.json, i.token),
    Lead_task: async (i) =>
      c.leadProspectingController.task(i.user, i.param['id']),
    Lead_startTask: async (i) =>
      c.leadProspectingController.startTask(i.user, i.param['id'], i.token),
    Lead_updateTaskTable: async (i) =>
      c.leadProspectingController.updateTaskTable(
        i.user,
        i.param['id'],
        i.json,
      ),
    Lead_removeTask: async (i) =>
      c.leadProspectingController.removeTask(i.user, i.param['id']),

    // ---------- 跨境电商商品页优化（PDP） ----------
    EcomPdp_meta: async (i) => c.ecomPdpController.meta(i.user),
    EcomPdp_page: async (i) => c.ecomPdpController.list(i.user, i.query),
    EcomPdp_detail: async (i) =>
      c.ecomPdpController.detail(i.user, i.param['id']),
    EcomPdp_create: async (i) => c.ecomPdpController.create(i.user, i.json),
    EcomPdp_plan: async (i) =>
      c.ecomPdpController.plan(i.user, i.param['id'], i.token),
    EcomPdp_updateAsset: async (i) =>
      c.ecomPdpController.updateAsset(
        i.user,
        i.param['id'],
        i.param['assetId'],
        i.json,
      ),
    EcomPdp_generate: async (i) =>
      c.ecomPdpController.generate(
        i.user,
        i.param['id'],
        i.param['assetId'],
        i.json,
        i.token,
      ),
    EcomPdp_remove: async (i) =>
      c.ecomPdpController.remove(i.user, i.param['id']),

    // ---------- 国内电商商品页优化（淘宝/天猫、京东、拼多多、抖音） ----------
    DomesticPdp_meta: async (i) => c.domesticPdpController.meta(i.user),
    DomesticPdp_page: async (i) =>
      c.domesticPdpController.list(i.user, i.query),
    DomesticPdp_detail: async (i) =>
      c.domesticPdpController.detail(i.user, i.param['id']),
    DomesticPdp_create: async (i) =>
      c.domesticPdpController.create(i.user, i.json),
    DomesticPdp_plan: async (i) =>
      c.domesticPdpController.plan(i.user, i.param['id'], i.token),
    DomesticPdp_updateAsset: async (i) =>
      c.domesticPdpController.updateAsset(
        i.user,
        i.param['id'],
        i.param['assetId'],
        i.json,
      ),
    DomesticPdp_generate: async (i) =>
      c.domesticPdpController.generate(
        i.user,
        i.param['id'],
        i.param['assetId'],
        i.json,
        i.token,
      ),
    DomesticPdp_remove: async (i) =>
      c.domesticPdpController.remove(i.user, i.param['id']),

    // ---------- 多平台内容分发（营销工具：AIPDD Enterprise 插件本地发布） ----------
    Distribution_meta: () => Promise.resolve(c.distributionController.meta()),
    Distribution_page: async (i) =>
      c.distributionController.list(i.user, i.query),
    Distribution_detail: async (i) =>
      c.distributionController.detail(i.user, i.param['id']),
    Distribution_create: async (i) =>
      c.distributionController.create(i.user, i.json),
    Distribution_update: async (i) =>
      c.distributionController.update(i.user, i.param['id'], i.json),
    Distribution_remove: async (i) =>
      c.distributionController.remove(i.user, i.param['id']),
    Distribution_mark: async (i) =>
      c.distributionController.mark(
        i.user,
        i.param['id'],
        typeof i.query.pluginVersion === 'string'
          ? i.query.pluginVersion
          : undefined,
      ),
    Distribution_reportLogs: async (i) =>
      c.distributionController.reportLogs(i.user, i.param['id'], i.json),
    Distribution_reportMetrics: async (i) =>
      c.distributionController.reportMetrics(i.user, i.param['id'], i.json),

    // ---------- 帮助中心（按账号层级隔离；普通帮助按角色分区） ----------
    Help_chapters: (i) => Promise.resolve(c.helpController.chapters(i.user)),
    Help_topic: (i) =>
      Promise.resolve(c.helpController.topic(i.user, i.param['code'])),
    Help_search: (i) =>
      Promise.resolve(c.helpController.search(i.user, i.query)),

    // ---------- 阿里云智能外呼（营销工具） ----------
    AliyunCall_settings: async (i) => c.aliyunCallController.settings(i.user),
    AliyunCall_saveSettings: async (i) =>
      c.aliyunCallController.saveSettings(i.user, i.json),
    AliyunCall_test: async (i) => c.aliyunCallController.test(i.user),
    AliyunCall_instances: async (i) => c.aliyunCallController.instances(i.user),
    AliyunCall_scripts: async (i) =>
      c.aliyunCallController.scripts(i.user, i.query),
    AliyunCall_callingNumbers: async (i) =>
      c.aliyunCallController.callingNumbers(i.user, i.query),
    AliyunCall_jobGroups: async (i) =>
      c.aliyunCallController.jobGroups(i.user, i.query),
    AliyunCall_jobGroupStatus: async (i) =>
      c.aliyunCallController.jobGroupStatus(i.user, i.param['id'], i.query),
    AliyunCall_preview: async (i) =>
      c.aliyunCallController.preview(i.user, i.json),
    AliyunCall_createImport: async (i) =>
      c.aliyunCallController.createImport(i.user, i.json),
    AliyunCall_imports: async (i) =>
      c.aliyunCallController.listImports(i.user, i.query),
    AliyunCall_import: async (i) =>
      c.aliyunCallController.importDetail(i.user, i.param['id'], i.query),
    AliyunCall_retryImport: async (i) =>
      c.aliyunCallController.retryImport(i.user, i.param['id']),
    AliyunCall_refreshImport: async (i) =>
      c.aliyunCallController.refreshImport(i.user, i.param['id']),

    // ---------- 阿里云邮件推送（营销工具） ----------
    AliyunMail_settings: async (i) => c.aliyunMailController.settings(i.user),
    AliyunMail_saveSettings: async (i) =>
      c.aliyunMailController.saveSettings(i.user, i.json),
    AliyunMail_test: async (i) => c.aliyunMailController.test(i.user),
    AliyunMail_senderAddresses: async (i) =>
      c.aliyunMailController.senderAddresses(i.user),
    AliyunMail_receiverLists: async (i) =>
      c.aliyunMailController.receiverLists(i.user, i.query),
    AliyunMail_createReceiverList: async (i) =>
      c.aliyunMailController.createReceiverList(i.user, i.json),
    AliyunMail_preview: async (i) =>
      c.aliyunMailController.preview(i.user, i.json),
    AliyunMail_createImport: async (i) =>
      c.aliyunMailController.createImport(i.user, i.json),
    AliyunMail_imports: async (i) =>
      c.aliyunMailController.listImports(i.user, i.query),
    AliyunMail_import: async (i) =>
      c.aliyunMailController.importDetail(i.user, i.param['id'], i.query),
    AliyunMail_retryImport: async (i) =>
      c.aliyunMailController.retryImport(i.user, i.param['id']),
    AliyunMail_refreshImport: async (i) =>
      c.aliyunMailController.refreshImport(i.user, i.param['id']),

    // ---------- 智能体记忆（「工作台」栏目） ----------
    Agent_overview: async (i) => c.agentMemoryController.overview(i.user),
    Agent_events: async (i) => c.agentMemoryController.events(i.user, i.query),
    Agent_clear: async (i) => c.agentMemoryController.clear(i.user),
    Agent_grants: async (i) => c.agentMemoryController.grants(i.user),
    Agent_saveGrants: async (i) =>
      c.agentMemoryController.saveGrants(i.user, i.json),

    // ---------- 首次使用引导与积分消费授权 ----------
    AccessSetup_status: async (i) =>
      ok(
        await c.pointsAccessController.status(
          i.user,
          i.token,
          i.query['surface'] === 'ADMIN' ? 'ADMIN' : 'USER',
        ),
      ),
    AccessSetup_capabilities: async (i) =>
      ok(await c.pointsAccessController.capabilities(i.user)),

    // ---------- 内容创作：模型设置与数字资产（「模型服务 → 模型设置」） ----------
    Content_settings: async (i) =>
      c.contentController.getSettings(i.user, i.token),
    Content_saveSettings: async (i) =>
      c.contentController.saveSettings(i.user, i.json, i.token),
    Content_saveChannel: async (i) =>
      c.contentController.saveChannel(i.user, i.json),
    Content_removeChannel: async (i) =>
      c.contentController.removeChannel(i.user, i.param['id']),
    Content_testChannel: async (i) =>
      c.contentController.testChannel(i.user, i.json, i.token),
    Content_models: async (i) =>
      c.contentController.models(i.user, i.query, i.token),
    Content_assets: async (i) =>
      c.contentController.listAssets(i.user, i.query),
    Content_digitalAssets: async (i) =>
      c.contentController.digitalAssetList(i.user, i.query),
    Content_digitalAssetStatus: async () =>
      c.contentController.digitalAssetStatus(),
    Content_digitalAssetLabels: async (i) =>
      c.contentController.digitalAssetLabels(i.user),
    Content_tagDigitalAsset: async (i) =>
      c.contentController.tagDigitalAsset(i.user, i.param['id'], i.json),
    Content_deleteDigitalAsset: async (i) =>
      c.contentController.removeDigitalAsset(i.user, i.param['id']),
    Content_extractDigitalAsset: async (i) =>
      c.contentController.extractDigitalAsset(
        i.user,
        i.token,
        i.param['id'],
        i.json,
      ),
    Content_autoTagDigitalAsset: async (i) =>
      c.contentController.autoTagDigitalAsset(
        i.user,
        i.token,
        i.param['id'],
        i.json,
      ),
    Content_similarDigitalAssets: async (i) =>
      c.contentController.similarDigitalAssets(
        i.user,
        i.token,
        i.param['id'],
        i.query,
      ),
    Content_moderateDigitalAsset: async (i) =>
      c.contentController.moderateDigitalAsset(i.user, i.param['id']),
    Content_presignDigitalAsset: async (i) =>
      c.contentController.presignDigitalAsset(i.user, i.json),
    Content_registerDigitalAsset: async (i) =>
      c.contentController.registerDigitalAsset(i.user, i.json, i.token),
    Content_registerAsset: async (i) =>
      c.contentController.registerAsset(i.user, i.param['id'], i.token),
    // ---------- 视频模版社区（内容创作板块）：显式注册，复刻要透传 token ----------
    VideoTemplate_list: async (i) =>
      ok(await c.videoTemplateController.list(i.user, i.query)),
    VideoTemplate_detail: async (i) =>
      ok(await c.videoTemplateController.detail(i.user, i.param['id'])),
    VideoTemplate_view: async (i) =>
      ok(await c.videoTemplateController.view(i.user, i.param['id'])),
    VideoTemplate_publish: async (i) =>
      ok(await c.videoTemplateController.publish(i.user, i.json)),
    VideoTemplate_remove: async (i) =>
      ok(await c.videoTemplateController.remove(i.user, i.param['id'])),
    VideoTemplate_favorite: async (i) =>
      ok(await c.videoTemplateController.favorite(i.user, i.param['id'])),
    VideoTemplate_unfavorite: async (i) =>
      ok(await c.videoTemplateController.unfavorite(i.user, i.param['id'])),
    VideoTemplate_rate: async (i) =>
      ok(await c.videoTemplateController.rate(i.user, i.param['id'], i.json)),
    VideoTemplate_generate: async (i) =>
      ok(
        await c.videoTemplateController.generate(
          i.user,
          i.token,
          i.param['id'],
          i.json,
        ),
      ),
    // 平台后台：AIworkin 平台模版展示开关与同步
    VideoTemplateAdmin_settings: async (i) => {
      services.identity.requireAdmin(i.user);
      return ok(await c.videoTemplateController.adminSettings());
    },
    VideoTemplateAdmin_saveSettings: async (i) => {
      services.identity.requireAdmin(i.user);
      return ok(
        await c.videoTemplateController.adminSaveSettings(i.token, i.json),
      );
    },
    VideoTemplateAdmin_sync: async (i) => {
      services.identity.requireAdmin(i.user);
      return ok(await c.videoTemplateController.adminSync(i.token));
    },
    // ---------- 存储底座（积分/OSS 方案 §2）：台账概览与存量迁移，平台管理员专属 ----------
    Storage_overview: async (i) => {
      services.identity.requireAdmin(i.user);
      return ok(await services.storage.migration.overview());
    },
    Storage_migrate: async (i) => {
      services.identity.requireAdmin(i.user);
      return ok(
        await services.storage.migration.migrateBatch(i.user.userId, {
          limit: Number(i.json.limit),
          cursor: Number(i.json.cursor),
        }),
      );
    },
    // ---------- 共享资料（数字资产按账号共享给企业内用户） ----------
    Content_sharedAssets: async (i) => c.contentController.sharedAssets(i.user),
    Content_shareTargets: async (i) => c.contentController.shareTargets(i.user),
    Content_shareAsset: async (i) =>
      c.contentController.shareAsset(i.user, i.json),
    Content_unshareAsset: async (i) =>
      c.contentController.unshareAsset(i.user, i.param['id']),
    // ---------- 虚拟文件夹（数字资产分组与分享） ----------
    Content_assetFolders: async (i) =>
      c.contentController.assetFolders(i.user, i.query),
    Content_sharedAssetFolders: async (i) =>
      c.contentController.sharedAssetFolders(i.user),
    Content_assetFolderTargets: async (i) =>
      c.contentController.assetFolderTargets(i.user),
    Content_createAssetFolder: async (i) =>
      c.contentController.createAssetFolder(i.user, i.json),
    Content_updateAssetFolder: async (i) =>
      c.contentController.updateAssetFolder(i.user, i.param['id'], i.json),
    Content_deleteAssetFolder: async (i) =>
      c.contentController.deleteAssetFolder(i.user, i.param['id']),
    Content_assetFolderDetail: async (i) =>
      c.contentController.assetFolderDetail(i.user, i.param['id']),
    Content_addAssetFolderItems: async (i) =>
      c.contentController.addAssetFolderItems(i.user, i.param['id'], i.json),
    Content_removeAssetFolderItem: async (i) =>
      c.contentController.removeAssetFolderItem(
        i.user,
        i.param['id'],
        i.param['assetId'],
      ),
    Content_saveAssetFolderGrants: async (i) =>
      c.contentController.saveAssetFolderGrants(i.user, i.param['id'], i.json),
    Content_jobs: async (i) => c.contentController.listJobs(i.user, i.query),
    Content_createJob: async (i) =>
      c.contentController.createJob(i.user, i.token, i.json),
    Content_job: async (i) => c.contentController.job(i.user, i.param['id']),
    Content_cancelJob: async (i) =>
      c.contentController.cancelJob(i.user, i.param['id']),
    Content_retryJob: async (i) =>
      c.contentController.retryJob(i.user, i.param['id']),
    // ---------- AI 画布（内容创作 → AI 画布，页内四个 Tab 共用任务表） ----------
    Content_canvases: async (i) =>
      c.contentController.listCanvases(i.user, i.query),
    Content_createCanvas: async (i) =>
      c.contentController.createCanvas(i.user, i.json),
    Content_canvas: async (i) =>
      c.contentController.canvas(i.user, i.param['id']),
    Content_saveCanvas: async (i) =>
      c.contentController.saveCanvas(i.user, i.param['id'], i.json),
    Content_renameCanvas: async (i) =>
      c.contentController.renameCanvas(i.user, i.param['id'], i.json),
    Content_deleteCanvas: async (i) =>
      c.contentController.removeCanvas(i.user, i.param['id']),
    Content_runCanvasNode: async (i) =>
      c.contentController.runCanvasNode(
        i.user,
        i.param['id'],
        i.param['nodeId'],
        i.json,
        i.token,
      ),
    Content_copyCanvasNode: async (i) =>
      c.contentController.copyCanvasNode(
        i.user,
        i.param['id'],
        i.param['nodeId'],
        i.json,
      ),
    Content_agentTools: async (i) => c.contentController.agentTools(i.user),
    Content_skills: async (i) => c.contentController.listSkills(i.user),
    Content_toggleSkill: async (i) =>
      c.contentController.toggleSkill(i.user, i.param['id'], i.json),
    Content_removeSkill: async (i) =>
      c.contentController.removeSkill(i.user, i.param['id']),
    Content_skillRevisions: async (i) =>
      c.contentController.skillRevisions(i.user, i.param['id']),
    Content_restoreSkill: async (i) =>
      c.contentController.restoreSkill(i.user, i.param['id'], i.json),
    Content_experts: async (i) => c.contentController.listExperts(i.user),
    Content_createExpert: async (i) =>
      c.contentController.createExpert(i.user, i.token, i.json),
    Content_removeExpert: async (i) =>
      c.contentController.removeExpert(i.user, i.param['id']),
    Content_connectors: async (i) => c.contentController.listConnectors(i.user),
    Content_createConnector: async (i) =>
      c.contentController.createConnector(i.user, i.json),
    Content_updateConnector: async (i) =>
      c.contentController.updateConnector(i.user, i.param['id'], i.json),
    Content_removeConnector: async (i) =>
      c.contentController.removeConnector(i.user, i.param['id']),
    Content_testConnector: async (i) =>
      c.contentController.testConnector(i.user, i.json),
    Content_conversations: async (i) =>
      c.contentController.listConversations(i.user),
    Content_createConversation: async (i) =>
      c.contentController.createConversation(i.user, i.json),
    Content_updateConversation: async (i) =>
      c.contentController.updateConversation(i.user, i.param['id'], i.json),
    Content_removeConversation: async (i) =>
      c.contentController.removeConversation(i.user, i.param['id']),
    Content_messages: async (i) =>
      c.contentController.messages(i.user, i.param['id']),
    Content_memories: async (i) =>
      c.contentController.memories(i.user, Number(i.query.personaId) || 0),
    Content_saveMemories: async (i) =>
      c.contentController.saveMemories(i.user, i.json),

    // ---------- 数字分身（一个账号多个风格 + 人设，记忆共用一套） ----------
    Content_personas: async (i) => c.contentController.personas(i.user),
    Content_createPersona: async (i) =>
      c.contentController.createPersona(i.user, i.json),
    Content_updatePersona: async (i) =>
      c.contentController.updatePersona(i.user, i.param['id'], i.json),
    Content_deletePersona: async (i) =>
      c.contentController.deletePersona(i.user, i.param['id']),

    // ---------- Agent 资料库（记忆页签里的文档检索） ----------
    Content_library: async (i) => c.contentController.listLibrary(i.user),
    Content_libraryAdd: async (i) =>
      c.contentController.libraryAdd(i.user, i.json),
    Content_libraryRemove: async (i) =>
      c.contentController.libraryRemove(i.user, i.param['id']),
    Content_libraryNodes: async (i) =>
      c.contentController.libraryNodes(i.user, i.param['id']),
    Content_librarySearch: async (i) =>
      c.contentController.librarySearch(i.user, i.token, i.json),
    Content_libraryPublish: async (i) =>
      c.contentController.libraryPublish(i.user, i.token, i.json),
    Content_libraryDrafts: async (i) =>
      c.contentController.libraryDrafts(i.user),
    Content_libraryDraftDecide: async (i) =>
      c.contentController.libraryDraftDecide(i.user, i.param['id'], i.json),

    // ---------- Agent 定时任务（到点把指令当一轮对话交给 Agent 执行） ----------
    Content_schedules: async (i) => c.contentController.listSchedules(i.user),
    Content_saveSchedule: async (i) =>
      c.contentController.saveSchedule(i.user, i.json),
    Content_updateSchedule: async (i) =>
      c.contentController.updateSchedule(i.user, i.param['id'], i.json),
    Content_removeSchedule: async (i) =>
      c.contentController.removeSchedule(i.user, i.param['id']),
    Content_scheduleRuns: async (i) =>
      c.contentController.scheduleRuns(i.user, i.param['id']),
    Content_runScheduleNow: async (i) =>
      c.contentController.runScheduleNow(i.user, i.token, i.param['id']),

    // ---------- Agent 助理（第三方消息通道 → 一轮对话 → 原路回消息） ----------
    Content_assistantChannels: async (i) =>
      c.contentController.listAssistantChannels(i.user),
    Content_saveAssistantChannel: async (i) =>
      c.contentController.saveAssistantChannel(i.user, i.json),
    Content_updateAssistantChannel: async (i) =>
      c.contentController.updateAssistantChannel(i.user, i.param['id'], i.json),
    Content_removeAssistantChannel: async (i) =>
      c.contentController.removeAssistantChannel(i.user, i.param['id']),
    Content_testAssistantChannel: async (i) =>
      c.contentController.testAssistantChannel(i.user, i.param['id']),
    Content_assistantMessages: async (i) =>
      c.contentController.assistantMessages(i.user, i.param['id']),

    // ---------- AI邮箱服务（「工作台」栏目） ----------
    Mail_accounts: async (i) => c.mailboxController.accounts(i.user),
    Mail_saveAccount: async (i) =>
      c.mailboxController.saveAccount(i.user, i.json),
    Mail_updateAccount: async (i) =>
      c.mailboxController.updateAccount(i.user, i.param['id'], i.json),
    Mail_removeAccount: async (i) =>
      c.mailboxController.removeAccount(i.user, i.param['id']),
    Mail_testAccount: async (i) =>
      c.mailboxController.testAccount(i.user, i.param['id']),
    Mail_messages: async (i) =>
      c.mailboxController.messages(i.user, i.param['id'], i.query),
    Mail_message: async (i) =>
      c.mailboxController.message(
        i.user,
        i.param['id'],
        i.param['key'],
        i.query,
      ),
    Mail_drafts: async (i) =>
      c.mailboxController.drafts(i.user, i.param['id'], i.query),
    Mail_saveDraft: async (i) =>
      c.mailboxController.saveDraft(i.user, i.param['id'], i.json),
    Mail_sendReply: async (i) =>
      c.mailboxController.sendReply(i.user, i.param['id'], i.json),
    Mail_scripts: async (i) => c.mailboxController.scripts(i.user, i.query),
    Mail_saveScript: async (i) =>
      c.mailboxController.saveScript(i.user, i.json),
    Mail_updateScript: async (i) =>
      c.mailboxController.updateScript(i.user, i.param['scriptId'], i.json),
    Mail_removeScript: async (i) =>
      c.mailboxController.removeScript(i.user, i.param['scriptId']),
    Mail_ledger: async (i) => c.mailboxController.ledger(i.user, i.query),
    // ---------- 系统消息 ----------
    Notifications_list: async (i) =>
      c.notificationController.list(i.user, i.query),
    Notifications_unread: async (i) => c.notificationController.unread(i.user),
    Notifications_get: async (i) =>
      c.notificationController.get(i.user, i.param['id']),
    Notifications_read: async (i) =>
      c.notificationController.read(i.user, i.param['id']),
    Notifications_readAll: async (i) =>
      c.notificationController.readAll(i.user, i.json),
    Notifications_readSns: async (i) =>
      c.notificationController.readExternal(i.user, i.param['id']),
    // ---------- AIworkin 社交（SNS）私信 ----------
    Sns_sendMessage: async (i) => c.snsController.sendMessage(i.user, i.json),
    // ---------- 统一组织成员 ----------
    OrgStaff_workspace: async (i) =>
      c.orgStaffController.workspace(i.user, i.query),
    OrgStaff_search: async (i) => c.orgStaffController.search(i.user, i.query),
    OrgStaff_invite: async (i) => c.orgStaffController.invite(i.user, i.json),
    OrgStaff_update: async (i) =>
      c.orgStaffController.update(i.user, i.param['id'], i.json),
    OrgStaff_savePermissions: async (i) =>
      c.orgStaffController.savePermissions(i.user, i.param['id'], i.json),
    OrgStaff_remove: async (i) =>
      c.orgStaffController.remove(i.user, i.param['id']),
    OrgStaff_decide: async (i) =>
      c.orgStaffController.decide(i.user, i.param['id'], i.json),
    // ---------- 职能管理（部门 / 岗位目录 + 赋给成员） ----------
    OrgStaff_functions: async (i) =>
      c.orgStaffController.functions(i.user, i.query),
    OrgStaff_saveDepartment: async (i) =>
      c.orgStaffController.saveDepartment(i.user, i.json),
    OrgStaff_removeDepartment: async (i) =>
      c.orgStaffController.removeDepartment(i.user, i.param['id'], i.query),
    OrgStaff_savePosition: async (i) =>
      c.orgStaffController.savePosition(i.user, i.json),
    OrgStaff_removePosition: async (i) =>
      c.orgStaffController.removePosition(i.user, i.param['id'], i.query),
    OrgStaff_assignFunctions: async (i) =>
      c.orgStaffController.assignFunctions(i.user, i.param['id'], i.json),
    // ---------- AI客服 ----------
    ServiceDesk_overview: async (i) => c.serviceDeskController.overview(i.user),
    ServiceDesk_settings: async (i) => c.serviceDeskController.settings(i.user),
    ServiceDesk_saveSettings: async (i) =>
      c.serviceDeskController.saveSettings(i.user, i.json),
    ServiceDesk_sites: async (i) => c.serviceDeskController.sites(i.user),
    ServiceDesk_saveSite: async (i) =>
      c.serviceDeskController.saveSite(i.user, i.json),
    ServiceDesk_removeSite: async (i) =>
      c.serviceDeskController.removeSite(i.user, i.param['id']),
    ServiceDesk_rotateSiteKey: async (i) =>
      c.serviceDeskController.rotateSiteKey(i.user, i.param['id']),
    ServiceDesk_uploadIcon: async (i) =>
      c.serviceDeskController.uploadIcon(i.user, i.json),
    ServiceDesk_channels: async (i) => c.serviceDeskController.channels(i.user),
    ServiceDesk_saveChannel: async (i) =>
      c.serviceDeskController.saveChannel(i.user, i.json),
    ServiceDesk_removeChannel: async (i) =>
      c.serviceDeskController.removeChannel(i.user, i.param['id']),
    ServiceDesk_testChannel: async (i) =>
      c.serviceDeskController.testChannel(i.user, i.param['id']),
    ServiceDesk_groups: async (i) => c.serviceDeskController.groups(i.user),
    ServiceDesk_saveGroup: async (i) =>
      c.serviceDeskController.saveGroup(i.user, i.json),
    ServiceDesk_removeGroup: async (i) =>
      c.serviceDeskController.removeGroup(i.user, i.param['id']),
    ServiceDesk_agents: async (i) => c.serviceDeskController.agents(i.user),
    ServiceDesk_saveAgent: async (i) =>
      c.serviceDeskController.saveAgent(i.user, i.json),
    ServiceDesk_removeAgent: async (i) =>
      c.serviceDeskController.removeAgent(i.user, i.param['id']),
    ServiceDesk_setStatus: async (i) =>
      c.serviceDeskController.setStatus(i.user, i.json),
    // ---------- 纯AI客服员工（与真人坐席并列；静态段 /ai-agents/ask 由注册顺序排序先于 /ai-agents/:id） ----------
    ServiceDesk_aiAgents: async (i) => c.serviceDeskController.aiAgents(i.user),
    ServiceDesk_saveAiAgent: async (i) =>
      c.serviceDeskController.saveAiAgent(i.user, i.json),
    ServiceDesk_askAiAgent: async (i) =>
      c.serviceDeskController.askAiAgent(i.user, i.json),
    ServiceDesk_setAiAgentStatus: async (i) =>
      c.serviceDeskController.setAiAgentStatus(i.user, i.param['id'], i.json),
    ServiceDesk_removeAiAgent: async (i) =>
      c.serviceDeskController.deleteAiAgent(i.user, i.param['id']),
    ServiceDesk_conversations: async (i) =>
      c.serviceDeskController.conversations(i.user, i.query),
    ServiceDesk_conversation: async (i) =>
      c.serviceDeskController.conversation(i.user, i.param['id']),
    ServiceDesk_convertToCrm: async (i) =>
      c.serviceDeskController.convertToCrm(i.user, i.param['id'], i.json),
    ServiceDesk_send: async (i) =>
      c.serviceDeskController.send(i.user, i.param['id'], i.json),
    ServiceDesk_claim: async (i) =>
      c.serviceDeskController.claim(i.user, i.param['id']),
    ServiceDesk_transfer: async (i) =>
      c.serviceDeskController.transfer(i.user, i.param['id'], i.json),
    ServiceDesk_close: async (i) =>
      c.serviceDeskController.close(i.user, i.param['id'], i.json),
    ServiceDesk_aiSuggest: async (i) =>
      c.serviceDeskController.aiSuggest(i.user, i.param['id'], i.json),
    ServiceDesk_createTask: async (i) =>
      c.serviceDeskController.createTask(i.user, i.param['id'], i.json),
    ServiceDesk_draftSolution: async (i) =>
      c.serviceDeskController.draftSolution(i.user, i.param['id'], i.json),
    ServiceDesk_canned: async (i) => c.serviceDeskController.canned(i.user),
    ServiceDesk_saveCanned: async (i) =>
      c.serviceDeskController.saveCanned(i.user, i.json),
    ServiceDesk_removeCanned: async (i) =>
      c.serviceDeskController.removeCanned(i.user, i.param['id']),
    ServiceDesk_faqs: async (i) => c.serviceDeskController.faqs(i.user),
    ServiceDesk_saveFaq: async (i) =>
      c.serviceDeskController.saveFaq(i.user, i.json),
    ServiceDesk_removeFaq: async (i) =>
      c.serviceDeskController.removeFaq(i.user, i.param['id']),
    ServiceDesk_stats: async (i) =>
      c.serviceDeskController.stats(i.user, i.query),
    ServiceDesk_guardOverview: async (i) =>
      c.serviceDeskController.guardOverview(i.user, i.query),
    ServiceDesk_guardDisableChannel: async (i) =>
      c.serviceDeskController.guardDisableChannel(i.user),
    ServiceDesk_guardPlatform: async (i) =>
      c.serviceDeskController.guardPlatform(i.user),
    ServiceDesk_saveGuardPlatform: async (i) =>
      c.serviceDeskController.saveGuardPlatform(i.user, i.json),
    // ---------- 活码引流 ----------
    MarketingQr_domains: async (i) => c.livecodeController.domains(i.user),
    MarketingQr_domainCreate: async (i) =>
      c.livecodeController.domainCreate(i.user, i.json),
    MarketingQr_domainCheck: async (i) =>
      c.livecodeController.domainCheck(i.user, i.param['id']),
    MarketingQr_domainUpdate: async (i) =>
      c.livecodeController.domainUpdate(i.user, i.param['id'], i.json),
    MarketingQr_domainRemove: async (i) =>
      c.livecodeController.domainRemove(i.user, i.param['id']),
    MarketingQr_list: async (i) => c.livecodeController.list(i.user, i.query),
    MarketingQr_create: async (i) =>
      c.livecodeController.create(i.user, i.json),
    MarketingQr_get: async (i) =>
      c.livecodeController.get(i.user, i.param['id']),
    MarketingQr_update: async (i) =>
      c.livecodeController.update(i.user, i.param['id'], i.json),
    MarketingQr_remove: async (i) =>
      c.livecodeController.remove(i.user, i.param['id']),
    MarketingQr_entry: async (i) =>
      c.livecodeController.entry(i.user, i.param['id'], i.json),
    MarketingQr_switchDomain: async (i) =>
      c.livecodeController.switchDomain(i.user, i.param['id'], i.json),
    MarketingQr_childCreate: async (i) =>
      c.livecodeController.childCreate(i.user, i.param['id'], i.json),
    MarketingQr_childUpdate: async (i) =>
      c.livecodeController.childUpdate(
        i.user,
        i.param['id'],
        i.param['childId'],
        i.json,
      ),
    MarketingQr_childRemove: async (i) =>
      c.livecodeController.childRemove(
        i.user,
        i.param['id'],
        i.param['childId'],
      ),
    MarketingQr_stats: async (i) =>
      c.livecodeController.stats(i.user, i.param['id'], i.query),
    MarketingQr_scans: async (i) =>
      c.livecodeController.scans(i.user, i.param['id'], i.query),
    AdminMarketingQr_list: async (i) =>
      c.livecodeController.adminList(i.user, i.query),
    AdminMarketingQr_disable: async (i) =>
      c.livecodeController.adminDisable(i.user, i.param['id'], i.json),

    // ---------- 出海导航（营销工具：分类 + 站点，默认数据由迁移写入） ----------
    OverseasNav_tree: async () => c.overseasNavController.tree(),
    AdminOverseasNav_tree: async (i) =>
      c.overseasNavController.adminTree(i.user),
    AdminOverseasNav_saveCategory: async (i) =>
      c.overseasNavController.saveCategory(i.user, i.json),
    AdminOverseasNav_removeCategory: async (i) =>
      c.overseasNavController.removeCategory(i.user, i.param['id']),
    AdminOverseasNav_saveItem: async (i) =>
      c.overseasNavController.saveItem(i.user, i.json),
    AdminOverseasNav_removeItem: async (i) =>
      c.overseasNavController.removeItem(i.user, i.param['id']),

    // ---------- 营销问卷与调研（营销工具：回收数据写入多维表格） ----------
    Survey_page: async (i) =>
      ok(await c.surveyController.page(i.user, i.query)),
    Survey_detail: async (i) =>
      ok(await c.surveyController.detail(i.user, i.param['id'])),
    Survey_create: async (i) =>
      ok(await c.surveyController.create(i.user, i.json)),
    Survey_update: async (i) =>
      ok(await c.surveyController.update(i.user, i.param['id'], i.json)),
    Survey_publish: async (i) =>
      ok(await c.surveyController.publish(i.user, i.param['id'])),
    Survey_close: async (i) =>
      ok(await c.surveyController.close(i.user, i.param['id'])),
    Survey_reopen: async (i) =>
      ok(await c.surveyController.reopen(i.user, i.param['id'])),
    Survey_remove: async (i) =>
      ok(await c.surveyController.remove(i.user, i.param['id'])),
    Survey_results: async (i) =>
      ok(await c.surveyController.results(i.user, i.param['id'], i.query)),

    // ---------- 答题小程序（题库与答题记录写入多维表格） ----------
    Quiz_site: async (i) => ok(await c.quizController.site(i.user)),
    Quiz_package: async (i) => ok(await c.quizController.package(i.user)),
    Quiz_saveSite: async (i) =>
      ok(await c.quizController.saveSite(i.user, i.json)),
    Quiz_banks: async (i) => ok(await c.quizController.banks(i.user)),
    Quiz_createBank: async (i) =>
      ok(await c.quizController.createBank(i.user, i.json)),
    Quiz_updateBank: async (i) =>
      ok(await c.quizController.updateBank(i.user, i.param['id'], i.json)),
    Quiz_publishBank: async (i) =>
      ok(await c.quizController.publishBank(i.user, i.param['id'])),
    Quiz_closeBank: async (i) =>
      ok(await c.quizController.closeBank(i.user, i.param['id'])),
    Quiz_reopenBank: async (i) =>
      ok(await c.quizController.reopenBank(i.user, i.param['id'])),
    Quiz_removeBank: async (i) =>
      ok(await c.quizController.removeBank(i.user, i.param['id'])),
    Quiz_questions: async (i) =>
      ok(await c.quizController.questions(i.user, i.param['id'])),
    Quiz_createQuestion: async (i) =>
      ok(await c.quizController.createQuestion(i.user, i.param['id'], i.json)),
    Quiz_updateQuestion: async (i) =>
      ok(
        await c.quizController.updateQuestion(
          i.user,
          i.param['id'],
          i.param['rowId'],
          i.json,
        ),
      ),
    Quiz_removeQuestion: async (i) =>
      ok(
        await c.quizController.removeQuestion(
          i.user,
          i.param['id'],
          i.param['rowId'],
        ),
      ),
    Quiz_aiGenerate: async (i) =>
      ok(await c.quizController.aiGenerate(i.user, i.param['id'], i.json)),
    Quiz_results: async (i) =>
      ok(await c.quizController.results(i.user, i.param['id'], i.query)),
    Quiz_rank: async (i) =>
      ok(await c.quizController.rank(i.user, i.param['id'], i.query)),
    Quiz_participants: async (i) =>
      ok(await c.quizController.participants(i.user, i.query)),
    Quiz_reviewParticipant: async (i) =>
      ok(
        await c.quizController.reviewParticipant(
          i.user,
          i.param['rowId'],
          i.json,
        ),
      ),

    // ---------- 平台管理员：生成 Skill ----------
    Admin_skillGeneratorCatalog: async (i) =>
      ok(await services.skillGenerator.catalog(i.user)),
    Admin_generateSkill: async (i) =>
      ok(
        await services.skillGenerator.generate(
          i.user,
          readValidated<GenerateSkillInput>(i.json),
        ),
      ),
    /** 模型服务 → API-MCP-Skill → Skill：任意登录账号可读平台生成的技能包清单。 */
    GeneratedSkill_list: async () => ok(await services.skillGenerator.list()),
  };

  /** CRM / BI 的处理器按 operationId 后缀直接对应控制器方法，参数顺序＝用户、路径参数、查询、请求体。 */
  const moduleHandlers = (
    prefix: string,
    controller: object,
  ): Record<string, Handler> => {
    const out: Record<string, Handler> = {};
    for (const operationId of Object.keys(endpoints)) {
      if (!operationId.startsWith(prefix)) continue;
      // 需要 Hono 上下文写响应头 / Cookie 的端点由调用方单独注册，这里不重复生成。
      if (operationId === 'Agent_switch') continue;
      const suffix = operationId.slice(prefix.length);
      const methodName = suffix.charAt(0).toLowerCase() + suffix.slice(1);
      const definition = endpointDefs[operationId];
      const paramNames = definition.path
        .split('/')
        .filter((segment) => segment.startsWith(':'))
        .map((segment) => segment.slice(1));
      out[operationId] = async (i) => {
        const fn = (
          controller as Record<string, (...args: unknown[]) => Promise<unknown>>
        )[methodName];
        if (typeof fn !== 'function') {
          throw new BusinessException(
            ErrorCode.BAD_REQUEST,
            `接口处理器缺失：${operationId}`,
          );
        }
        const args: unknown[] = [i.user];
        for (const name of paramNames) args.push(i.param[name]);
        if (Object.keys(definition.query.shape).length > 0) args.push(i.query);
        if (!definition.body.safeParse(undefined).success) args.push(i.json);
        const value = await fn.apply(controller, args);
        return {
          code: 0,
          message: 'ok',
          data: value === undefined ? null : value,
        };
      };
    }
    return out;
  };
  Object.assign(
    handlers,
    // 行业配置：平台管理员维护注册可选行业（list / save / remove）。
    moduleHandlers('AdminIndustry_', c.industryController),
    // AWBotDSH 提建议：任意登录账号提交，自动投递到平台管理员 AI 客服。
    moduleHandlers('Feedback_', c.feedbackController),
    // AWBotDSH 问题反馈：客户端报错上报（ClientError_）+ 后台合并列表（AdminAppIssue_，管理员）。
    moduleHandlers('ClientError_', c.appIssuesController),
    moduleHandlers('AdminAppIssue_', c.appIssuesController),
    moduleHandlers('Crm_', c.crmController),
    // Remote 设备绑定：发码 / 设备清单 / 解绑。
    moduleHandlers('RemoteBind_', c.remoteBindController),
    moduleHandlers('Bi_', c.biController),
    moduleHandlers('Insight_', c.insightController),
    moduleHandlers('InsightAsset_', c.insightAssetController),
    moduleHandlers('InsightCredit_', c.insightAssetController),
    moduleHandlers('InsightAnalysis_', c.insightAnalysisController),
    moduleHandlers('InsightModel_', c.insightAnalysisController),
    moduleHandlers('InsightRwa_', c.insightAnalysisController),
    moduleHandlers('InsightAgent_', c.insightAnalysisController),
    moduleHandlers('AgentDispatch_', c.agentDispatchController),
    moduleHandlers('PointDelegation_', c.pointsAccessController),
    moduleHandlers('LowCode_', c.lowcodeController),
    moduleHandlers('Okr_', c.okrController),
    // 租户 RBAC：子账号管理、当前账号授权上下文、操作日志。
    moduleHandlers('Rbac_', c.rbacController),
    moduleHandlers('Oa_', c.oaController),
    // 统一任务中心：列表 / 摘要 / 本人关闭 / 重开 / 机构收件箱 / 改派 / 接单。
    moduleHandlers('MyTask_', c.taskCenterController),
    // 派单规则：服务商负责人自助维护，平台管理员只读审计。
    moduleHandlers('TaskRule_', c.taskAssignmentController),
    // 账号级界面偏好（跨设备）：本轮承载驾驶舱「快捷导航」。
    moduleHandlers('UiPrefs_', c.uiPreferencesController),
    // 工作流：图编排 CRUD、发布、运行与运行详情。
    moduleHandlers('Workflow_', c.workflowController),
    moduleHandlers('Tp_', c.tpController),
    moduleHandlers('QuestionHall_', c.questionHallController),
    moduleHandlers('Im_', c.imController),
    moduleHandlers('SkillHub_', c.skillHubController),
    // 创意社区：面向用户的目录/运行/发布，与平台后台的审核、积分规则两组端点
    moduleHandlers('Community_', c.communityController),
    moduleHandlers('CommunityAdmin_', c.communityController),
    moduleHandlers('Hrm_', c.hrmController),
    // L2 项目 / 任务 / 工时（§5.2）
    moduleHandlers('Pj_', c.projectController),
    // 增长驾驶舱：OKR / 销售 / 交付 / 获客 / 客服 快照
    moduleHandlers('Growth_', c.growthController),
    // L2 ERP 进销存 + 应收应付（§5.4）
    moduleHandlers('Erp_', c.erpController),
    // 财务记账：科目/期初/凭证/账簿/报表/期末/出纳/资产/工资/预算/档案/发票台账/审计
    moduleHandlers('Accounting_', c.accountingController),
    // L3 营销技能库（§5.5）
    moduleHandlers('Mkt_', c.mktController),
    // SEO 工作台（营销工具）：契约 Seo_* 一一对应控制器方法
    moduleHandlers('Seo_', c.seoController),
    // GEO 运营增强：知识库 / 问题库蒸馏 / 投放任务 / 看板诊断
    moduleHandlers('GeoOps_', c.geoOpsController),
    // GEO 独立站建站器：企业侧 GeoSite_*（站点/内容/发布/域名/账单）与
    // 平台侧 GeoSiteAdmin_*（设置/台账/下线/统计）共用一个控制器。
    moduleHandlers('GeoSite_', c.geoSiteController),
    moduleHandlers('GeoSiteAdmin_', c.geoSiteController),
    // 站点 CMS：页面 / 菜单 / 内容库三组前缀各一个控制器——
    // 三块都有 list/create/remove，共用一个实例会让方法名互相覆盖。
    moduleHandlers('GeoSitePage_', c.geoSitePageController),
    moduleHandlers('GeoSiteMenu_', c.geoSiteMenuController),
    moduleHandlers('GeoSiteContent_', c.geoSiteContentController),
    // 模板库（区块另存 + 整页另存）单独一个前缀：与页面/内容同名方法会互相覆盖
    moduleHandlers('GeoSiteTemplate_', c.geoSiteTemplateController),
    // AI 社交：Key 准入 + DSH 社交插件入口（社交数据全部在 AIworkin 侧）
    moduleHandlers('AiSocial_', c.aiSocialController),
    // AI 获客（营销工具）：线索雷达/触达/档案/剧本/跟进/质检/看板
    moduleHandlers('Acquisition_', c.acquisitionController),
    // 企业微信原生 SCRM（营销工具）：客户/群/活码/群发/继承/SOP/合规/统计/侧边栏
    moduleHandlers('Scrm_', c.scrmController),
    // 微信服务号：用户绑定与平台设置/菜单/绑定管理/推送记录。
    moduleHandlers('WechatMp_', c.wechatMpController),
    moduleHandlers('WechatMpAdmin_', c.wechatMpController),
    // 用户版小程序：用户绑定 + 平台后台「小程序管理」（代码包台账 / 小程序码 / 内置包）。
    moduleHandlers('MiniProgram_', c.miniProgramController),
    // 知识付费小程序工具（工作台 → 建站管理）：用户侧管理端点。
    moduleHandlers('Kp_', c.knowledgePayController),
    moduleHandlers('MiniProgramAdmin_', c.miniProgramController),
    // 上门服务小程序工具：店主侧 Onsite_（店铺 / 主体凭据 / 出包发布），平台侧 OnsiteAdmin_（台账与参数）。
    moduleHandlers('Onsite_', c.onsiteController),
    moduleHandlers('OnsiteAdmin_', c.onsiteAdminController),
    // 租赁管理小程序：门店 / 租品 / 租单 / 验车 / 顾客 / 员工 / 统计。
    moduleHandlers('Rental_', c.rentalController),
    // 园区管理：站点 / 空间 / 租户 / 员工 / 审批 / 预约 / 工单 / 公告。
    moduleHandlers('Park_', c.parkController),
    // 电商小程序工具：店主侧 BrandMall_（店铺 / 主体凭据 / 商品 / 装修 / 出包发布 / 看板），
    // 平台侧 BrandMallAdmin_（店铺台账、停服、配额与预置快递）。
    moduleHandlers('BrandMall_', c.brandController),
    moduleHandlers('Takeout_', c.takeoutController),
    moduleHandlers('BrandMallAdmin_', c.brandAdminController),
    // 多店铺商城平台：市场运营方 Market_（市场/类目/入驻审核/店铺台账）与平台侧 MpAdmin_。
    // 商户后台 MpMerchant_ 不走这里：独立令牌通道，见 marketplace/mp.merchant.routes.ts。
    moduleHandlers('Market_', c.marketplaceController),
    moduleHandlers('MpAdmin_', c.marketplaceAdminController),
    // 建站工具启动设置：用户侧 ToolLaunch_（启动/停止/状态），平台侧 ToolLaunchAdmin_（口径与台账）。
    moduleHandlers('ToolLaunch_', c.toolLaunchController),
    moduleHandlers('ToolLaunchAdmin_', c.toolLaunchAdminController),
    // 小程序发布说明（源码分发包口径）：用户侧 MiniGuide_（按工具/通用说明），平台侧 MiniGuideAdmin_（正文维护）。
    moduleHandlers('MiniGuide_', c.miniGuideController),
    moduleHandlers('MiniGuideAdmin_', c.miniGuideAdminController),
    // 二次开发指引：平台侧只读真源 + 保存本站补充说明，全部要求平台管理员。
    moduleHandlers('DevGuideAdmin_', c.devGuideAdminController),
    // 卡密商城小程序工具：顾客端不在这里，走 app.ts 注册的 /api/public/card-shop 公开通道。
    moduleHandlers('CardShop_', c.cardShopController),
    moduleHandlers('ServiceMarket_', c.serviceMarketController),
    moduleHandlers('ServiceMarketAdmin_', c.serviceMarketAdminController),
    moduleHandlers('CardShopAdmin_', c.cardShopAdminController),
    // 快递寄件小程序工具：店主侧 Kuaidi_，平台侧 KuaidiAdmin_；C 端走 /api/public/kuaidi。
    moduleHandlers('Kuaidi_', c.kuaidiController),
    moduleHandlers('KuaidiAdmin_', c.kuaidiAdminController),
    moduleHandlers('Circle_', c.circleController),
    moduleHandlers('CircleAdmin_', c.circleAdminController),
    // 跑腿小程序工具：店主侧 Errand_，平台侧 ErrandAdmin_；顾客与骑手走 /api/public/errand。
    moduleHandlers('Errand_', c.errandController),
    moduleHandlers('ErrandAdmin_', c.errandAdminController),
    // 健康管理小程序工具：店主侧 Health_，平台侧 HealthAdmin_；C 端与医护通道走 app.ts 的 /api/public/health。
    moduleHandlers('Health_', c.healthWorkbenchController),
    moduleHandlers('HealthAdmin_', c.healthAdminController),
    // 数字人小程序工具：店主侧 Dh_（站点 / 渠道 / 会员 / 素材 / 合成 / 商城 / 分销 / 出包），
    // C 端与供应商回调走 app.ts 注册的 /api/public/digital-human 公开通道。
    moduleHandlers('Dh_', c.digitalHumanController),
    // 通用协作底座（§5.2）：评论/@/标签/收藏/资源链接
    moduleHandlers('Collab_', c.collabController),
    // §5.8 横切机制：各组都有 list/save/remove，因此按契约前缀分组注册。
    moduleHandlers('Webhook_', c.mechanismController.webhook),
    moduleHandlers('Import_', c.mechanismController.importer),
    moduleHandlers('Export_', c.mechanismController.exporter),
    moduleHandlers('Report_', c.mechanismController.report),
    moduleHandlers('Rule_', c.mechanismController.rule),
    moduleHandlers('Share_', c.mechanismController.share),
    moduleHandlers('Oidc_', c.mechanismController.oidc),
    moduleHandlers('AssetPolicy_', c.mechanismController.assetPolicy),
    moduleHandlers('Sync_', c.mechanismController.sync),
    moduleHandlers('Mechanism_', c.mechanismController.mechanism),
    moduleHandlers('Party_', c.partyController),
    moduleHandlers('Kb_', c.kbController),
    // 知识库服务：用户侧目录/条目/插件 manifest 与平台管理端共用同一控制器。
    moduleHandlers('KbSvc_', c.kbServiceController),
    moduleHandlers('AdminKbSvc_', c.kbServiceController),
    // 点状 AI（§10 P2-B）：通用能力 + 各模块点共用一个控制器，按 Ai_* 契约注册。
    moduleHandlers('Ai_', c.aiController),
    moduleHandlers('Platform_', c.platformController),
    // 模型广场：用户侧目录/试用/用量，平台侧上游与目录维护共用同一个控制器。
    moduleHandlers('Mp_', c.modelPlazaController),
    moduleHandlers('AdminMp_', c.modelPlazaController),
    // API 广场：按次接口目录与背靠背计量，用户侧 Ap_ / 平台侧 AdminAp_ 同一控制器。
    moduleHandlers('Ap_', c.apiPlazaController),
    moduleHandlers('AdminAp_', c.apiPlazaController),
    // 智能硬件：用户侧 Hw_（广场/设备/工具/授权）与平台管理端 AdminHw_ 共用一个控制器。
    moduleHandlers('Hw_', c.hardwareController),
    moduleHandlers('AdminHw_', c.hardwareController),
    moduleHandlers('Points_', c.pointsBillingController),
    // 附录 B 补齐项：权益配额 / 预约忙闲 / 邮件模板 / 页面助手 / 语音转写 / 报价 PDF /
    // 工时审计 / 促销码 / 售后状态机 / 服务评价 / 三方任务同步 / 条款留痕 /
    // 入职引导 / 更新日志 / 主体切换 / 使用埋点。
    moduleHandlers('Plan_', c.entitlementController),
    // 平台代理商：名录 / 档案 / 开户 / 切换 / 许可 / 后台维护；切换需要写会话 Cookie，单独接管。
    moduleHandlers('Agent_', c.agentController),
    {
      Agent_switch: (async (i) =>
        ok(await c.agentController.switch(i))) as Handler,
    },
    moduleHandlers('Apt_', c.appointmentController),
    moduleHandlers('MailTpl_', c.mailTemplateController),
    moduleHandlers('Assistant_', c.assistantController),
    moduleHandlers('Transcribe_', c.transcriptionController),
    moduleHandlers('Quote_', c.quotationDocumentController),
    moduleHandlers('TimeAudit_', c.timeAuditController),
    moduleHandlers('Promo_', c.promoController),
    // 时长卡（日卡 / 30 天卡）：用户侧目录/我的卡/兑换订单，平台侧规格维护与撤销。
    moduleHandlers('Card_', c.cardController),
    moduleHandlers('AdminCard_', c.adminCardController),
    moduleHandlers('AfterSales_', c.afterSalesController),
    moduleHandlers('Review_', c.reviewController),
    moduleHandlers('TaskSync_', c.taskSyncController),
    moduleHandlers('Terms_', c.termsController),
    moduleHandlers('Onboard_', c.onboardingController),
    moduleHandlers('Changelog_', c.changelogController),
    moduleHandlers('OrgCtx_', c.orgContextController),
    moduleHandlers('Usage_', c.usageController),
    // 平台升级：概览/升级包/分析/执行/备份/还原，全部要求平台管理员。
    moduleHandlers('AdminUpgrade_', c.upgradeController),
    // AI 编程：会话 / 暂存区审阅 / 导出补丁 / 在线应用（复用平台升级执行器）。
    moduleHandlers('AdminAiCode_', c.aiCodeController),
  );

  // 条款接受与埋点需要请求来源（IP / UA）：覆盖 moduleHandlers 的默认签名。
  Object.assign(handlers, {
    // 微信 H5 支付要上报真实用户 IP，契约默认签名不带 IP。
    Card_createCashOrder: async (i: Input) =>
      ok(await c.cardController.createCashOrder(i.user, i.json, i.ip)),
    Terms_accept: async (i: Input) =>
      ok(
        await c.termsController.accept(i.user, i.json, {
          ip: i.ip,
          userAgent: i.userAgent,
        }),
      ),
    Usage_track: async (i: Input) =>
      ok(await c.usageController.track(i.user, i.json, { ip: i.ip })),
  });

  // 内建应用里需要登录令牌的端点（AI 走模型设置、附件走 AIPDD 数字资产）：
  // moduleHandlers 不传 token，这里覆盖成显式处理器，参数顺序＝用户、路径参数、令牌、查询/请求体。
  // 请求体已由 Zod 契约校验过，这里只做类型收窄。
  Object.assign(handlers, {
    LowCode_aiFill: async (i) =>
      ok(
        await c.lowcodeController.aiFill(
          i.user,
          i.param['id'],
          i.token,
          readValidated<{ entityId: number; text: string }>(i.json),
        ),
      ),
    LowCode_aiAsk: async (i) =>
      ok(
        await c.lowcodeController.aiAsk(
          i.user,
          i.param['id'],
          i.token,
          readValidated<{ entityId: number; question: string }>(i.json),
        ),
      ),
    LowCode_aiSettings: async (i) =>
      ok(await c.lowcodeController.aiSettings(i.user, i.param['id'], i.token)),
    LowCode_aiChannels: async (i) =>
      ok(await c.lowcodeController.aiChannels(i.user, i.param['id'], i.token)),
    LowCode_aiModels: async (i) =>
      ok(
        await c.lowcodeController.aiModels(
          i.user,
          i.param['id'],
          i.token,
          readValidated<{ channelId: number }>(i.query),
        ),
      ),
    LowCode_assets: async (i) =>
      ok(
        await c.lowcodeController.assets(
          i.user,
          i.param['id'],
          i.token,
          i.query,
        ),
      ),
    LowCode_uploadAsset: async (i) =>
      ok(
        await c.lowcodeController.uploadAsset(
          i.user,
          i.param['id'],
          i.token,
          readValidated<{
            name: string;
            contentType: string;
            contentBase64: string;
            fieldKey: string;
          }>(i.json),
        ),
      ),
    // AI 预审要用审批人本人的登录令牌取模型渠道，moduleHandlers 不传 token，这里显式覆盖。
    Oa_preReview: async (i) =>
      ok(await c.oaController.preReview(i.user, i.param['id'], i.token)),
    // 获客：线索评分与质检要取用户绑定的上游模型凭证
    Acquisition_scoreLead: async (i) =>
      ok(
        await c.acquisitionController.scoreLead(
          i.user,
          i.param['id'],
          i.json,
          i.token,
        ),
      ),
    Acquisition_runQc: async (i) =>
      ok(await c.acquisitionController.runQc(i.user, i.json, i.token)),
    // 插件通道不带会话，只认 body 里的 5 分钟令牌（moduleHandlers 会把 user 当第一个参数）
    Acquisition_pluginPull: async (i) =>
      ok(await c.acquisitionController.pluginPull(i.json)),
    Acquisition_pluginReport: async (i) =>
      ok(await c.acquisitionController.pluginReport(i.json)),
    Acquisition_pluginReceipt: async (i) =>
      ok(await c.acquisitionController.pluginReceipt(i.user, i.json)),
  } satisfies Record<string, Handler>);

  registerCrmExportDownload(app, services);
  registerBiChatStream(app, services);

  // 路由匹配按注册顺序生效（Hono 不会让静态段自动压过 :param）：
  // 必须先注册静态路径，再注册带 :param 的兄弟路径，否则 `/customers/merge-preview`
  // 会被先注册的 `/customers/:id` 吃掉，参数退化成 "merge-preview"。
  const dynamicCount = (operationId: string) =>
    (endpointDefs[operationId]?.path ?? '')
      .split('/')
      .filter((seg) => seg.startsWith(':')).length;
  const orderedHandlers = Object.entries(handlers).sort(
    ([a], [b]) => dynamicCount(a) - dynamicCount(b),
  );

  for (const [operationId, handler] of orderedHandlers) {
    const definition = endpointDefs[operationId];
    const hasBody = !definition.body.safeParse(undefined).success;
    app.openapi(
      createRoute({
        method: definition.method,
        path: definition.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}'),
        operationId,
        tags: [
          operationId.startsWith('OpenApi_')
            ? 'OpenApi'
            : operationId.split('_')[0],
        ],
        request: {
          params: definition.params,
          query: definition.query,
          ...(hasBody
            ? {
                body: {
                  required: true,
                  content: { 'application/json': { schema: definition.body } },
                },
              }
            : {}),
        },
        responses: {
          200: {
            description: 'Success',
            content: { 'application/json': { schema: definition.response } },
          },
          400: errorResponse,
          401: errorResponse,
          403: errorResponse,
          404: errorResponse,
          409: errorResponse,
          500: errorResponse,
          413: errorResponse,
          422: errorResponse,
          503: errorResponse,
        },
      }),
      async (context) => {
        const input: Input = {
          user: context.get('user')!,
          param: validated(context, 'param'),
          query: validated(context, 'query'),
          json: hasBody ? validated(context, 'json') : {},
          // 只有真正用上游 Key 的端点才解析凭证：未绑定时其余端点照常可用（管理端本地查询不 403）
          token:
            operationId === 'AccessSetup_status' ||
            operationId === 'AccessSetup_capabilities' ||
            UPSTREAM_TOKEN_OPERATIONS.has(operationId)
              ? await upstreamTokenOrNull(context)
              : '',
          ip: String(
            context.req.header('x-forwarded-for') ||
              context.req.header('x-real-ip') ||
              '',
          )
            .split(',')[0]
            .trim()
            .slice(0, 64),
          userAgent: (context.req.header('user-agent') || '').slice(0, 300),
          context,
        };
        const result = await handler(input);
        return context.json(
          serializeResponse(definition.response, result),
          200,
        );
      },
    );
  }

  registerCsvExport(app, services);
  registerSkillHubDownload(app, services);
  registerGeneratedSkillDownload(app, services);
  registerContentUploads(app, services);
  registerKbSourceUpload(app, services);
  registerKbServiceRoutes(app, services);
  registerCommunityInputUpload(app, services);
  registerHardwareKitUpload(app, services);
  registerContentDigitalAssetUpload(app, services);
  registerContentAgentStream(app, services);
  registerContentSkillImport(app, services);
  registerUpgradePackageUpload(app, services);
  registerMiniProgramUploads(app, services);
  // 知识付费工具素材上传（封面/轮播图，账号内可用）。
  registerKnowledgePayUploads(app, services);
  // 数字人小程序工具后台素材上传（轮播/海报/图文封面/套餐图）。
  registerDigitalHumanUploads(app, services);
  registerMiniProgramBuiltinDownload(app, services);
  registerContentJobDownload(app, services);
  registerAiCodeRoutes(app, services);
  registerWorkflowRunStream(app, services);
  registerRpaChromeScreenshot(app, services);
}

/**
 * 本地 Chrome 会话步骤截图：字节走 OSS，但只经本接口按属主鉴权后回传（原图路径不直接暴露给页面）。
 * 二进制响应不是 JSON 契约，故单独登记。
 */
function registerRpaChromeScreenshot(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.get(
    '/enterprise/rpa/chrome/steps/:id/screenshot',
    async (context: Context<ApiEnv>) => {
      const user = context.get('user')!;
      const stepId = Number(context.req.param('id'));
      if (!Number.isInteger(stepId) || stepId <= 0) {
        throw new BusinessException(ErrorCode.BAD_REQUEST, '步骤 ID 不合法');
      }
      const shot = await services.rpaChrome.agent.readStepScreenshot(
        user,
        stepId,
      );
      return new Response(new Uint8Array(shot.bytes), {
        status: 200,
        headers: {
          'content-type': shot.contentType,
          'cache-control': 'private, max-age=300',
        },
      });
    },
  );
}

/**
 * 工作流运行流：SSE 不是 JSON 契约（响应是 text/event-stream），单独登记。
 * 事件：run（每次推一份完整运行快照）。到终态或「等待人工」收流，前端另有 runDetail 轮询兜底。
 */
function registerWorkflowRunStream(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.get(
    '/enterprise/workflows/runs/:runId/stream',
    (context: Context<ApiEnv>) => {
      const user = context.get('user')!;
      const runId = context.req.param('runId')!;
      return streamSSE(context, async (stream) => {
        const heartbeat = setInterval(() => {
          void stream.write(': ping\n\n').catch(() => undefined);
        }, SSE_HEARTBEAT_MS);
        try {
          await withoutRequestAbort(() =>
            services.workflow.streamRun(user, runId, async (event, data) => {
              await stream.writeSSE({ event, data: JSON.stringify(data) });
            }),
          );
        } catch (error) {
          const message =
            error instanceof BusinessException
              ? error.message
              : '运行流中断，请改用运行详情查询进度';
          await stream
            .writeSSE({ event: 'error', data: JSON.stringify({ message }) })
            .catch(() => undefined);
        } finally {
          clearInterval(heartbeat);
        }
      });
    },
  );
}

/** 数字资产上传：multipart（文件 + type/name/labels 字段），上传后立即登记到平台。 */
function registerContentDigitalAssetUpload(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.post(
    '/enterprise/content/digital-assets/upload',
    async (context: Context<ApiEnv>) => {
      const form = await context.req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '请选择要上传的资产文件',
        );
      }
      let labels: unknown = [];
      const rawLabels = form.get('labels');
      if (typeof rawLabels === 'string' && rawLabels.trim()) {
        try {
          labels = JSON.parse(rawLabels);
        } catch {
          labels = rawLabels.split(',');
        }
      }
      // 上传即打标要经模型网关取用户绑定凭证；没绑定也要能上传，取不到就按平台口径兜底。
      const token = await upstreamTokenOrNull(context).catch(() => '');
      const result =
        await services.controllers.contentController.uploadDigitalAsset(
          context.get('user')!,
          file,
          {
            type: form.get('type'),
            name: form.get('name'),
            labels,
          },
          token,
        );
      return context.json(result);
    },
  );
}

/** 技能包上传走 multipart（zip 二进制），不进 JSON 契约。 */
function registerContentSkillImport(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.post(
    '/enterprise/content/agent/skills/import',
    async (context: Context<ApiEnv>) => {
      const form = await context.req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '请选择要上传的 zip 技能包',
        );
      }
      const result = await services.controllers.contentController.importSkill(
        context.get('user')!,
        file,
      );
      return context.json(result);
    },
  );
}

/** 升级包上传走 multipart（zip 二进制），不进 JSON 契约。 */
function registerUpgradePackageUpload(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.post(
    '/enterprise/admin/upgrade/upload',
    async (context: Context<ApiEnv>) => {
      const form = await context.req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '请选择要上传的 zip 升级包',
        );
      }
      const version = form.get('version');
      const result = await services.controllers.upgradeController.upload(
        context.get('user')!,
        file,
        typeof version === 'string' ? version : '',
      );
      return context.json({ code: 0, message: 'ok', data: result });
    },
  );
}

/**
 * Agent 对话流：SSE 不是 JSON 契约（响应是 text/event-stream），单独登记。
 * 事件：delta / tool_start / tool_progress / tool_end / media / notice / done / error。
 *
 * 保活：图片、视频生成期间轮询要跑几分钟，中间一个字节都不写。
 * 反向代理会掐掉空闲连接（Next dev 的 proxyTimeout 默认 30 秒，Nginx 的
 * proxy_read_timeout 默认 60 秒），所以这里每 10 秒写一条 SSE 注释，工具运行中
 * 另外每 10 秒发一条 tool_progress。保活只影响「看得到进度」，
 * 这一轮的结论以落库为准，前端另有轮询兜底。
 */
function registerContentAgentStream(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.post(
    '/enterprise/content/agent/conversations/:id/messages',
    async (context: Context<ApiEnv>) => {
      const user = context.get('user')!;
      const token = await upstreamTokenOrNull(context);
      const id = context.req.param('id')!;
      const body = await context.req
        .json<Record<string, unknown>>()
        .catch(() => ({}));
      // 不把浏览器连接挂到这一轮上：生成动辄几分钟，断线不该把跑了一半的生成作废，
      // 只有「停止」（cancel 端点）能中断；跑完照常落库。请求级信号一并抹掉，
      // 否则出站调用仍会因为浏览器断开而集体中断。
      return streamSSE(context, async (stream) => {
        const emit = async (event: string, data: Record<string, unknown>) => {
          await stream.writeSSE({ event, data: JSON.stringify(data) });
        };
        const heartbeat = setInterval(() => {
          void stream.write(': ping\n\n').catch(() => undefined);
        }, SSE_HEARTBEAT_MS);
        try {
          await withoutRequestAbort(() =>
            services.controllers.contentController.streamAgent(
              user,
              token,
              id,
              body,
              emit,
            ),
          );
        } catch (error) {
          const message =
            error instanceof BusinessException
              ? error.message
              : '对话失败，请稍后重试';
          await emit('error', { message });
        } finally {
          clearInterval(heartbeat);
        }
      });
    },
  );
  app.post(
    '/enterprise/content/agent/conversations/:id/cancel',
    async (context: Context<ApiEnv>) => {
      const body: Record<string, unknown> = await context.req
        .json<Record<string, unknown>>()
        .catch(() => ({}));
      const runId = typeof body.runId === 'string' ? body.runId : undefined;
      const result = services.controllers.contentController.cancelAgent(
        context.get('user')!,
        context.req.param('id')!,
        runId,
      );
      return context.json(result);
    },
  );
}

/** 素材上传走 multipart，不进 JSON 契约：直接交给 AIPDD 数字资产云中转，返回公网直链。 */
function registerContentUploads(app: OpenAPIHono<ApiEnv>, services: Services) {
  app.post('/enterprise/content/uploads', async (context: Context<ApiEnv>) => {
    const form = await context.req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '请选择要上传的文件');
    }
    const result = await services.controllers.contentController.upload(
      context.get('user')!,
      await upstreamTokenOrNull(context),
      file,
    );
    return context.json({ code: 0, message: 'ok', data: result });
  });
}

/** 知识库投料：文件上传走 multipart（字节进本站 OSS 桶），不进 JSON 契约。 */
function registerKbSourceUpload(app: OpenAPIHono<ApiEnv>, services: Services) {
  app.post(
    '/enterprise/kb/sources/upload',
    async (context: Context<ApiEnv>) => {
      const form = await context.req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '请选择要上传的文件',
        );
      }
      const result = await services.controllers.kbController.uploadSource(
        context.get('user')!,
        file,
        {
          spaceId: form.get('spaceId'),
          kind: form.get('kind'),
          title: form.get('title'),
        },
      );
      return context.json({ code: 0, message: 'ok', data: result });
    },
  );
}

/**
 * 知识库服务：文件上传（multipart）与下载（二进制）都不进 JSON 契约。
 * 下载按登录态鉴权后回传字节，不向前端或插件暴露长期公开直链。
 */
function registerKbServiceRoutes(app: OpenAPIHono<ApiEnv>, services: Services) {
  app.post(
    '/enterprise/kb-service/admin/items/upload',
    async (context: Context<ApiEnv>) => {
      services.identity.requireAdmin(context.get('user')!);
      const form = await context.req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '请选择要上传的知识文件',
        );
      }
      const result = await services.kbService.upload(
        context.get('user')!.userId,
        file,
      );
      return context.json({ code: 0, message: 'ok', data: result });
    },
  );
  app.get(
    '/enterprise/kb-service/items/:id/file',
    async (context: Context<ApiEnv>) => {
      const id = Number(context.req.param('id'));
      if (!Number.isSafeInteger(id) || id <= 0) {
        throw new BusinessException(ErrorCode.BAD_REQUEST, '条目编号无效');
      }
      const result = await services.kbService.download(id);
      const filename = encodeURIComponent(result.fileName);
      const body = result.bytes.buffer.slice(
        result.bytes.byteOffset,
        result.bytes.byteOffset + result.bytes.byteLength,
      ) as ArrayBuffer;
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': result.mimeType || 'application/octet-stream',
          'Content-Length': String(result.bytes.byteLength),
          'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${filename}`,
        },
      });
    },
  );
}

/** 智能硬件开发包上传：multipart 不进 JSON 契约，字节进本站 OSS，返回元数据由 AdminHw_kitSave 落库。 */
function registerHardwareKitUpload(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.post(
    '/enterprise/hardware/admin/kits/upload',
    async (context: Context<ApiEnv>) => {
      services.identity.requireAdmin(context.get('user')!);
      const form = await context.req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '请选择要上传的开发包文件',
        );
      }
      const result = await services.hardware.adminKitUpload(
        context.get('user')!.userId,
        file,
      );
      return context.json({ code: 0, message: 'ok', data: result });
    },
  );
}

/** 用户版小程序小程序码上传：multipart 不进 JSON 契约，字节进本站 OSS，元数据由 Admin 端点落库。 */
function registerMiniProgramUploads(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.post(
    '/enterprise/admin/miniprogram/qrcode/upload',
    async (context: Context<ApiEnv>) => {
      services.identity.requireAdmin(context.get('user')!);
      const form = await context.req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '请选择要上传的小程序码图片',
        );
      }
      const result = await services.miniprogram.service.uploadQrcodeImage(
        context.get('user')!.userId,
        file,
      );
      return context.json({ code: 0, message: 'ok', data: result });
    },
  );
}

/** 知识付费工具的素材上传（封面/轮播图）：multipart 不进 JSON 契约，字节直落本站 OSS。 */
function registerKnowledgePayUploads(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.post(
    '/enterprise/knowledge-pay/media/upload',
    async (context: Context<ApiEnv>) => {
      const form = await context.req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '请选择要上传的图片素材',
        );
      }
      const result = await services.knowledgePay.service.uploadMedia(
        context.get('user')!.userId,
        file,
      );
      return context.json({ code: 0, message: 'ok', data: result });
    },
  );
}

const DH_MEDIA_EXT = /\.(png|jpe?g|webp|gif)$/i;
const DH_MEDIA_LIMIT = 10 * 1024 * 1024;

/** 数字人工具后台素材上传：multipart 不进 JSON 契约，只收图片，落站点自己的 OSS 目录。 */
function registerDigitalHumanUploads(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.post(
    '/enterprise/digital-human/media/upload',
    async (context: Context<ApiEnv>) => {
      const form = await context.req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '请选择要上传的图片',
        );
      }
      if (file.size > DH_MEDIA_LIMIT) {
        throw new BusinessException(
          ErrorCode.PAYLOAD_TOO_LARGE,
          `图片超过 ${DH_MEDIA_LIMIT / 1024 / 1024}MB 上限，请压缩后再传`,
        );
      }
      const ext = (DH_MEDIA_EXT.exec(file.name || '')?.[0] || '').toLowerCase();
      if (!ext) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '只支持 png/jpg/webp/gif 图片',
        );
      }
      const site = await services.digitalHuman.member.siteOfOwner(
        context.get('user')!.userId,
      );
      // 店主上传的素材进台账：桶里有条无账的字节，等于说"存储成本看不见"
      const uploaded = await services.systemAsset.put({
        ownerUserId: site.userId,
        path: `digital-human/media/${site.id}/${randomUUID()}${ext}`,
        bytes: Buffer.from(await file.arrayBuffer()),
        name: file.name,
        bizRef: `site:${site.id}`,
      });
      return context.json({
        code: 0,
        message: 'ok',
        data: { url: uploaded.url },
      });
    },
  );
}

/** 平台内置小程序包下载：返回 zip 字节（服务器 `update/miniprogram/*.zip`），不进 JSON 契约。 */
function registerMiniProgramBuiltinDownload(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.get(
    '/enterprise/admin/miniprogram/builtin/:file/download',
    async (context: Context<ApiEnv>) => {
      services.identity.requireAdmin(context.get('user')!);
      const { path, fileName } = await services.miniprogram.service.builtinFile(
        context.req.param('file')!,
      );
      const bytes = await readFile(path);
      const encoded = encodeURIComponent(fileName);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${encoded}"; filename*=UTF-8''${encoded}`,
        },
      });
    },
  );
}

const DOWNLOAD_EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/mp4': 'm4a',
};

/**
 * 内容创作产物下载：只按任务属主鉴权，字节由服务层从自有 OSS 回读或按直链代取。
 * 二进制响应不是 JSON 契约，故单独登记；文件名优先取台账名，其次取直链末段。
 */
function registerContentJobDownload(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.get(
    '/enterprise/content/jobs/:id/download',
    async (context: Context<ApiEnv>) => {
      const user = context.get('user')!;
      const id = context.req.param('id')!;
      const {
        bytes,
        name,
        url: sourceUrl,
      } = await services.controllers.contentController.downloadJob(user, id);
      let base = name.trim();
      if (!base && sourceUrl) {
        try {
          base = decodeURIComponent(
            new URL(sourceUrl).pathname.split('/').pop() || '',
          );
        } catch {
          base = '';
        }
      }
      if (!base) base = `content-${id}`;
      base = base.replace(/[^\w.-]/g, '_').slice(-80);
      const mime = mimeOf(base);
      const filename = /\.[a-z0-9]{2,5}$/i.test(base)
        ? base
        : `${base}.${DOWNLOAD_EXT_BY_MIME[mime] || 'bin'}`;
      const encoded = encodeURIComponent(filename);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(bytes.length),
          'Content-Disposition': `attachment; filename="${encoded}"; filename*=UTF-8''${encoded}`,
        },
      });
    },
  );
}

/**
 * 创意社区运行表单的图片输入：multipart 不进 JSON 契约，单独登记。
 * 与内容创作的素材上传不同——这里必须落**本站自己的桶**：
 * 后端取字节时要按本站 OSS 域校验主机（不能把运行入口开成任意外链代理），
 * 所以不能走 AIPDD 数字资产云中转的那条通道。
 */
function registerCommunityInputUpload(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.post(
    '/enterprise/community/uploads',
    async (context: Context<ApiEnv>) => {
      const form = await context.req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '请选择要上传的图片',
        );
      }
      const result = await services.controllers.communityController.uploadInput(
        context.get('user')!,
        {
          name: file.name,
          type: file.type,
          bytes: Buffer.from(await file.arrayBuffer()),
        },
      );
      return context.json({ code: 0, message: 'ok', data: result });
    },
  );
}

/** SkillHub 技能包下载返回 zip，不进 JSON 契约，单独登记。 */
function registerSkillHubDownload(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.get(
    '/enterprise/skillhub/skills/:slug/download',
    async (context: Context<ApiEnv>) => {
      const result = await services.controllers.skillHubController.download(
        context.get('user')!,
        context.req.param('slug')!,
      );
      const filename = encodeURIComponent(result.filename);
      const body = result.bytes.buffer.slice(
        result.bytes.byteOffset,
        result.bytes.byteOffset + result.bytes.byteLength,
      ) as ArrayBuffer;
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${filename}`,
        },
      });
    },
  );
}

/** 平台生成的 Skill 包下载：返回 zip，不进 JSON 契约，单独登记。 */
function registerGeneratedSkillDownload(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.get(
    '/enterprise/generated-skills/:id/download',
    async (context: Context<ApiEnv>) => {
      const result = await services.skillGenerator.download(
        context.req.param('id')!,
      );
      const filename = encodeURIComponent(result.filename || 'skill.zip');
      return new Response(new Uint8Array(result.bytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${filename}`,
        },
      });
    },
  );
}

/** CSV 导出返回 text/csv，不进 JSON 契约，单独登记。 */
function registerCsvExport(app: OpenAPIHono<ApiEnv>, services: Services) {
  app.get(
    '/enterprise/data-tables/:id/export',
    async (context: Context<ApiEnv>) => {
      const result = await services.controllers.dataTableController.exportCsv(
        context.get('user')!,
        context.req.param('id')!,
      );
      const encodedFilename = encodeURIComponent(result.filename);
      return new Response(result.content, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${encodedFilename}"; filename*=UTF-8''${encodedFilename}`,
        },
      });
    },
  );
}

/** CRM 导出文件下载：CSV 不是 JSON 契约，单独登记。 */
function registerCrmExportDownload(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  app.get(
    '/enterprise/crm/export-tasks/:id/download',
    async (context: Context<ApiEnv>) => {
      const result =
        await services.controllers.crmController.reportsService.download(
          context.get('user')!,
          context.req.param('id')!,
        );
      const content = toCsv(
        result.columns.map((item) => ({ key: item.key, label: item.label })),
        result.rows,
      );
      const filename = encodeURIComponent(result.fileName || 'crm-export.csv');
      return new Response(content, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${filename}`,
        },
      });
    },
  );
}

/** BI 智能问数流式输出：事件 status / result / error / done。 */
function registerBiChatStream(app: OpenAPIHono<ApiEnv>, services: Services) {
  app.post('/enterprise/bi/chat/stream', async (context: Context<ApiEnv>) => {
    const user = context.get('user')!;
    const body = await context.req
      .json<Record<string, unknown>>()
      .catch(() => ({}));
    return streamSSE(context, async (stream) => {
      const emit = async (event: string, data: Record<string, unknown>) => {
        await stream.writeSSE({ event, data: JSON.stringify(data) });
      };
      const heartbeat = setInterval(() => {
        void stream.write(': ping\n\n').catch(() => undefined);
      }, SSE_HEARTBEAT_MS);
      try {
        await withoutRequestAbort(() =>
          services.controllers.biController.chatService.stream(
            user,
            body,
            emit,
          ),
        );
      } finally {
        clearInterval(heartbeat);
      }
    });
  });
}
