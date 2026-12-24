import { randomUUID } from 'node:crypto';
import { ok, text } from '../common/api';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { CurrentUser } from '../auth/current-user';
import { mimeOf } from './aipdd-asset.client';
import { ContentAssetService } from './asset-registry.service';
import { ContentModelSettingService } from './model-setting.service';
import { ContentAgentService, type StreamEmit } from './agent.service';
import { ContentAgentScheduleService } from './agent-schedule.service';
import { ContentAgentAssistantService } from './agent-assistant.service';
import type {
  AssistantHttpResponse,
  AssistantRequest,
} from './agent-assistant.channel';
import { ContentAgentLibraryService } from './agent-library.service';
import { ContentAgentConnectorService } from './agent-connectors.service';
import { ContentAgentSkillService } from './agent-skills.service';
import {
  buildAgentToolManifest,
  type ManifestWorkflow,
} from './agent-tool-manifest';
import { ContentJobService } from './content-job.service';
import { CanvasProjectService, type CanvasRunBody } from './canvas.service';
import { DigitalAssetService } from './digital-asset.service';
import { AssetShareService } from './asset-share.service';
import { AssetFolderService } from './asset-folder.service';
import type { SystemAssetService } from '../system-asset/system-asset.service';

/** 允许上传的素材类型：图片 / 视频 / 音频 / 文本（模型网关都要 URL，这里只做中转）。 */
const UPLOAD_EXT_KIND: Record<string, string> = {
  jpg: 'image',
  jpeg: 'image',
  png: 'image',
  webp: 'image',
  gif: 'image',
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  mp3: 'audio',
  wav: 'audio',
  m4a: 'audio',
  txt: 'text',
  md: 'text',
};

const UPLOAD_MAX_BYTES = 1024 * 1024 * 1024;

export class ContentController {
  constructor(
    private readonly settings: ContentModelSettingService,
    private readonly assets: ContentAssetService,
    private readonly agent: ContentAgentService,
    private readonly jobs: ContentJobService,
    private readonly digitalAssets: DigitalAssetService,
    private readonly library: ContentAgentLibraryService,
    private readonly schedules: ContentAgentScheduleService,
    private readonly assistants: ContentAgentAssistantService,
    private readonly assetShares: AssetShareService,
    private readonly folders: AssetFolderService,
    private readonly agentConnectors: ContentAgentConnectorService,
    private readonly agentSkills: ContentAgentSkillService,
    private readonly canvases: CanvasProjectService,
    private readonly systemAsset: SystemAssetService,
    /** 素材中转不再走 AIPDD 数字资产云：字节落本站 OSS 并入台账，AIPDD Key 因此不再必需。
     *  token 仍保留在 upload() 形参上（路由与契约未动），这里只是不再消费它。*/
    /** 已共享工作流工具目录（wf__）：工作流服务在 orgContext 之后构造，故以惰性回调注入 */
    private readonly workflowTools: (
      user: CurrentUser,
    ) => Promise<ManifestWorkflow[]> = () => Promise.resolve([]),
  ) {}

  async getSettings(user: CurrentUser, token?: string) {
    return ok(await this.settings.settings(user, token));
  }

  async saveSettings(
    user: CurrentUser,
    body: Record<string, unknown>,
    token?: string,
  ) {
    return ok(await this.settings.saveSettings(user, body, token));
  }

  async saveChannel(user: CurrentUser, body: Record<string, unknown>) {
    return ok(await this.settings.saveChannel(user, body));
  }

  async removeChannel(user: CurrentUser, id: string) {
    return ok(await this.settings.removeChannel(user, id));
  }

  async testChannel(
    user: CurrentUser,
    body: Record<string, unknown>,
    token?: string,
  ) {
    return ok(await this.settings.testChannel(user, body, token));
  }

  async models(
    user: CurrentUser,
    query: Record<string, unknown>,
    token?: string,
  ) {
    const channelId = Number(query.channelId || 0);
    return ok(await this.settings.models(user, channelId, token));
  }

