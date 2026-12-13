function priceOf(value) {
  const amount = Number(value)
  if (!Number.isInteger(amount) || amount < 0) throw new Error('价格必须是非负整数')
  if (amount > 1_000_000) throw new Error('价格过大')
  return amount
}

/**
 * 付费阅读与付费下载：内容阅读价、附件下载价，用本世界灵晶结算。
 *
 * 解锁按 内容/文件 + 用户 记一条；购买时扣买家灵晶、同一事务里给作者入账，
 * 主人自己的内容不收费，也不给主人入账（主人不参与灵晶）。
 * 奖励事件（发帖、附件被购买）走灵晶规则，默认 0 分，由主人在后台配置。
 */
export class LocalPaidAccess {
  constructor(store, auth, points) { this.store = store; this.auth = auth; this.points = points }

  owner() { return this.auth.owner() }
  isOwner(viewer) { return !!viewer && viewer.role === 'OWNER' }

  contentPrice(contentId) {
    const row = this.store.db.prepare('SELECT read_price FROM contents WHERE id=?').get(contentId)
    return row ? Number(row.read_price) || 0 : 0
  }

  filePrice(fileId) {
    const row = this.store.db.prepare('SELECT download_price FROM files WHERE id=?').get(fileId)
    return row ? Number(row.download_price) || 0 : 0
  }

  contentUnlocked(contentId, userId) {
    if (!userId) return false
    return !!this.store.db.prepare('SELECT 1 FROM world_content_unlocks WHERE content_id=? AND world_user_id=?').get(contentId, userId)
  }

  fileUnlocked(fileId, userId) {
    if (!userId) return false
    return !!this.store.db.prepare('SELECT 1 FROM world_file_unlocks WHERE file_id=? AND world_user_id=?').get(fileId, userId)
  }

  /** 内容是否可读：无价、免费、主人、或已解锁。 */
  contentAccess(contentId, viewer) {
    const price = this.contentPrice(contentId)
    if (price <= 0 || this.isOwner(viewer)) return { price, unlocked: true }
    return { price, unlocked: this.contentUnlocked(contentId, viewer?.id) }
  }

  /** 附件是否可下载：无价、免费、主人、或已解锁。 */
  fileAccess(fileId, viewer) {
    const price = this.filePrice(fileId)
    if (price <= 0 || this.isOwner(viewer)) return { price, unlocked: true }
    return { price, unlocked: this.fileUnlocked(fileId, viewer?.id) }
  }

  setContentPrice(operatorId, contentId, value) {
    const owner = this.owner()
    if (!owner || owner.id !== operatorId) throw new Error('仅主人可设置阅读价')
    const price = priceOf(value)
    this.store.db.prepare('UPDATE contents SET read_price=?,updated_at=? WHERE id=?').run(price, Date.now(), contentId)
    return { contentId, price }
  }

  setFilePrice(operatorId, fileId, value) {
    const owner = this.owner()
    if (!owner || owner.id !== operatorId) throw new Error('仅主人可设置下载价')
    const price = priceOf(value)
    this.store.db.prepare('UPDATE files SET download_price=? WHERE id=?').run(price, fileId)
    return { fileId, price }
  }

  /** 扣买家、给作者入账，写解锁记录；同一解锁重复购买直接返回已解锁。 */
  charge(buyer, author, price, kind, id, reason) {
    const idempotency = `unlock:${kind}:${id}:${buyer.id}`
    const existing = this.store.db.prepare('SELECT * FROM world_point_ledger WHERE idempotency_key=?').get(idempotency)
    if (existing) return { unlocked: true, duplicate: true, price }
    this.points.requireEnabled()
    this.points.add(buyer.id, -price, reason, { refType: kind, refId: id, idempotencyKey: `${idempotency}:pay` })
    if (author && author.id && author.role !== 'OWNER') {
      this.points.add(author.id, price, `${reason}_EARN`, { refType: kind, refId: id, idempotencyKey: `${idempotency}:earn`, note: '作品收益' })
    }
    const table = kind === 'content' ? 'world_content_unlocks' : 'world_file_unlocks'
    const column = kind === 'content' ? 'content_id' : 'file_id'
    this.store.db.prepare(`INSERT OR IGNORE INTO ${table}(${column},world_user_id,price,created_at) VALUES(?,?,?,?)`).run(id, buyer.id, price, Date.now())
    return { unlocked: true, duplicate: false, price }
  }

  unlockContent(viewer, contentId) {
    if (!viewer) throw new Error('请先登录')
    const row = this.store.db.prepare('SELECT * FROM contents WHERE id=?').get(contentId)
    if (!row) throw new Error('内容不存在')
    if (this.isOwner(viewer)) return { unlocked: true, duplicate: true, price: 0 }
    const price = Number(row.read_price) || 0
    if (price <= 0) return { unlocked: true, duplicate: true, price: 0 }
    if (this.contentUnlocked(contentId, viewer.id)) return { unlocked: true, duplicate: true, price }
    const author = this.owner()
    const result = this.charge(viewer, author, price, 'content', contentId, 'PAID_READ')
    this.awardEvent(viewer.id, 'CONTENT_POST', 'content', contentId)
    if (author) this.awardEvent(author.id, 'CONTENT_READ_EARN', 'content', contentId)
    return result
  }

  unlockFile(viewer, fileId) {
    if (!viewer) throw new Error('请先登录')
    const row = this.store.db.prepare('SELECT * FROM files WHERE id=?').get(fileId)
    if (!row) throw new Error('文件不存在')
    if (this.isOwner(viewer)) return { unlocked: true, duplicate: true, price: 0 }
    const price = Number(row.download_price) || 0
    if (price <= 0) return { unlocked: true, duplicate: true, price: 0 }
    if (this.fileUnlocked(fileId, viewer.id)) return { unlocked: true, duplicate: true, price }
    const author = this.owner()
    const result = this.charge(viewer, author, price, 'file', fileId, 'PAID_DOWNLOAD')
    if (author) this.awardEvent(author.id, 'FILE_DOWNLOAD_EARN', 'file', fileId)
    return result
  }

  /** 规则奖励：默认 0 分规则不产生流水；异常不影响购买主流程。 */
  awardEvent(userId, eventType, refType, refId) {
    try { this.points.award(userId, eventType, refType, refId) } catch { /* 奖励失败不回滚购买 */ }
  }

  /** 我的购买记录：已解锁的内容与附件。 */
  purchases(userId) {
    const contents = this.store.db.prepare('SELECT u.content_id,u.price,u.created_at,c.title FROM world_content_unlocks u JOIN contents c ON c.id=u.content_id WHERE u.world_user_id=? ORDER BY u.created_at DESC').all(userId)
    const files = this.store.db.prepare('SELECT u.file_id,u.price,u.created_at,f.mime FROM world_file_unlocks u JOIN files f ON f.id=u.file_id WHERE u.world_user_id=? ORDER BY u.created_at DESC').all(userId)
    return {
      contents: contents.map((row) => ({ id: row.content_id, title: row.title, price: row.price, createdAt: row.created_at })),
      files: files.map((row) => ({ id: row.file_id, mime: row.mime, price: row.price, createdAt: row.created_at })),
    }
  }

  /** 主人视角：付费内容的收益汇总。 */
  summary() {
    const rows = this.store.db.prepare("SELECT reason,COUNT(*) AS n,SUM(-delta) AS total FROM world_point_ledger WHERE reason IN ('PAID_READ','PAID_DOWNLOAD') GROUP BY reason").all()
    return rows.map((row) => ({ reason: row.reason, count: row.n, total: row.total }))
  }
}
