import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import type { ExternalKnowledgeInput, KnowledgeService } from './service.js'
import { list, messageOf, num, record, records, strOf, text } from './narrow.js'
import type { Entry } from './types.js'
import type { OnlineKb } from './online-kb.js'
import { decodeText, fileKind, unpackZip } from './import-files.js'
import { slug } from './storage-layout.js'

/**
 * 知识中心：本地知识库、云平台知识库与 P2P 知识库。
 * 平台内容走平台 HTTP（设备绑定）；P2P 知识包走本插件自己的 P2P 公共服务
 * `awbotdshP2P`（与大数据共用同一张 DHT 网，不访问外部控制面）。
 */

export interface P2PAdapter {
  status(): Promise<unknown>
  catalog(): Promise<unknown>
  publish(pack: Record<string, unknown>): Promise<unknown>
  fetchPack(packId: string, existingKeys?: string[]): Promise<unknown>
}

/** 本插件 P2P 公共服务的最小面（由 src/p2p/service.ts 实现）。 */
interface KnowledgeP2P {
  node(): { peerId: string; peers: number } | null
  publishKnowledgePack(pack: { packId: string; title: string; description?: string; industry?: string; visibility?: 'PUBLIC' | 'ORG'; orgIdHash?: string; tags?: string[]; entries: Array<{ id: string; title: string; body: string; type?: string; project?: string; tags?: string[] }> }): Promise<{ packId: string; version: number; stored: number }>
  findKnowledgePack(packId: string): Promise<{ packId: string; title: string; visibility?: 'PUBLIC' | 'ORG'; orgIdHash?: string; entries: Array<{ id: string; title: string; body: string; type?: string; project?: string; tags?: string[] }> } | null>
  listKnowledgePacks(limit?: number): Promise<Array<{
    packId: string
    title: string
    industry: string
    visibility: string
    orgIdHash: string
    entryCount: number
    version: number
    updatedAt: number
  }>>
}

/** 组织哈希的规范口径：平台与 P2P 服务登记成员、密钥时必须用同一算法。 */
export function orgIdHashOf(orgType: string, orgUserId: string): string {
  return createHash('sha256').update(`awbotdsh:${orgType}:${orgUserId}`).digest('hex').slice(0, 32)
}

/**
 * 本插件自有 P2P 服务的知识包适配器。
 * 不发起任何网络请求，直接调用 `awbotdshP2P`；未启动时如实报告。
 * 服务在知识库装配之后才挂载，因此按调用时读取，而不是构造时快照。
 */
export class LocalP2PAdapter implements P2PAdapter {
  constructor(private readonly resolve: () => KnowledgeP2P | null) {}

  private get p2p(): KnowledgeP2P | null {
    return this.resolve()
  }

  // oxlint-disable-next-line typescript/require-await -- P2PAdapter.status 契约返回 Promise
  async status(): Promise<unknown> {
    if (!this.p2p) return { connected: false, error: 'P2P 尚未启动：请稍后重试' }
    const node = this.p2p.node()
    return node ? { connected: true, peerId: node.peerId, peers: node.peers } : { connected: false, error: 'P2P 节点未就绪' }
  }

  async catalog(): Promise<unknown> {
    if (!this.p2p) return { packs: [], count: 0 }
    const packs = await this.p2p.listKnowledgePacks()
    return { packs: packs.map(pack => ({ pack_id: pack.packId, title: pack.title, industry: pack.industry, visibility: pack.visibility, org_id_hash: pack.orgIdHash || '', entry_count: pack.entryCount, revision: pack.version, updated_at: pack.updatedAt })), count: packs.length }
  }

