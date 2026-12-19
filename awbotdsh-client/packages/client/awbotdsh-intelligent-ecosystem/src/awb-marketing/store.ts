import { readFile } from 'node:fs/promises'
import { storeFile } from './settings.ts'
import type { CounterKey, MarketingDatabase } from './types.ts'
import { isMissingOrInvalidJson, writeJsonFile } from '../shared/json-store.ts'

function emptyDatabase(): MarketingDatabase {
  return {
    version: 1,
    counters: {
      projects: 0,
      questions: 0,
      batches: 0,
      observations: 0,
      topics: 0,
      runs: 0,
      items: 0,
      geoEnterpriseKbs: 0,
      geoProductKbs: 0,
      geoQuestionLibraries: 0,
      geoDeliveryTasks: 0,
      geoTaskRuns: 0,
      geoTaskDiagnoses: 0,
      skills: 0,
      skillRuns: 0,
      artifacts: 0,
      navCategories: 0,
      navItems: 0,
      distributionContents: 0,
      distributionLogs: 0,
      articles: 0,
      articlePublishLogs: 0,
      loops: 0,
      seoProjects: 0,
      seoAudits: 0,
      seoAuditPages: 0,
      seoAuditIssues: 0,
      seoKeywords: 0,
      seoClusters: 0,
      seoTrackers: 0,
      seoRankKeywords: 0,
      seoRankSnapshots: 0,
      seoLinkProspects: 0,
      seoProgrammaticRuns: 0,
      seoProgrammaticPages: 0,
      seoIndexnowSubmissions: 0,
      seoBaiduSubmissions: 0,
      seoReports: 0,
      acqLeads: 0,
      acqEvidence: 0,
      acqOutreach: 0,
      acqProfiles: 0,
      acqProfileEvents: 0,
      acqPlaybooks: 0,
      acqFollowUps: 0,
      acqQcReviews: 0,
      acqTasks: 0,
      scrmContacts: 0,
      scrmTags: 0,
      scrmCodes: 0,
      scrmWelcomes: 0,
      scrmMass: 0,
      scrmSops: 0,
      scrmSensitiveWords: 0,
      scrmMaterials: 0,
      leads: 0,
      outreach: 0,
      followUps: 0,
      objectionRecords: 0,
      objectionPresets: 0,
      wechatArticles: 0,
    },
    projects: [],
    questions: [],
    batches: [],
    observations: [],
    topics: [],
    runs: [],
    geoEnterpriseKbs: [],
    geoProductKbs: [],
    geoQuestionLibraries: [],
    geoDeliveryTasks: [],
    geoTaskRuns: [],
    geoTaskDiagnoses: [],
    skills: [],
    skillRuns: [],
    artifacts: [],
    brandContext: null,
    navCategories: [],
    navItems: [],
    distributionContents: [],
    distributionLogs: [],
    articles: [],
    articlePublishLogs: [],
    capabilities: [],
    loops: [],
    seoProjects: [],
    seoAudits: [],
    seoAuditPages: [],
    seoAuditIssues: [],
    seoKeywords: [],
    seoClusters: [],
    seoTrackers: [],
    seoRankKeywords: [],
    seoRankSnapshots: [],
    seoLinkProspects: [],
    seoProgrammaticRuns: [],
    seoProgrammaticPages: [],
    seoIndexnowSubmissions: [],
    seoBaiduSubmissions: [],
    seoReports: [],
    acqLeads: [],
    acqEvidence: [],
    acqOutreach: [],
    acqProfiles: [],
    acqProfileEvents: [],
    acqPlaybooks: [],
    acqFollowUps: [],
    acqQcReviews: [],
    acqTasks: [],
    scrmContacts: [],
    scrmTags: [],
    scrmCodes: [],
    scrmWelcomes: [],
    scrmMass: [],
    scrmSops: [],
    scrmSensitiveWords: [],
    scrmMaterials: [],
    leads: [],
    outreach: [],
    followUps: [],
    objectionRecords: [],
    objectionPresets: [],
    wechatArticles: [],
  }
}