  async listAssets(user: CurrentUser, query: Record<string, unknown>) {
    return ok(await this.assets.list(user, query));
  }

  async registerAsset(user: CurrentUser, id: string, token?: string) {
    return ok(await this.assets.retry(user, token, id));
  }

  // ---------- 内容创作任务 ----------

  async listJobs(user: CurrentUser, query: Record<string, unknown>) {
    return ok(await this.jobs.list(user, query));
  }

  async createJob(
    user: CurrentUser,
    token: string | undefined,
    body: Record<string, unknown>,
  ) {
    // 三个工作台要拿整批任务（生图最多 4 张）回填结果区；小工具卡片只要第一条
    if (text(body.source).trim() === 'studio') {
      return ok(
        await this.jobs.enqueue(user, token, body, { source: 'studio' }),
      );
    }
    return ok(await this.jobs.create(user, token, body));
  }

  async job(user: CurrentUser, id: string) {
    return ok(await this.jobs.get(user, id));
  }

  async cancelJob(user: CurrentUser, id: string) {
    return ok(await this.jobs.cancel(user, id));
  }

  async retryJob(user: CurrentUser, id: string) {
    return ok(await this.jobs.retry(user, id));
  }

  /** 成片下载：二进制响应不是 JSON 契约，路由层直接按附件头回字节。 */
  async downloadJob(user: CurrentUser, id: string) {
    return this.jobs.download(user, id);
  }

  // ---------- AI 画布（我的画布 / 三个工作台共用任务表） ----------

  async listCanvases(user: CurrentUser, query: Record<string, unknown>) {
    return ok(await this.canvases.list(user, query));
  }

  async createCanvas(user: CurrentUser, body: Record<string, unknown>) {
    return ok(await this.canvases.create(user, body));
  }

  async canvas(user: CurrentUser, id: string) {
    return ok(await this.canvases.get(user, id));
  }