  async publish(pack: Record<string, unknown>): Promise<unknown> {
    if (!this.p2p) throw new Error('P2P 尚未启动：请稍后重试')
    const entries = records(pack.entries).map((entry) => {
      const meta = record(entry.meta)
      return {
        id: strOf(entry.entry_id),
        title: strOf(entry.title),
        body: strOf(entry.content),
        type: strOf(meta.type) || 'note',
        project: strOf(meta.project),
        tags: list(meta.tags).map(strOf),
      }
    })
    return this.p2p.publishKnowledgePack({
      packId: strOf(pack.pack_id),
      title: strOf(pack.title),
      description: strOf(pack.description),
      industry: strOf(pack.industry),
      visibility: pack.visibility === 'ORG' ? 'ORG' : 'PUBLIC',
      orgIdHash: strOf(pack.org_id_hash),
      tags: list(pack.tags).map(strOf),
      entries,
    })
  }

  /** 直接按知识包 ID 从本机 P2P 取回条目，不需要下载/导入两段式交接。 */
  async fetchPack(packId: string): Promise<unknown> {
    if (!this.p2p) throw new Error('P2P 尚未启动：请稍后重试')
    const pack = await this.p2p.findKnowledgePack(packId)
    if (!pack) throw new Error(`知识包 ${packId} 不存在、已过期或尚未同步到本机`)
    return {
      pack_id: packId,
      revision: 1,
      visibility: pack.visibility,
      org_id_hash: pack.orgIdHash || '',
      entries: pack.entries.map(entry => ({ ...entry, industry: '' })),
    }
  }
}

type PlatformItem = { topic: Record<string, unknown>; system: Record<string, unknown>; item: Record<string, unknown> }

/** 导入交付记录器：由大数据服务实现；大数据不可用时缺省为空实现。 */
export interface ImportLogger {
  record(input: { pack_id: string; revision?: number; target_kb?: string; entries?: number; status?: string; error?: string }): unknown
}

/**
 * 知识中心的 P2P 参与开关：用户同意「我为人人，人人为我」后才允许下载与发布知识包。
 * 开关存于环境级 P2P 配置（contributeBack），与大数据回流共用同一份设置。
 */
export interface P2PParticipation {
  read(): { contributed: boolean }
  set(contributed: boolean): Promise<unknown>
}

export class KnowledgeCenter {
  constructor(
    private readonly service: KnowledgeService,
    private readonly online: OnlineKb,
    private readonly p2p: P2PAdapter = new LocalP2PAdapter(() => null),
    private readonly importLog: ImportLogger | null = null,
    private readonly participation: P2PParticipation | null = null,
  ) {}

  private entries(): Entry[] {
    return [...this.service.store.entries.values()].filter(entry => !entry.archived)
  }

  /** P2P 参与是否已同意；未注入开关时视为未同意。 */
  private consented(): boolean {
    return this.participation?.read().contributed === true
  }

  /** 同意或退出「参与知识共享网络」。 */
  async setParticipation(contributed: boolean) {
    if (!this.participation) throw new Error('P2P 配置不可用：请先启动 awbotdsh-api-link 插件')
    await this.participation.set(contributed)
    return this.participation.read()
  }

  /** 下载与发布前必须同意，未同意时抛出可行动错误。 */
  private requireConsent(): void {
    if (!this.consented()) {
      throw new Error('参与知识共享网络后才能下载或发布知识包：请在知识中心勾选「参与知识共享（我为人人，人人为我）」，本机将承担做种义务')
    }
  }

  async state() {
    const platform = await this.online.status(await this.online.listSpaces().catch(() => []))
    const p2p = await this.p2p.status().catch((error: unknown) => ({ connected: false, error: messageOf(error) || strOf(error) }))
    const entries = this.entries()
    return {
      platform,
      p2p: { ...record(p2p), consented: this.consented() },
      local: {
        entries: entries.length,
        projects: [...new Set(entries.map(entry => entry.project).filter(Boolean))].slice(0, 100),
      },
    }
  }