/** 读取旧文件时补齐缺失集合，避免结构演进后整库不可用。 */
function normalizeDatabase(raw: unknown): MarketingDatabase {
  const base = emptyDatabase()
  if (!raw || typeof raw !== 'object') return base
  const input = raw as Partial<MarketingDatabase>
  const counters = { ...base.counters, ...(input.counters || {}) }
  return {
    version: 1,
    counters,
    projects: Array.isArray(input.projects) ? input.projects : [],
    questions: Array.isArray(input.questions) ? input.questions : [],
    batches: Array.isArray(input.batches) ? input.batches : [],
    observations: Array.isArray(input.observations) ? input.observations : [],
    topics: Array.isArray(input.topics) ? input.topics : [],
    runs: Array.isArray(input.runs) ? input.runs : [],
    geoEnterpriseKbs: Array.isArray(input.geoEnterpriseKbs) ? input.geoEnterpriseKbs : [],
    geoProductKbs: Array.isArray(input.geoProductKbs) ? input.geoProductKbs : [],
    geoQuestionLibraries: Array.isArray(input.geoQuestionLibraries) ? input.geoQuestionLibraries : [],
    geoDeliveryTasks: Array.isArray(input.geoDeliveryTasks) ? input.geoDeliveryTasks : [],
    geoTaskRuns: Array.isArray(input.geoTaskRuns) ? input.geoTaskRuns : [],
    geoTaskDiagnoses: Array.isArray(input.geoTaskDiagnoses) ? input.geoTaskDiagnoses : [],
    skills: Array.isArray(input.skills) ? input.skills : [],
    skillRuns: Array.isArray(input.skillRuns) ? input.skillRuns : [],
    artifacts: Array.isArray(input.artifacts) ? input.artifacts : [],
    brandContext: input.brandContext && typeof input.brandContext === 'object' ? input.brandContext : null,
    navCategories: Array.isArray(input.navCategories) ? input.navCategories : [],
    navItems: Array.isArray(input.navItems) ? input.navItems : [],
    distributionContents: Array.isArray(input.distributionContents) ? input.distributionContents : [],
    distributionLogs: Array.isArray(input.distributionLogs) ? input.distributionLogs : [],
    articles: Array.isArray(input.articles) ? input.articles : [],
    articlePublishLogs: Array.isArray(input.articlePublishLogs) ? input.articlePublishLogs : [],
    capabilities: Array.isArray(input.capabilities) ? input.capabilities : [],
    loops: Array.isArray(input.loops) ? input.loops : [],
    seoProjects: Array.isArray(input.seoProjects) ? input.seoProjects : [],
    seoAudits: Array.isArray(input.seoAudits) ? input.seoAudits : [],
    seoAuditPages: Array.isArray(input.seoAuditPages) ? input.seoAuditPages : [],
    seoAuditIssues: Array.isArray(input.seoAuditIssues) ? input.seoAuditIssues : [],
    seoKeywords: Array.isArray(input.seoKeywords) ? input.seoKeywords : [],
    seoClusters: Array.isArray(input.seoClusters) ? input.seoClusters : [],
    seoTrackers: Array.isArray(input.seoTrackers) ? input.seoTrackers : [],
    seoRankKeywords: Array.isArray(input.seoRankKeywords) ? input.seoRankKeywords : [],
    seoRankSnapshots: Array.isArray(input.seoRankSnapshots) ? input.seoRankSnapshots : [],
    seoLinkProspects: Array.isArray(input.seoLinkProspects) ? input.seoLinkProspects : [],
    seoProgrammaticRuns: Array.isArray(input.seoProgrammaticRuns) ? input.seoProgrammaticRuns : [],
    seoProgrammaticPages: Array.isArray(input.seoProgrammaticPages) ? input.seoProgrammaticPages : [],
    seoIndexnowSubmissions: Array.isArray(input.seoIndexnowSubmissions) ? input.seoIndexnowSubmissions : [],
    seoBaiduSubmissions: Array.isArray(input.seoBaiduSubmissions) ? input.seoBaiduSubmissions : [],
    seoReports: Array.isArray(input.seoReports) ? input.seoReports : [],
    acqLeads: Array.isArray(input.acqLeads) ? input.acqLeads : [],
    acqEvidence: Array.isArray(input.acqEvidence) ? input.acqEvidence : [],
    acqOutreach: Array.isArray(input.acqOutreach) ? input.acqOutreach : [],
    acqProfiles: Array.isArray(input.acqProfiles) ? input.acqProfiles : [],
    acqProfileEvents: Array.isArray(input.acqProfileEvents) ? input.acqProfileEvents : [],
    acqPlaybooks: Array.isArray(input.acqPlaybooks) ? input.acqPlaybooks : [],
    acqFollowUps: Array.isArray(input.acqFollowUps) ? input.acqFollowUps : [],
    acqQcReviews: Array.isArray(input.acqQcReviews) ? input.acqQcReviews : [],
    acqTasks: Array.isArray(input.acqTasks) ? input.acqTasks : [],
    scrmContacts: Array.isArray(input.scrmContacts) ? input.scrmContacts : [],
    scrmTags: Array.isArray(input.scrmTags) ? input.scrmTags : [],
    scrmCodes: Array.isArray(input.scrmCodes) ? input.scrmCodes : [],
    scrmWelcomes: Array.isArray(input.scrmWelcomes) ? input.scrmWelcomes : [],
    scrmMass: Array.isArray(input.scrmMass) ? input.scrmMass : [],
    scrmSops: Array.isArray(input.scrmSops) ? input.scrmSops : [],
    scrmSensitiveWords: Array.isArray(input.scrmSensitiveWords) ? input.scrmSensitiveWords : [],
    scrmMaterials: Array.isArray(input.scrmMaterials) ? input.scrmMaterials : [],
    leads: Array.isArray(input.leads) ? input.leads : [],
    outreach: Array.isArray(input.outreach) ? input.outreach : [],
    followUps: Array.isArray(input.followUps) ? input.followUps : [],
    objectionRecords: Array.isArray(input.objectionRecords) ? input.objectionRecords : [],
    objectionPresets: Array.isArray(input.objectionPresets) ? input.objectionPresets : [],
    wechatArticles: Array.isArray(input.wechatArticles) ? input.wechatArticles : [],
  }
}

