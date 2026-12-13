import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalReader } from '../lib/local-reader.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-reader-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>External</title><link>https://example.com</link><item><title>Hello</title><link>https://example.com/1</link><guid>one</guid><description>World</description><pubDate>Tue, 01 Dec 2026 00:00:00 GMT</pubDate></item></channel></rss>`
  const reader = new LocalReader(store, auth, path.join(dir, 'data'), { allowPrivate: true, fetchImpl: async () => new Response(xml, { status: 200, headers: { 'content-type': 'application/rss+xml; charset=utf-8', etag: 'v1' } }) })
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  return { store, auth, reader, owner }
}

test('external RSS subscription refresh, items, read state and OPML', async (t) => {
  const f = await fixture(t)
  const sub = await f.reader.addSubscription(f.owner.id, { url: 'http://example.com/feed', title: 'External' })
  assert.ok(sub.id)
  const result = await f.reader.refresh(f.owner.id, sub.id)
  assert.equal(result.items, 1)
  const items = f.reader.items(f.owner.id, sub.id)
  assert.equal(items[0].title, 'Hello')
  assert.equal(items[0].summary, 'World')
  f.reader.mark(f.owner.id, items[0].id, true, true)
  assert.ok(f.reader.items(f.owner.id, sub.id)[0].readAt)
  const opml = await f.reader.opml()
  assert.match(opml, /xmlUrl=/)
  const imported = await f.reader.importOpml(f.owner.id, '<opml><body><outline text="x" xmlUrl="http://example.com/x" /></body></opml>')
  assert.equal(imported.imported, 1)
})

test('reader repairs common mojibake and sanitizes scripts', async (t) => {
  const f = await fixture(t)
  const sub = await f.reader.addSubscription(f.owner.id, { url: 'http://example.com/mojibake' })
  const xml = `<?xml version="1.0" encoding="UTF-8"?><rss><channel><title>X</title><item><title>Ã¤Â¸Â­</title><guid>x</guid><description><![CDATA[<script>alert(1)</script><b>ok</b>]]></description></item></channel></rss>`
  f.reader.fetchImpl = async () => new Response(xml, { status: 200, headers: { 'content-type': 'application/rss+xml' } })
  await f.reader.refresh(f.owner.id, sub.id)
  const item = f.reader.items(f.owner.id, sub.id)[0]
  assert.doesNotMatch(item.contentHtml, /script/i)
  assert.match(item.contentHtml, /ok/)
  assert.equal(item.textStatus, 'OK')
})