  localEntries(query = '') {
    const keyword = query.trim().toLowerCase()
    return this.entries()
      .filter(entry => !keyword || [entry.title, entry.project, ...entry.tags].join(' ').toLowerCase().includes(keyword))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 300)
      .map(entry => ({
        id: entry.id,
        title: entry.title,
        type: entry.type,
        tags: entry.tags,
        project: entry.project,
        updatedAt: entry.updatedAt,
        chars: entry.body.length,
      }))
  }

  platformCatalog() {
    return this.online.serviceManifest()
  }

  /**
   * 我的知识库：我可见的全部平台知识空间，按可见范围分组。
   * 平台知识服务（kb-service）是另一类只读内容，不在此列表。
   * - personal：个人空间（PRIVATE，仅本人）
   * - org：组织空间（ORG，企业/服务商成员可见）
   * - shared：已共享（SHARED/PUBLIC，指定范围或全站可读）
   */
  async mySpaces() {
    const spaces = records(await this.online.listSpaces())
    return spaces.map(space => ({
      id: space.id,
      name: space.name,
      description: space.description,
      scopeType: strOf(space.scopeType),
      visibility: strOf(space.visibility) || 'PRIVATE',
      ownerUserId: space.ownerUserId,
      pageCount: space.pageCount,
      updatedAt: space.updatedAt,
    }))
  }

  /** 兼容旧接口：只返回组织（ORG）空间。 */
  async internalSpaces() {
    return (await this.mySpaces()).filter(space => space.visibility === 'ORG')
  }

  async spacePages(spaceId: number) {
    const data = record(await this.online.listPages(spaceId))
    const rows = records(data.list)
    return { list: rows.filter(page => page.status === 'PUBLISHED') }
  }

  private platformItems(manifest: unknown): PlatformItem[] {
    const rows: PlatformItem[] = []
    for (const topic of records(record(manifest).topics)) {
      for (const system of records(topic.systems)) {
        for (const item of records(system.items)) rows.push({ topic, system, item })
      }
    }
    return rows
  }

  async syncPlatform(input: { itemIds?: number[]; project?: string } = {}) {
    const manifest = await this.online.serviceManifest()
    const wanted = new Set((input.itemIds || []).map(Number))
    const items = this.platformItems(manifest).filter(row => !wanted.size || wanted.has(Number(row.item.id)))
    const inputs: ExternalKnowledgeInput[] = []
    const errors: string[] = []
    let downloaded = 0
    for (const row of items) {
      try {
        const bytes = await this.online.platformFile(Number(row.item.id))
        downloaded += 1
        await this.collectPlatformItem(row, bytes, inputs)
      } catch (error) {
        errors.push(`${strOf(row.topic.name)}/${strOf(row.system.name)}/${strOf(row.item.title) || text(row.item.id)}：${messageOf(error) || strOf(error)}`)
      }
    }
    const imported = await this.service.importExternal(inputs, { project: input.project })
    return { downloaded, files: inputs.length, imported, errors }
  }

  private async collectPlatformItem(row: PlatformItem, bytes: Buffer, inputs: ExternalKnowledgeInput[]) {
    const topicName = strOf(row.topic.name) || '平台知识库'
    const systemName = strOf(row.system.name) || '未分类'
    const project = `${topicName} / ${systemName}`
    const item = row.item
    const fileName = strOf(item.fileName) || strOf(item.title) || `item-${text(item.id)}`
    if (/\.zip$/i.test(fileName)) {
      try {
        const files = unpackZip(bytes)
        const texts = files.filter(file => fileKind(file.path) === 'text' && !file.attachment)
        if (texts.length) {
          for (const file of texts) {
            try {
              const body = decodeText(Buffer.from(file.data, 'base64'))
              inputs.push({
                title: path.posix.basename(file.path),
                body,
                tags: ['平台知识库', topicName, systemName],
                type: 'note',
                project,
                source: `platform:${num(row.topic.id)}:${num(row.system.id)}:${text(item.id)}`,
                sourceTitle: `${project} / ${fileName}`,
                sourceRef: `platform:item:${text(item.id)}:${file.path}`,
              })
            } catch {
              // 非文本条目按附件保存，不阻断整个知识包
              await this.saveAttachment(topicName, systemName, file.path, Buffer.from(file.data, 'base64'), inputs, item, project)
            }
          }
          return
        }
      } catch {
        // ZIP 无法展开时按普通附件处理
      }
    }
    const kind = fileKind(fileName)
    const textual = kind === 'text' || /^text\//i.test(strOf(item.mimeType))
    if (textual) {
      try {
        const body = decodeText(bytes)
        inputs.push({
          title: strOf(item.title) || fileName,
          body,
          tags: ['平台知识库', topicName, systemName],
          type: 'note',
          project,
          source: `platform:${num(row.topic.id)}:${num(row.system.id)}:${text(item.id)}`,
          sourceTitle: `${project} / ${fileName}`,
          sourceRef: `platform:item:${text(item.id)}:${fileName}`,
        })
        return
      } catch {
        // 编码不支持时按附件保存
      }
    }
    await this.saveAttachment(topicName, systemName, fileName, bytes, inputs, item, project)
  }

  private async saveAttachment(
    topicName: string,
    systemName: string,
    fileName: string,
    bytes: Buffer,
    inputs: ExternalKnowledgeInput[],
    item: Record<string, unknown>,
    project: string,
  ) {
    const safe = path.posix.basename(fileName).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120) || 'file'
    const relative = path.posix.join('sources', 'center', slug(topicName), slug(systemName), safe)
    const target = this.service.store.local(relative)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, bytes)
    inputs.push({
      title: strOf(item.title) || fileName,
      body: `# ${strOf(item.title) || fileName}\n\n${strOf(item.description)}\n\n文件已下载到本地：\`${relative}\`\n\n文件大小：${bytes.length} 字节`,
      tags: ['平台知识库', '附件', topicName, systemName],
      type: 'note',
      project,
      source: `platform:file:${relative}`,
      sourceTitle: `${project} / ${fileName}`,
      sourceRef: `platform:item:${text(item.id)}:${relative}`,
    })
  }

  /** 从云端同步我的知识库页面到本地（可按空间筛选；默认全部可见空间）。 */
  async syncMine(input: { spaceIds?: number[]; project?: string } = {}) {
    const spaces = await this.mySpaces()
    const wanted = new Set((input.spaceIds || []).map(Number))
    const selected = spaces.filter(space => !wanted.size || wanted.has(num(space.id)))
    const inputs: ExternalKnowledgeInput[] = []
    const errors: string[] = []
    let pages = 0
    for (const space of selected) {
      const spaceName = strOf(space.name)
      const spaceId = num(space.id)
      try {
        const rows: Record<string, unknown>[] = []
        for (let page = 1; page <= 20; page += 1) {
          const listed = record(await this.online.listPages(spaceId, page, 200))
          const pageRows = records(listed.list)
          rows.push(...pageRows)
          const total = num(listed.total)
          if (pageRows.length < 200 || rows.length >= total) break
        }
        for (const row of rows) {
          try {
            const detail = record(await this.online.readPage(num(row.id)))
            inputs.push({
              title: strOf(detail.title) || strOf(row.title) || '内部知识页',
              body: strOf(detail.body),
              tags: ['内部共享', spaceName],
              type: 'note',
              project: spaceName,
              source: `platform:internal:${spaceId}:${text(row.id)}`,
              sourceTitle: `${spaceName} / ${strOf(detail.title) || strOf(row.title)}`,
              sourceRef: `platform:internal:${spaceId}:${text(row.id)}`,
            })
            pages += 1
          } catch (error) {
            errors.push(`${spaceName} / ${strOf(row.title) || text(row.id)}：${messageOf(error) || strOf(error)}`)
          }
        }
      } catch (error) {
        errors.push(`${spaceName}：${messageOf(error) || strOf(error)}`)
      }
    }
    const imported = await this.service.importExternal(inputs, { project: input.project })
    return { spaces: selected.length, pages, imported, errors }
  }

  /** 把本地选中的知识同步到云端任一可见空间（个人/组织/已共享）。 */
  async shareToCloud(input: { spaceId: number; entryIds: string[] }) {
    const space = records(await this.online.listSpaces()).find(row => num(row.id) === input.spaceId)
    if (!space) throw new Error('目标知识库不存在或无权访问')
    const ids = [...new Set(input.entryIds)]
    if (!ids.length) throw new Error('请选择要分享的知识')
    const pages: Record<string, unknown>[] = []
    const errors: string[] = []
    for (const id of ids) {
      const entry = this.service.store.entries.get(id)
      if (!entry) {
        errors.push(`${id}：本地知识不存在`)
        continue
      }
      try {
        const page = record(await this.online.writePage({
          spaceId: num(space.id),
          slug: `kb-${entry.id}`,
          type: entry.type === 'note' ? 'SUMMARY' : entry.type === 'project' ? 'SYNTHESIS' : 'CONCEPT',
          title: entry.title,
          body: entry.body,
          frontmatter: { tags: entry.tags, project: entry.project || '', source: 'awbotdsh-knowledge', entryId: entry.id },
          status: 'PUBLISHED',
          sourceIds: [],
        }))
        pages.push({ entryId: id, pageId: page.id, title: strOf(page.title) || entry.title })
      } catch (error) {
        errors.push(`${entry.title}：${messageOf(error) || strOf(error)}`)
      }
    }
    return { shared: pages.length, pages, errors }
  }

  async ensureInternalSpace() {
    const me = record(await this.online.me())
    const spaces = records(await this.online.listSpaces())
    const existing = spaces.find(space => space.visibility === 'ORG')
    if (existing) return existing
    const identities = list(me.identities).map(strOf)
    const orgType = identities.includes('SERVICE_PROVIDER') ? 'PROVIDER'
      : me.enterprise || identities.includes('ENTERPRISE_USER') ? 'ENTERPRISE' : ''
    if (!orgType) throw new Error('当前账号没有企业或服务商身份，无法创建内部共享知识库')
    return this.online.createSpace({
      name: '内部共享知识库',
      description: '企业/服务商内部共享知识',
      scopeType: orgType,
      orgType,
      orgUserId: me.userId,
      visibility: 'ORG',
    })
  }

  async publishIndustry(input: {
    entryIds: string[]
    title: string
    description?: string
    industry: string
    visibility: 'PUBLIC' | 'ORG'
    orgType?: 'ENTERPRISE' | 'PROVIDER'
    orgUserId?: string
    tags?: string[]
    legalConfirm?: boolean
  }) {
    this.requireConsent()
    if (input.legalConfirm !== true) {
      throw new Error('分享前需确认内容来源合法、拥有分享权且不含敏感信息')
    }
    const entries = [...new Set(input.entryIds)]
      .map(id => this.service.store.entries.get(id))
      .filter((entry): entry is Entry => Boolean(entry))
    if (!entries.length) throw new Error('请选择要分享的本地知识')
    const title = input.title.trim()
    if (!title) throw new Error('请填写知识包标题')
    const industry = input.industry.trim()
    if (!industry) throw new Error('请填写行业分类')
    let orgType = input.orgType
    let orgUserId = input.orgUserId
    if (input.visibility === 'ORG') {
      if (!orgType || !orgUserId) {
        const me = record(await this.online.me())
        orgType = Array.isArray(me.identities) && list(me.identities).map(strOf).includes('SERVICE_PROVIDER') ? 'PROVIDER' : 'ENTERPRISE'
        orgUserId = strOf(me.userId)
      }
      if (!orgUserId) throw new Error('内部共享需要企业/服务商组织身份')
    }
    // 内容指纹进 pack_id：同选择同内容幂等，内容变了就是新包，避免 revision 冲突。
    const fingerprint = entries.map(entry => `${entry.id}:${entry._bodyHash || entry.updatedAt}`).join('|')
    const packId = 'kb-' + createHash('sha256').update(`${title}:${fingerprint}`).digest('hex').slice(0, 24)
    return this.p2p.publish({
      pack_id: packId,
      revision: 1,
      title,
      industry,
      visibility: input.visibility,
      org_id_hash: input.visibility === 'ORG' ? orgIdHashOf(orgType || '', orgUserId || '') : '',
      source_kb: 'awbotdsh-knowledge',
      entries: entries.map(entry => ({
        entry_id: entry.id,
        title: entry.title,
        content: entry.body,
        industry,
        meta: {
          tags: [...new Set([...entry.tags, ...(input.tags || [])])].slice(0, 12),
          type: entry.type,
          project: entry.project || '',
          updatedAt: entry.updatedAt,
          description: input.description || '',
        },
      })),
      source: {
        source_type: 'own_business',
        collection_method: '用户从本地知识库显式分享到知识中心',
        source_urls: [],
        legal_confirm: true,
      },
    })
  }

  /** 本机组织哈希；没有企业/服务商身份时为空。 */
  private async myOrgHash(): Promise<string> {
    try {
      const me = record(await this.online.me())
      const orgUserId = strOf(me.userId)
      if (!orgUserId) return ''
      const orgType = list(me.identities).map(strOf).includes('SERVICE_PROVIDER') ? 'PROVIDER' : 'ENTERPRISE'
      return orgIdHashOf(orgType, orgUserId)
    } catch {
      return ''
    }
  }

  async industryCatalog() {
    const data = record(await this.p2p.catalog())
    const mine = await this.myOrgHash()
    // ORG 知识包只对同一组织成员可见；本机没有组织身份时一律不展示（失败即关闭）。
    const packs = records(data.packs).filter((pack) => {
      if (strOf(pack.visibility) !== 'ORG') return true
      const org = strOf(pack.org_id_hash)
      return Boolean(org && mine && org === mine)
    })
    return { ...data, packs, count: packs.length }
  }

  async downloadIndustry(input: { packId: string; project?: string }) {
    this.requireConsent()
    const packId = input.packId.trim()
    if (!packId) throw new Error('知识包 ID 无效')
    let data: unknown
    try {
      data = await this.p2p.fetchPack(packId, [...this.service.store.entries.keys()])
    } catch (error) {
      this.recordImport({ pack_id: packId, status: 'failed', error: messageOf(error) || strOf(error) })
      throw error
    }
    const payload = record(data)
    // 组织可见性在本机再判一次：目录过滤不是权限边界，按 ID 直接取包也必须拒绝跨组织。
    if (strOf(payload.visibility) === 'ORG') {
      const mine = await this.myOrgHash()
      const org = strOf(payload.org_id_hash)
      if (!org || !mine || org !== mine) throw new Error('该知识包仅对同一组织成员可见')
    }
    const packEntries = records(payload.entries).length ? records(payload.entries) : records(record(payload.pack).entries)
    if (!packEntries.length) throw new Error('知识包没有可导入的条目')
    const inputs: ExternalKnowledgeInput[] = packEntries.map(entry => ({
      title: strOf(entry.title) || '未命名知识',
      body: strOf(entry.body),
      tags: list(entry.tags).filter((tag): tag is string => typeof tag === 'string'),
      type: ['note', 'method', 'pitfall', 'project'].includes(text(entry.type)) ? text(entry.type) as Entry['type'] : 'note',
      project: input.project || strOf(entry.project) || `行业知识库/${packId}`,
      source: `p2p:${packId}`,
      sourceTitle: `行业知识库 ${packId}`,
      sourceRef: `p2p:${packId}:${strOf(entry.id) || strOf(entry.title)}`,
    }))
    const imported = await this.service.importExternal(inputs, { project: input.project })
    this.recordImport({ pack_id: packId, revision: num(payload.revision) || 1, target_kb: 'awbotdsh-knowledge', entries: inputs.length, status: 'done' })
    return { packId, revision: num(payload.revision) || 1, imported }
  }

  /** 导入记录只是事实回报：记录失败不得影响导入本身。 */
  private recordImport(input: {
    pack_id: string
    revision?: number
    target_kb?: string
    entries?: number
    status?: string
    error?: string
  }): void {
    try {
      this.importLog?.record(input)
    } catch {
      // 状态库不可用时静默跳过，导入结果照常返回
    }
  }
}
