import { organizeModel } from './model-selection.js'
import { PendingTitles } from './pending-titles.js'
import { GraphActivity } from './graph-activity.js'
import { detectSecurity } from './security-tools.js'
import { RecallLog } from './recall-log.js'
import { RecallSearch } from './recall-search.js'
import { RecallService } from './recall-service.js'
import { shardedPath, slug } from './storage-layout.js'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { switchSettings } from './settings-switch.js'
import { MutationGate } from './mutation-gate.js'
import { allProjects, projectName } from './workspace-data.js'
import { Store, atomic, json, hash, now } from './store.js'
import { list, num, record, strOf, text } from './narrow.js'
import type { Entry, Host, Job, Message, Settings } from './types.js'
const exec=promisify(execFile)
import { TEMPLATE, generationPrompt as prompt, metadataFields, redacted } from './knowledge-prompts.js'
import { MetadataJobs } from './metadata-jobs.js'
import { KnowledgeImports } from './knowledge-import.js'
export interface ExternalKnowledgeInput {
  title:string
  body:string
  tags?:string[]
  type?:Entry['type']
  project?:string
  source:string
  sourceTitle?:string
  sourceRef:string
}
export interface ExternalImportResult { added:number; skipped:number; entryIds:string[] }
export function chunks(messages:Message[],limit=16000){
  const result:Message[][]=[];let group:Message[]=[];let size=0
  for(const m of messages){
    for(let i=0;i<m.text.length;i+=limit-500){
      const part={ ...m,text:m.text.slice(i,i+limit-500) }
      if(size+part.text.length>limit&&group.length){result.push(group);group=[];size=0}
      group.push(part);size+=part.text.length
    }
  }
  if(group.length)result.push(group);return result
}
function forgetPending(pending:Record<string,{ title:string;updatedAt:string }>,id:string):Record<string,{ title:string;updatedAt:string }>{
  return Object.fromEntries(Object.entries(pending).filter(([key])=>key!==id))
}
export function parseGenerated(raw:string,allowed:number[]){
  const clean=raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')
  let obj:Record<string,unknown>
  try{const parsed:unknown=JSON.parse(clean);obj=record(parsed)}catch{throw new Error('模型返回格式无效：需要完整 JSON，可重试或切换为原文导出')}
  const summary=obj.summary;const title=obj.title;const cardsRaw=obj.cards
  if(typeof summary!=='string'||!summary.trim()||typeof title!=='string'||!Array.isArray(cardsRaw))throw new Error('模型返回缺少标题、笔记或卡片字段')
  const cardRows=list(cardsRaw)
  if(summary.length>150000||cardRows.length>5)throw new Error('模型输出超出允许范围')
  const cards=cardRows.map((item)=>{
    const c=record(item);const cardType=strOf(c.type);const cardTitle=c.title;const cardBody=c.body;const seqsRaw=c.sourceSeqs
    if(!['method','pitfall','project'].includes(cardType)||typeof cardTitle!=='string'||!cardTitle.trim()||typeof cardBody!=='string'||!cardBody.trim()||!Array.isArray(seqsRaw))throw new Error('知识卡片缺少有效来源或类型不正确')
    const seqs=list(seqsRaw)
    if(!seqs.length||seqs.some((n:unknown)=>!Number.isInteger(n)||!allowed.includes(num(n))))throw new Error('知识卡片缺少有效来源或类型不正确')
    const cardTags=c.tags
    return { ...metadataFields(c,cardBody),title:redacted(cardTitle.slice(0,160)),type:cardType,body:redacted(cardBody),
      sourceSeqs:[...new Set(seqs.map(n=>num(n)))],
      tags:Array.isArray(cardTags)?list(cardTags).filter((t:unknown):t is string=>typeof t==='string').slice(0,12):[] }
  })
  const tagsRaw=obj.tags
  return { ...metadataFields(obj,summary),title:redacted(title.slice(0,160)),summary:redacted(summary),
    tags:Array.isArray(tagsRaw)?list(tagsRaw).filter((t:unknown):t is string=>typeof t==='string').slice(0,12):[],cards }
}
export class KnowledgeService {
  readonly graphActivity = new GraphActivity()
  readonly pendingTitles = new PendingTitles()
  readonly registeredSecurityTools = new Set<string>()
  readonly recallLog=new RecallLog(message=>this.store.warnings.push(message),
    (root,row)=>{if(this.store.root===root)this.store.engine.recordRecall?.(row)})
  readonly recallSearch=new RecallSearch(this)
  readonly recall=new RecallService(this)
  readonly metadataJobs=new MetadataJobs(this)
  readonly mutations = new MutationGate()
  readonly imports = new KnowledgeImports(this)
  async generate(id:string,mode?:Settings['mode']){if(this.imports.busy)throw new Error('请等待文件导入完成');return this.mutations.run(()=>this.enqueue(id,mode))}
  store!:Store
  settings!:Settings
  jobs:Job[]=[]
  pending:Record<string,{ title:string;updatedAt:string }>={}
  controllers=new Map<string,AbortController>()
  tail:Promise<void>=Promise.resolve()
  disposed=false
  private projectRegistry:string[]=[]
  constructor(public home:string,public host:Host,public initialRoot=path.join(os.homedir(),'Documents','知识库')){}
  get configFile(){return path.join(this.home,'awbotdsh-kb','settings.json')}
  /** 显式项目注册表：存于知识目录本地 .awbotdsh-kb/projects.json，允许尚无条目的项目。 */
  get projectsFile(){return this.store.local('.awbotdsh-kb','projects.json')}
  private async readProjects():Promise<string[]>{
    const raw=await json<unknown>(this.projectsFile,[])
    return Array.isArray(raw)?[...new Set(raw.filter((item):item is string=>typeof item==='string'&&!!item.trim()).map(item=>item.trim()))]:[]
  }
  /** 注册表项目缓存（同步读取，供 apply 的 projects() 等同步消费方使用）。 */
  projectNames():string[]{return [...this.projectRegistry]}
  /** 合并注册表项目与条目中出现的 project，去重排序。 */
  async listProjects():Promise<string[]>{return allProjects(this.store.entries.values(),this.projectRegistry)}
  /** 新建项目：校验名称、忽略大小写去重；已存在时返回原名称且不重复写入。 */
  async createProject(name:string):Promise<{ name:string; created:boolean }>{
    return this.mutations.run(async()=>{
      const wanted=projectName(name)
      const lower=wanted.toLowerCase()
      const existing=(await this.listProjects()).find(item=>item.toLowerCase()===lower)
      if(existing)return { name:existing,created:false }
      const next=[...this.projectRegistry,wanted]
      await atomic(this.projectsFile,JSON.stringify(next,null,2))
      this.projectRegistry=next
      return { name:wanted,created:true }
    })
  }
  /** 删除项目：仅当项目下没有任何条目（包括已归档条目）时才允许。 */
  async deleteProject(name:string):Promise<{ name:string; deleted:boolean }>{
    return this.mutations.run(async()=>{
      const wanted=text(name).trim()
      if(!wanted)throw new Error('请选择要删除的项目')
      const count=[...this.store.entries.values()].filter(entry=>entry.project===wanted).length
      if(count)throw new Error(`项目「${wanted}」下还有 ${count} 条知识：请先移动或删除这些知识再删除项目`)
      const next=this.projectRegistry.filter(item=>item!==wanted)
      if(next.length===this.projectRegistry.length)return { name:wanted,deleted:false }
      await atomic(this.projectsFile,JSON.stringify(next,null,2))
      this.projectRegistry=next
      return { name:wanted,deleted:true }
    })
  }
  async init(){this.settings=await json(this.configFile,{ root:this.initialRoot,mode:'ai',autoQueue:true });this.settings.root=path.resolve(this.settings.root);this.store=await new Store(this.settings.root).init();this.projectRegistry=await this.readProjects();this.recall.search=(input,signal)=>this.recallSearch.run(input,signal);this.pending=await json(this.store.local('.awbotdsh-kb','pending.json'),{});for(const f of await fs.readdir(this.store.local('.awbotdsh-kb','jobs'))){if(!f.endsWith('.json'))continue;try{const j=await json<Job|null>(this.store.local('.awbotdsh-kb','jobs',f),null);if(!j)continue;this.jobs.push(j);if(j.status==='running'||j.status==='queued'){const manifest=await json<Entry[]|null>(this.store.local('.awbotdsh-kb','staging',`${j.id}.json`),null);if(['发布','索引','索引失败'].includes(j.stage)&&manifest){for(const e of manifest)if(!this.store.entries.has(e.id))await this.store.save(e);await this.store.flush();j.status='success';j.stage='已恢复';j.entryIds=manifest.map(e=>e.id)}else{j.status='failed';j.error='上次运行中断，可重新生成';j.stage='已中断'}j.finishedAt=now();await this.saveJob(j)}}catch(e){this.store.warnings.push(`任务记录 ${f}：${text(record(e).message)}`)}}this.jobs.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));await atomic(this.configFile,JSON.stringify(this.settings,null,2));await this.imports.init();return this}
  async saveJob(j:Job){await atomic(this.store.local('.awbotdsh-kb','jobs',j.id+'.json'),JSON.stringify(j,null,2));if(j.status==='success')this.graphActivity.emit(this.store.root,'write',j.entryIds,'job:'+j.id)}
  async persistPending(){await atomic(this.store.local('.awbotdsh-kb','pending.json'),JSON.stringify(this.pending,null,2))}
  async markPending(id:string,title:string){
    return this.mutations.run(async()=>{if(!this.settings.autoQueue)return;this.pendingTitles.forget(id)
      this.pending[id]={ title:await this.pendingTitles.one(this.host,id,title),updatedAt:now() };await this.persistPending()})
  }
  async updateSettings(input:Partial<Settings>){if(this.imports.busy)throw new Error('请等待文件导入完成后修改设置');return this.mutations.run(async()=>{if(this.imports.busy)throw new Error('请等待文件导入完成后修改设置');await this.recallLog.flush();const result=await switchSettings(this,input);this.projectRegistry=await this.readProjects();await this.recallSearch.dispose();this.recall.configure();await this.recallLog.flush();await this.imports.init();return result})}
  private async enqueue(id:string,mode=this.settings.mode){if(this.imports.busy)throw new Error('请等待文件导入完成');if(this.disposed)throw new Error('插件正在关闭');if(!id)throw new Error('请明确选择要生成的会话');if(!['ai','export'].includes(mode))throw new Error('无效生成模式');const repair=this.jobs.find(j=>j.sessionId===id&&j.stage==='索引失败');if(repair){const manifest=await json<Entry[]|null>(this.store.local('.awbotdsh-kb','staging',repair.id+'.json'),null);if(!manifest)throw new Error('恢复清单缺失，请检查任务日志');for(const e of manifest)if(!this.store.entries.has(e.id))await this.store.save(e);await this.store.rebuild();repair.status='success';repair.stage='完成';repair.error=undefined;repair.finishedAt=now();await this.saveJob(repair);this.pending=forgetPending(this.pending,id);await this.persistPending();return repair}const existing=this.jobs.find(j=>j.sessionId===id&&['queued','running'].includes(j.status));if(existing)return existing;const j:Job={ id:randomUUID(),sessionId:id,title:'正在读取会话',hash:'',stage:'排队',status:'queued',createdAt:now(),entryIds:[],mode,progress:{ done:0,total:0 },lastSeq:-1,messageCount:0 };this.jobs.unshift(j);await this.saveJob(j);const controller=new AbortController();this.controllers.set(j.id,controller);this.tail=this.tail.then(()=>this.run(j,controller)).catch(()=>{});return j}
  async run(j:Job,c:AbortController){const signal=c.signal;try{signal.throwIfAborted();j.status='running';j.stage='读取会话';await this.saveJob(j);const snap={ ...await this.host.snapshot(j.sessionId) };if(j.mode==='ai')snap.model=await organizeModel(this.host,this.settings.organizeModel,snap.model);j.title=snap.title;j.lastSeq=snap.lastSeq;const messages=snap.messages.map(m=>({ ...m,text:redacted(m.text) }));if(!messages.length)throw new Error('会话没有可落库的正文');j.generationKey=hash(JSON.stringify({ mode:j.mode,template:TEMPLATE,model:j.mode==='ai'?snap.model:undefined }));j.hash=hash(JSON.stringify({ sessionId:snap.id,messages,generationKey:j.generationKey }));if(this.jobs.some(x=>x.id!==j.id&&x.hash===j.hash&&x.status==='success')){j.status='skipped';j.stage='无新增内容';this.pending=forgetPending(this.pending,snap.id);await this.persistPending();return}
    const previous=this.jobs.find(x=>x.id!==j.id&&x.sessionId===j.sessionId&&x.mode===j.mode&&x.generationKey===j.generationKey&&x.status==='success'&&x.lastSeq<snap.lastSeq);const selected=previous?messages.filter(m=>m.seq>previous.lastSeq):messages;j.messageCount=selected.length;if(!selected.length){j.status='skipped';j.stage='无新增正文';this.pending=forgetPending(this.pending,snap.id);await this.persistPending();return}const segments=chunks(selected);j.progress={ done:0,total:segments.length };j.stage=j.mode==='ai'?'整理':'原文导出';await this.saveJob(j);let title=snap.title;let noteFields:Partial<ReturnType<typeof metadataFields>>={}
    const tags:string[]=[];const notes:string[]=[];let cardData:ReturnType<typeof parseGenerated>['cards']=[];const usage:unknown[]=[]
    for(const [i,segment] of segments.entries()){signal.throwIfAborted();if(j.mode==='ai'){if(!this.host.generate)throw new Error('宿主模型不可用，请选择原文导出');const output=await this.host.generate({ ...snap,title:redacted(snap.title),messages:segment },prompt,signal,u=>usage.push(u));const parsed=parseGenerated(output,segment.map(m=>m.seq));noteFields=metadataFields(parsed,parsed.summary);if(segments.length===1)title=parsed.title;notes.push(segments.length>1?`## 第 ${i+1} 段\n\n${parsed.summary}`:parsed.summary);tags.push(...parsed.tags);cardData=[...cardData,...parsed.cards]}else{notes.push(segment.map(m=>`### ${m.role==='user'?'用户':m.role==='assistant'?'助手':'工具'} · seq ${m.seq}\n\n${m.text}`).join('\n\n'))}j.progress.done=i+1;await this.saveJob(j)}
    signal.throwIfAborted();j.stage='校验';j.usage=usage;j.model=snap.model?`${snap.model.provider}/${snap.model.model}`:undefined;await this.saveJob(j);const lastSelected=selected[selected.length-1];const footer=`\n\n---\n来源会话：${snap.id}\n\n来源范围：seq ${selected[0].seq}–${lastSelected.seq}\n\n生成方式：${j.mode==='ai'?'宿主模型整理，结论需结合来源核验':'原文导出，未进行 AI 提炼'}\n\n${previous?'本条为新增内容记录，关联前次落库：'+previous.id:''}`;const base={ project:snap.cwd||'',createdAt:now(),updatedAt:now(),sourceSession:snap.id,sourceTitle:snap.title,snapshotHash:j.hash,archived:false,verification:j.mode==='ai'?'待核验':'原文记录' };const make=(t:string,type:Entry['type'],body:string,seqs:number[],itemTags:string[],fields:Partial<ReturnType<typeof metadataFields>>={})=>{const entryId=randomUUID();return { ...base,...fields,id:entryId,title:t,type,body:body+footer,sourceSeqs:seqs,tags:[...new Set(itemTags)].slice(0,12),generatedHash:hash(body+footer),schemaVersion:2,file:shardedPath({ id:entryId,title:t,type,createdAt:base.createdAt,project:base.project }) }}
    const drafts:Entry[]=[make(title,'note',`${j.mode==='export'?'# 会话原文导出':'# '+title}\n\n${notes.join('\n\n')}`,selected.map(m=>m.seq),tags,noteFields),...cardData.map(x=>make(x.title,x.type as Entry['type'],x.body,x.sourceSeqs,x.tags,metadataFields(x,x.body)))];await atomic(this.store.local('.awbotdsh-kb','staging',j.id+'.json'),JSON.stringify(drafts,null,2));await atomic(this.store.local('sources',new Date().getFullYear().toString(),slug(snap.id)+'-'+j.id+'.json'),JSON.stringify({ sessionId:snap.id,title:snap.title,messages:selected },null,2));signal.throwIfAborted();j.stage='发布';await this.saveJob(j);j.entryIds=drafts.map(e=>e.id);for(const e of drafts)await this.store.save(e);j.entryIds=drafts.map(e=>e.id);j.stage='索引';await this.store.flush();j.status='success';j.stage='完成';this.pending=forgetPending(this.pending,snap.id);await this.persistPending()
  }catch(e){j.status=signal.aborted?'cancelled':'failed';j.stage=signal.aborted?'已取消':j.entryIds.length?'索引失败':'失败';j.error=signal.aborted?'已取消落库':redacted(text(record(e).message)||text(e))}finally{j.finishedAt=now();await this.saveJob(j);this.controllers.delete(j.id)}}
  cancel(id:string){const j=this.jobs.find(x=>x.id===id);if(!j||!['queued','running'].includes(j.status))throw new Error('任务已结束');if(['发布','索引'].includes(j.stage))throw new Error('正在提交文件，请等待完成');this.controllers.get(id)?.abort();return { ok:true }}
  async detect(id:string){const t=this.store.tools.find(tool=>tool.id===id);if(!t)throw new Error('工具不存在');const allowed: Record<string, { bin:string;args:string[] }|undefined>={ 'node':{ bin:'node',args:['--version'] },'python':{ bin:'python',args:['--version'] },'git':{ bin:'git',args:['--version'] },'powershell':{ bin:'pwsh',args:['--version'] } };if(t.detector?.startsWith('security-')){try{t.version=await detectSecurity(this.home,t.detector);t.status='可用'}catch{t.version='';t.status='不可用'}t.checkedAt=now();await atomic(this.store.local('tools','catalog.json'),JSON.stringify(this.store.tools,null,2));return t}const d=allowed[t.detector||''];if(!d)throw new Error('请选择内置检测器：Node.js、Python、Git 或 PowerShell');try{const { stdout,stderr }=await exec(d.bin,d.args,{ timeout:5000,windowsHide:true,maxBuffer:8192 });t.version=(stdout||stderr).trim().slice(0,200);t.status=t.version?'可用':'版本未知'}catch(e){t.version='';t.status=text(record(e).code)==='ENOENT'?'不可用':'检测失败'}t.checkedAt=now();await atomic(this.store.local('tools','catalog.json'),JSON.stringify(this.store.tools,null,2));return t}
  /**
   * 手动新建一条知识：名称、项目（分组）、类型、标签、可见范围与内容。
   * @param input - 面板提交的原始字段。
   * @returns 新建的条目。
   */
  async createEntry(input:Record<string,unknown>):Promise<Entry>{
    return this.mutations.run(async()=>{
      const title=text(input.title).trim().slice(0,120)
      if(!title)throw new Error('请填写知识名称')
      const body=typeof input.body==='string'?input.body:''
      const typeOf=(value:unknown):Entry['type']=>['note','method','pitfall','project'].includes(text(value))?text(value) as Entry['type']:'note'
      const type=typeOf(input.type)
      const project=text(input.project).trim()
      if(type==='project'&&!project)throw new Error('类型为「项目」时必须选择具体项目')
      const tags=Array.isArray(input.tags)?input.tags.map(tag=>text(tag).trim()).filter(Boolean)
        :text(input.tags).split(/[,，]/).map(tag=>tag.trim()).filter(Boolean)
      const now=new Date().toISOString()
      const entry:Entry={
        id:randomUUID(),title,type,tags:[...new Set(tags)].slice(0,12),
        project,createdAt:now,updatedAt:now,
        sourceSession:'manual',sourceTitle:'手动新增',sourceSeqs:[],snapshotHash:'',generatedHash:hash(body),
        archived:false,verification:'手工录入',body,file:'',schemaVersion:2,
        visibility:text(input.visibility)==='public'?'public':'private',
      }
      entry.file=shardedPath(entry)
      return this.store.create(entry)
    })
  }

  /**
   * 删除一条知识（先写修订备份，再删文件并重建索引）。
   * @param id - 知识 ID。
   */
  async deleteEntry(id:string):Promise<{ id:string }>{
    return this.mutations.run(()=>this.store.remove(id))
  }

  /** 外部知识（平台知识库/内部共享/P2P 知识包）导入到本地知识库；sourceRef 相同则按内容更新。 */
  async importExternal(inputs:ExternalKnowledgeInput[],options:{ project?:string }={}):Promise<ExternalImportResult>{
    if(!Array.isArray(inputs)||!inputs.length)return { added:0,skipped:0,entryIds:[] }
    return this.mutations.run(async()=>{
      if(this.imports.busy||this.jobs.some(j=>['running','queued'].includes(j.status)))throw new Error('请等待当前整理/导入任务完成')
      const added:string[]=[];let skipped=0
      for(const input of inputs){
        const body=input.body.trim();if(!body){skipped++;continue}
        const title=redacted((input.title||'未命名知识').trim().slice(0,160))||'未命名知识'
        const bodyHash=hash(body);const sourceRef=input.sourceRef.slice(0,300)
        const duplicate=sourceRef?[...this.store.entries.values()].find(e=>e.sourceRef===sourceRef):undefined
        if(duplicate){
          if(duplicate._bodyHash===bodyHash){skipped++;continue}
          const updated={ ...duplicate,title,body,updatedAt:now(),generatedHash:bodyHash,snapshotHash:bodyHash,verification:'外部同步' }
          updated.tags=[...new Set(input.tags||duplicate.tags)].slice(0,12)
          await this.store.save(updated);added.push(updated.id);continue
        }
        if([...this.store.entries.values()].some(e=>e._bodyHash===bodyHash)){skipped++;continue}
        const createdAt=now();const type:Entry['type']=['note','method','pitfall','project'].includes(input.type||'')?input.type as Entry['type']:'note'
        const project=(options.project||input.project||'知识中心').slice(0,300)
        const id='wx-center-'+hash(sourceRef+':'+bodyHash).slice(0,32)
        const entry:Entry={ id,title,type,tags:[...new Set(input.tags||[])].filter((tag):tag is string=>typeof tag==='string').slice(0,12),project,createdAt,updatedAt:createdAt,sourceSession:(input.source||'知识中心').slice(0,300),sourceTitle:(input.sourceTitle||input.source||'知识中心').slice(0,300),sourceSeqs:[],snapshotHash:bodyHash,generatedHash:bodyHash,archived:false,verification:'外部同步',body,file:shardedPath({ id,title,type,createdAt,project }),schemaVersion:2,l0:body.replace(/[#*`]/g,'').trim().slice(0,80),l1:body.replace(/[#*`]/g,'').trim().slice(0,300),questions:[],validFrom:createdAt,invalidAt:null,supersededBy:null,supersedes:[],links:[],sourceRef }
        await this.store.save(entry);added.push(id)
      }
      if(added.length)await this.store.flush()
      return { added:added.length,skipped,entryIds:added }
    })
  }
  async state(){return { security:{ registered:[...this.registeredSecurityTools] },settings:this.settings,recall:{ mode:this.recall.mode,options:this.recall.options(),warning:this.recall.warning,records:this.recall.records.slice(0,20) },imports:this.imports.jobs.slice(0,50),metadataJob:{ status:this.metadataJobs.status,error:this.metadataJobs.error },projects:await this.listProjects(),entries:this.store.search().map(({ body,...e })=>({ ...e,excerpt:body.slice(0,180) })),tools:this.store.tools,jobs:this.jobs.slice(0,100),pending:await this.pendingTitles.resolve(this.host,this.pending),warnings:this.store.warnings,stats:{ cards:[...this.store.entries.values()].filter(e=>e.type!=='note'&&!e.archived).length,notes:[...this.store.entries.values()].filter(e=>e.type==='note'&&!e.archived).length,tools:this.store.tools.length,available:this.store.tools.filter(t=>t.status==='可用').length,pending:Object.keys(this.pending).length,runs:this.jobs.length },aiAvailable:!!this.host.generate }}
  async dispose(){
    this.disposed=true
    await this.imports.dispose()
    this.recall.dispose()
    await this.recallSearch.dispose()
    await this.recallLog.flush()
    await this.metadataJobs.stop()
    for(const c of this.controllers.values())c.abort()
    await this.tail
    this.store.close()
  }
}