  async saveCanvas(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.canvases.save(user, id, body));
  }

  async renameCanvas(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.canvases.rename(user, id, body));
  }

  async removeCanvas(user: CurrentUser, id: string) {
    return ok(await this.canvases.remove(user, id));
  }

  async runCanvasNode(
    user: CurrentUser,
    id: string,
    nodeId: string,
    body: Record<string, unknown>,
    token?: string,
  ) {
    return ok(
      await this.canvases.runNode(
        user,
        id,
        nodeId,
        body as CanvasRunBody,
        token,
      ),
    );
  }

  /** 把节点复制到另一张画布（撞 200 上限时的过渡能力）。 */
  async copyCanvasNode(
    user: CurrentUser,
    id: string,
    nodeId: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.canvases.copyNode(user, id, nodeId, body));
  }

  // ---------- Agent 技能 ----------

  /**
   * 统一工具 manifest（AI 底座 §4.3）：内置/业务/连接器/硬件/技能/插件一张表，
   * 权限人话与红线从契约词表派生；某一类读不到时只跳过那一类，不拖垮整张清单。
   */
  async agentTools(user: CurrentUser) {
    const [connectorTools, skills, hardwareTools, workflows] =
      await Promise.all([
        this.agentConnectors.toolSpecs(user).catch(() => []),
        this.agentSkills.list(user).catch(() => []),
        this.agent.hardwareToolSpecs(user).catch(() => []),
        this.workflowTools(user).catch(() => []),
      ]);
    return ok(
      buildAgentToolManifest({
        connectorTools,
        skills,
        hardwareTools,
        workflows,
      }),
    );
  }

  async listSkills(user: CurrentUser) {
    return ok(await this.agent.listSkills(user));
  }

  async toggleSkill(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.agent.toggleSkill(user, id, body));
  }

  async removeSkill(user: CurrentUser, id: string) {
    return ok(await this.agent.removeSkill(user, id));
  }

  async skillRevisions(user: CurrentUser, id: string) {
    return ok(await this.agent.skillRevisions(user, id));
  }

  async restoreSkill(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.agent.restoreSkill(user, id, body));
  }

  // ---------- Agent 专家（全站共用，创建人可删） ----------

  async listExperts(user: CurrentUser) {
    return ok(await this.agent.listExperts(user));
  }

  async createExpert(
    user: CurrentUser,
    token: string | undefined,
    body: Record<string, unknown>,
  ) {
    return ok(await this.agent.createExpert(user, token, body));
  }

  async removeExpert(user: CurrentUser, id: string) {
    return ok(await this.agent.removeExpert(user, id));
  }

  // ---------- MCP 连接器（内置一条本站 MCP Server） ----------

  async listConnectors(user: CurrentUser) {
    return ok(await this.agent.listConnectors(user));
  }

  async createConnector(user: CurrentUser, body: Record<string, unknown>) {
    return ok(await this.agent.createConnector(user, body));
  }

  async updateConnector(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.agent.updateConnector(user, id, body));
  }

  async removeConnector(user: CurrentUser, id: string) {
    return ok(await this.agent.removeConnector(user, id));
  }

  async testConnector(user: CurrentUser, body: Record<string, unknown>) {
    return ok(await this.agent.testConnector(user, body));
  }

  /** 上传 zip 技能包：包内 SKILL.md 必须存在，其余文本文件一并存下。 */
  async importSkill(user: CurrentUser, file: File) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!bytes.length) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '文件内容为空');
    }
    if (bytes.length > 5 * 1024 * 1024) {
      throw new BusinessException(ErrorCode.PAYLOAD_TOO_LARGE);
    }
    return ok(
      await this.agent.importSkill(user, bytes, file.name || 'skill.zip'),
    );
  }

  // ---------- Agent 会话与长期记忆 ----------

  async listConversations(user: CurrentUser) {
    return ok(await this.agent.listConversations(user));
  }

  async createConversation(user: CurrentUser, body: Record<string, unknown>) {
    return ok(await this.agent.createConversation(user, body));
  }

  async updateConversation(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.agent.updateConversation(user, id, body));
  }

  async removeConversation(user: CurrentUser, id: string) {
    return ok(await this.agent.removeConversation(user, id));
  }

  async messages(user: CurrentUser, id: string) {
    return ok(await this.agent.messages(user, id));
  }

  async memories(user: CurrentUser, personaId?: number) {
    return ok(await this.agent.memories(user, personaId));
  }

  async saveMemories(user: CurrentUser, body: Record<string, unknown>) {
    return ok(await this.agent.saveMemories(user, body));
  }

  // ---------- 数字分身（一个账号多个风格 + 人设，记忆共用一套） ----------

  async personas(user: CurrentUser) {
    return ok(await this.agent.listPersonas(user));
  }

  async createPersona(user: CurrentUser, body: Record<string, unknown>) {
    return ok(await this.agent.createPersona(user, body));
  }

  async updatePersona(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.agent.updatePersona(user, id, body));
  }

  async deletePersona(user: CurrentUser, id: string) {
    return ok(await this.agent.removePersona(user, id));
  }

  // ---------- Agent 资料库（数字资产里挑文档进来，供模型按问题检索） ----------

  async listLibrary(user: CurrentUser) {
    return ok(await this.library.list(user));
  }

  async libraryAdd(user: CurrentUser, body: Record<string, unknown>) {
    return ok(await this.library.add(user, body));
  }

  async libraryRemove(user: CurrentUser, id: string) {
    return ok(await this.library.remove(user, id));
  }

  async libraryNodes(user: CurrentUser, id: string) {
    return ok(await this.library.nodes(user, id));
  }

  async librarySearch(
    user: CurrentUser,
    token: string | undefined,
    body: Record<string, unknown>,
  ) {
    return ok(await this.library.search(user, token, body));
  }

  async libraryPublish(
    user: CurrentUser,
    token: string | undefined,
    body: Record<string, unknown>,
  ) {
    return ok(await this.library.publish(user, token, body));
  }

  async libraryDrafts(user: CurrentUser) {
    return ok(await this.library.drafts(user));
  }

  async libraryDraftDecide(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.library.decideDraft(user, id, body));
  }

  async listSchedules(user: CurrentUser) {
    return ok(await this.schedules.list(user));
  }

  async saveSchedule(user: CurrentUser, body: Record<string, unknown>) {
    return ok(await this.schedules.save(user, body));
  }

  async updateSchedule(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.schedules.update(user, id, body));
  }

  async removeSchedule(user: CurrentUser, id: string) {
    return ok(await this.schedules.remove(user, id));
  }

  async scheduleRuns(user: CurrentUser, id: string) {
    return ok(await this.schedules.runs(user, id));
  }

  async runScheduleNow(
    user: CurrentUser,
    token: string | undefined,
    id: string,
  ) {
    return ok(await this.schedules.runNow(user, id, token));
  }

  async listAssistantChannels(user: CurrentUser) {
    return ok(await this.assistants.list(user));
  }

  async saveAssistantChannel(user: CurrentUser, body: Record<string, unknown>) {
    return ok(await this.assistants.save(user, body));
  }

  async updateAssistantChannel(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.assistants.update(user, id, body));
  }

  async removeAssistantChannel(user: CurrentUser, id: string) {
    return ok(await this.assistants.remove(user, id));
  }

  async testAssistantChannel(user: CurrentUser, id: string) {
    return ok(await this.assistants.test(user, id));
  }

  async assistantMessages(user: CurrentUser, id: string) {
    return ok(await this.assistants.messages(user, id));
  }

  /** 第三方消息平台回调：原样返回平台要求的应答，不走统一信封。 */
  handleAssistantCallback(
    token: string,
    request: AssistantRequest,
  ): Promise<AssistantHttpResponse> {
    return this.assistants.handleCallback(token, request);
  }

  cancelAgent(user: CurrentUser, id: string, runId?: string) {
    return ok(this.agent.cancel(user, id, runId));
  }

  async digitalAssetList(user: CurrentUser, query: Record<string, unknown>) {
    return ok(await this.digitalAssets.list(user, query));
  }

  async digitalAssetStatus() {
    return ok(await this.digitalAssets.storageStatus());
  }

  async digitalAssetLabels(user: CurrentUser) {
    return ok(await this.digitalAssets.labels(user));
  }

  async tagDigitalAsset(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.digitalAssets.tag(user, id, body));
  }

  async uploadDigitalAsset(
    user: CurrentUser,
    file: File,
    fields: Record<string, unknown>,
    token?: string,
  ) {
    return ok(await this.digitalAssets.upload(user, file, fields, token));
  }

  async removeDigitalAsset(user: CurrentUser, id: string) {
    return ok(await this.digitalAssets.remove(user, id));
  }

  async extractDigitalAsset(
    user: CurrentUser,
    token: string | undefined,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.digitalAssets.extract(user, id, body, token));
  }

  async autoTagDigitalAsset(
    user: CurrentUser,
    token: string | undefined,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.digitalAssets.autoTag(user, id, body, token));
  }

  async similarDigitalAssets(
    user: CurrentUser,
    token: string | undefined,
    id: string,
    query: Record<string, unknown>,
  ) {
    return ok(await this.digitalAssets.similar(user, id, token, query));
  }

  async moderateDigitalAsset(user: CurrentUser, id: string) {
    return ok(await this.digitalAssets.moderate(user, id));
  }

  async presignDigitalAsset(user: CurrentUser, body: Record<string, unknown>) {
    return ok(await this.digitalAssets.presign(user, body));
  }

  async registerDigitalAsset(
    user: CurrentUser,
    body: Record<string, unknown>,
    token?: string,
  ) {
    return ok(await this.digitalAssets.registerUploaded(user, body, token));
  }

  async sharedAssets(user: CurrentUser) {
    return ok(await this.assetShares.list(user));
  }

  async shareTargets(user: CurrentUser) {
    return ok(await this.assetShares.targets(user));
  }

  async shareAsset(user: CurrentUser, body: Record<string, unknown>) {
    return ok(await this.assetShares.share(user, body));
  }

  async unshareAsset(user: CurrentUser, id: string) {
    return ok(await this.assetShares.unshare(user, id));
  }

  // ---------- 虚拟文件夹（数字资产分组与分享） ----------

  async assetFolders(user: CurrentUser, query: Record<string, unknown>) {
    return ok(await this.folders.list(user, query));
  }

  async sharedAssetFolders(user: CurrentUser) {
    return ok(await this.folders.shared(user));
  }

  async assetFolderTargets(user: CurrentUser) {
    return ok(await this.folders.targets(user));
  }

  async createAssetFolder(user: CurrentUser, body: Record<string, unknown>) {
    return ok(await this.folders.create(user, body));
  }

  async updateAssetFolder(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.folders.update(user, id, body));
  }

  async deleteAssetFolder(user: CurrentUser, id: string) {
    return ok(await this.folders.remove(user, id));
  }

  async assetFolderDetail(user: CurrentUser, id: string) {
    return ok(await this.folders.detail(user, id));
  }

  async addAssetFolderItems(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.folders.addItems(user, id, body));
  }

  async removeAssetFolderItem(user: CurrentUser, id: string, assetId: string) {
    return ok(await this.folders.removeItem(user, id, assetId));
  }

  async saveAssetFolderGrants(
    user: CurrentUser,
    id: string,
    body: Record<string, unknown>,
  ) {
    return ok(await this.folders.saveGrants(user, id, body));
  }

  async streamAgent(
    user: CurrentUser,
    token: string | undefined,
    id: string,
    body: Record<string, unknown>,
    emit: StreamEmit,
  ) {
    return this.agent.stream(user, token, id, body, emit);
  }

  /**
   * 素材上传：字节落本站 OSS 并入数字资产台账，返回模型网关可抓取的公网直链。
   *
   * 原先这里把字节中转给 AIPDD 数字资产云，下游（`UPLOAD_EXT_KIND` 注释、前端
   * `uploadResultSchema`、`content-media` 的 `imageUrls / video_url.url`）拿到的
   * 始终只有一个 URL，从不使用 AIPDD 资产 id，所以换成本站桶不切断任何链路；
   * 反过来还让这批字节进了台账（可计费、可按账号核对）。
   * 字节经应用服务器中转，仍受 bodyLimit（/enterprise/content/uploads = 1GB）约束。
   */
  async upload(user: CurrentUser, token: string | undefined, file: File) {
    const name = String(file.name || 'upload.bin');
    const ext = name.toLowerCase().split('.').pop() || '';
    const kind = UPLOAD_EXT_KIND[ext];
    if (!kind) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '仅支持 jpg / png / webp / gif / mp4 / mov / webm / mp3 / wav / m4a / txt / md 格式的素材',
      );
    }
    if (file.size > UPLOAD_MAX_BYTES) {
      throw new BusinessException(
        ErrorCode.PAYLOAD_TOO_LARGE,
        '文件超过 1GB 上限，请压缩或拆分后再上传',
      );
    }
    if (!file.size) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '文件内容为空');
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    // 对象键沿用历史前缀 assets/enterprise/{userId}/inputs，已发出的直链形状不变
    const uploaded = await this.systemAsset.put({
      ownerUserId: user.userId,
      path: `assets/enterprise/${user.userId}/inputs/${randomUUID()}.${ext}`,
      bytes,
      name,
      assetType: kind === 'text' ? undefined : kind,
      bizRef: 'content-input',
    });
    return {
      url: uploaded.url,
      name,
      size: file.size,
      contentType: mimeOf(name),
      kind,
    };
  }
}