/**
 * 本地 JSON 数据库：进程内常驻，写操作串行化并原子落盘。
 * 所有路由与采集任务共用同一个实例，避免并发覆盖。
 */
export class MarketingStore {
  private data: MarketingDatabase | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: string = storeFile()) {}

  async init(): Promise<void> {
    try {
      this.data = normalizeDatabase(JSON.parse(await readFile(this.file, 'utf8')))
    } catch (error) {
      // 只有文件不存在或内容不是 JSON 才按空库初始化；权限、占用等读失败必须上抛，不能覆盖已有数据。
      if (!isMissingOrInvalidJson(error)) throw error
      this.data = emptyDatabase()
      await this.persist(this.data)
    }
  }

  /** 返回深拷贝，调用方修改不会污染内存库。 */
  snapshot(): MarketingDatabase {
    if (!this.data) throw new Error('营销数据库尚未初始化')
    return structuredClone(this.data)
  }

  /** 串行执行一次写事务；回调抛错时不落盘。 */
  async mutate<T>(work: (db: MarketingDatabase) => T | Promise<T>): Promise<T> {
    const task = this.queue.then(async () => {
      if (!this.data) throw new Error('营销数据库尚未初始化')
      const draft = structuredClone(this.data)
      const result = await work(draft)
      await this.persist(draft)
      this.data = draft
      return result
    })
    this.queue = task.then(() => undefined, () => undefined)
    return task
  }

  nextId(db: MarketingDatabase, key: CounterKey): number {
    const next = (db.counters[key] || 0) + 1
    db.counters[key] = next
    return next
  }

  private async persist(db: MarketingDatabase): Promise<void> {
    await writeJsonFile(this.file, db)
  }
}
