import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { generateKeyPairSync, sign } from 'node:crypto'
import { Store } from '../lib/storage.js'
import { FileStore } from '../lib/files.js'
import { createLocalServer } from '../lib/http.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(),'small-http-'))
  const store = new Store(path.join(dir,'data')); const files = await new FileStore(path.join(dir,'data','files'),store).init()
  store.setSetting('port','17630'); store.setSetting('visibility','PUBLIC'); store.setSetting('visibility_version','1'); store.set('world_owner_user_id','owner'); store.set('device_peer_id','device:7')
  const now = Date.now(), runtime = { open:true, store, files, address:()=> '::1', adapter:{}, room:{status:{}}, sourceDir:dir, publicConfig:()=>null }
  const server = await createLocalServer(runtime,{host:'::1',port:0}); const port = server.address().port
  store.setSetting('port',String(port))
  const base = `http://[::1]:${port}`
  t.after(() => { server.closeAllConnections(); server.close() })
  t.after(async () => { store.close(); await rm(dir,{recursive:true,force:true}) })
  return {dir,store,files,runtime,server,port,base}
}
async function fetch6(base, route, options = {}) { return fetch(`${base}${route}`,{...options,headers:{host:`[::1]:${new URL(base).port}`,...options.headers}}) }
test('public content requires ticket for restricted visibility and revokes old sessions', async (t) => {
  const f = await fixture(t)
  f.store.setSetting('visibility','FRIENDS')
  let response = await fetch6(f.base,'/api/world'); assert.equal(response.status,403)
  const {publicKey,privateKey} = generateKeyPairSync('ed25519')
  const payload = {world:f.store.get('world_id'),owner:'owner',visitor:'visitor',device:f.store.get('device_peer_id'),visibilityVersion:1,exp:Math.floor(Date.now()/1000)+120,nonce:'nonce-1'}
  const signed = `v1.key.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`
  const ticket = `${signed}.${Buffer.from(sign(null,Buffer.from(signed),privateKey)).toString('base64url')}`
  f.runtime.publicConfig = () => ({keyId:'key',publicKey:publicKey.export({type:'spki',format:'pem'}).toString()})
  response = await fetch6(f.base,'/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ticket})}); assert.equal(response.status,200, await response.clone().text())
  const setCookie = response.headers.get('set-cookie')
  assert.match(setCookie,/HttpOnly/)
  const cookie = setCookie.split(';')[0]
  response = await fetch6(f.base,'/api/world',{headers:{cookie}}); assert.equal(response.status,200)
  response = await fetch6(f.base,'/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ticket})}); assert.equal(response.status,400)
  f.store.setSetting('visibility_version','2')
  response = await fetch6(f.base,'/api/world',{headers:{cookie}}); assert.equal(response.status,403)
})
test('file range, content disposition and security headers', async (t) => {
  const f = await fixture(t); const source = path.join(f.dir,'asset'); await writeFile(source,'0123456789')
  const row = await f.files.importFile(source,'application/pdf')
  let response = await fetch6(f.base,`/api/files/${row.id}`,{headers:{range:'bytes=2-5'}})
  assert.equal(response.status,206); assert.equal(await response.text(),'2345'); assert.equal(response.headers.get('content-range'),'bytes 2-5/10'); assert.match(response.headers.get('content-disposition'),/attachment/)
  assert.match(response.headers.get('content-security-policy'),/camera=\(\)|object-src 'none'/)
  assert.equal(response.headers.get('permissions-policy'),'camera=(), microphone=()')
  response = await fetch6(f.base,`/api/files/${row.id}`,{headers:{range:'bytes=99-'}}); assert.equal(response.status,416)
  response = await fetch6(f.base,'/api/world',{headers:{origin:'https://evil.example'}}); assert.equal(response.status,403)
})
test('loopback control requires random token and hides pairing token from status', async (t) => {
  const f = await fixture(t); f.runtime.status = () => ({open:true}); f.runtime.getConfig = () => ({keyId:'key',algorithm:'Ed25519',publicKey:'pem',ticketTtlSeconds:120,heartbeatSeconds:10,onlineTtlSeconds:30,baseUrl:'https://platform'})
  const control = await createLocalServer(f.runtime,{host:'127.0.0.1',port:0,control:true,token:'a'.repeat(43)}); t.after(() => { control.closeAllConnections(); control.close() })
  const base = `http://127.0.0.1:${control.address().port}`
  let response = await fetch(`${base}/api/control/status`); assert.equal(response.status,401)
  response = await fetch(`${base}/api/control/status`,{headers:{'x-awbot-session-token':'wrong'}}); assert.equal(response.status,401)
  response = await fetch(`${base}/api/control/config`,{headers:{'x-awbot-session-token':'a'.repeat(43)}}); assert.equal(response.status,200); assert.equal((await response.json()).ticketTtlSeconds,120)
  response = await fetch(`${base}/api/control/health`); assert.equal(response.status,200)
  const visibilityCalls = []
  f.runtime.setVisibility = async (visibility) => {
    visibilityCalls.push(visibility)
    return { visibility, visibilityVersion: 2 }
  }
  f.runtime.room = {
    active: null,
    start: async (mode, options) => ({ mode, options, sessionId: 'session' }),
    joinMeeting: async (meetingId, options) => ({ meetingId, options, sessionId: 'joined' }),
    stop: async () => ({ stopped: true }),
  }
  f.runtime.startMedia = (mode, options) => f.runtime.room.start(mode, options)
  f.runtime.stopMedia = () => f.runtime.room.stop()
  response = await fetch(`${base}/api/control/visibility`,{method:'POST',headers:{'content-type':'application/json','x-awbot-session-token':'a'.repeat(43)},body:JSON.stringify({visibility:'FRIENDS'})})
  assert.equal(response.status,200); assert.deepEqual(await response.json(),{visibility:'FRIENDS',visibilityVersion:2}); assert.deepEqual(visibilityCalls,['FRIENDS'])
  response = await fetch(`${base}/api/control/media/start`,{method:'POST',headers:{'content-type':'application/json','x-awbot-session-token':'a'.repeat(43)},body:JSON.stringify({mode:'MEETING',options:{title:'Meeting'}})})
  assert.equal(response.status,200); assert.deepEqual(await response.json(),{mode:'MEETING',options:{title:'Meeting'},sessionId:'session'})
  response = await fetch(`${base}/api/control/media/join`,{method:'POST',headers:{'content-type':'application/json','x-awbot-session-token':'a'.repeat(43)},body:JSON.stringify({meetingId:'meeting',options:{displayName:'Owner'}})})
  assert.equal(response.status,200); assert.equal((await response.json()).meetingId,'meeting')
  response = await fetch(`${base}/api/control/media/stop`,{method:'POST',headers:{'x-awbot-session-token':'a'.repeat(43)}})
  assert.equal(response.status,200); assert.deepEqual(await response.json(),{stopped:true})
})
