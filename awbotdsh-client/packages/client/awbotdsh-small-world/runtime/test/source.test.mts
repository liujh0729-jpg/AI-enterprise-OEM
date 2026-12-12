import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { installEditableSource, upgradeEditableSource, sourceState } from '../lib/source.js'
import { previewRepair, applyRepair, rollbackRepair } from '../lib/repair.js'

test('editable upgrade preserves modified source and backs up conflicts', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(),'small-source-')); t.after(() => rm(dir,{recursive:true,force:true}))
  const a = path.join(dir,'a'), b = path.join(dir,'b'); await mkdir(a)
  await writeFile(path.join(a,'clean.js'),'v1'); await writeFile(path.join(a,'edited.js'),'v1')
  await installEditableSource(a,b); await writeFile(path.join(b,'edited.js'),'user')
  assert.equal((await sourceState(b)).modified,true)
  await writeFile(path.join(a,'clean.js'),'v2'); await writeFile(path.join(a,'edited.js'),'v2')
  const result = await upgradeEditableSource(a,b)
  assert.deepEqual(result.files,['clean.js']); assert.deepEqual(result.conflicts,['edited.js'])
  assert.equal(await readFile(path.join(b,'clean.js'),'utf8'),'v2'); assert.equal(await readFile(path.join(b,'edited.js'),'utf8'),'user')
  assert.ok((await import('node:fs/promises')).readdir(path.join(b,'conflicts')).then((x) => x.some((n) => n.includes('.user-'))))
  await writeFile(path.join(a,'edited.js'),'v3')
  const second = await upgradeEditableSource(a,b)
  assert.deepEqual(second.conflicts,['edited.js'])
  assert.equal(await readFile(path.join(b,'edited.js'),'utf8'),'user')
})
test('repair previews only and requires host adapter plus exact confirmation', async () => {
  const plan = {action:'allow_tcp_port',port:17630}
  const preview = previewRepair(plan,'win32'); assert.equal(preview.previewOnly,true); assert.match(preview.command,/netsh/)
  await assert.rejects(applyRepair(plan,{},preview.command), /适配器未接入/)
  let called = 0
  await assert.rejects(applyRepair(plan,{executeStructuredAction:async () => {called++; return {ok:true}}},'yes'), /confirmation/)
  assert.equal(called,0)
  const result = await applyRepair(plan,{executeStructuredAction:async () => ({ok:true})},preview.command); assert.equal(result.hostExecuted,true)
  await assert.rejects(rollbackRepair({action:'allow_tcp_port'},{executeStructuredAction:async () => ({ok:true})},'yes'), /confirmation/)
})
