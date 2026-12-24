import { messageOf } from '../narrow.js'
import type { ImportJobRow } from './types.js'
type UI = {
  api: <T>(action: string, data?: unknown) => Promise<T>
  openModal: (html: string, wide?: boolean) => void
  head: (title: string) => string
  esc: (value: string | number | null | undefined) => string
  toast: (text: string, error?: boolean) => void
  refresh: () => Promise<void>
  projects: () => string[]
}
/** 可导入的知识类型：与知识库类型一致。 */
const IMPORT_TYPES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'note', label: '会话笔记' },
  { value: 'method', label: '方法' },
  { value: 'pitfall', label: '踩坑' },
  { value: 'project', label: '项目' },
]
const typeLabel = (value: unknown): string => IMPORT_TYPES.find(item => item.value === String(value || ''))?.label || ''
/** webkitdirectory 私有字段宿主扩展。 */
interface DirectoryFile extends File { wxRelativePath?: string }
const entryOf = (item: DataTransferItem): FileSystemEntry | null => item.webkitGetAsEntry() ?? null
/** 导入表单的当前选择：重绘导入弹窗（如任务列表刷新）时保留。 */
interface ImportSelection { type: string; project: string }
export function importPage(jobs: ImportJobRow[], esc:UI['esc'], selection: ImportSelection, projects: string[]){
  const projectSelect = `<div id="wx-import-project" ${selection.type === 'project' ? '' : 'hidden'}><label>所属项目 *<select id="wx-import-project-select" aria-label="导入所属项目"><option value="">请选择具体项目</option>${projects.map(p=>`<option value="${esc(p)}" ${selection.project === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}${selection.project && projects.indexOf(selection.project) < 0 ? `<option value="${esc(selection.project)}" selected>${esc(selection.project)}</option>` : ''}</select></label>${projects.length ? '' : `<p class="small muted">还没有项目：请先在「知识库」页签点击「新建项目」创建，再回到这里导入。</p>`}</div>`
  return `<p class="muted">先选择导入后的知识类型；选择「项目」时必须指定具体归属项目。再拖入 Markdown、文本、源代码、文件夹或 ZIP。保留来源，自动去重并更新索引和图谱。PDF/Word 目前仅保留为附件。</p><div class="form-grid"><label>知识类型 *<select id="wx-import-type" aria-label="导入知识类型">${IMPORT_TYPES.map(item=>`<option value="${item.value}" ${selection.type === item.value ? 'selected' : ''}>${item.label}</option>`).join('')}</select></label>${projectSelect}</div><p><button class="btn primary" data-action="import-files">选择文件 / ZIP</button> <button class="btn" data-action="import-folder">选择文件夹</button></p><p class="small muted">自动学习当前对话文件夹：在文件夹会话中输入 <code>/kb study</code>。学习使用设置中选定的整理模型。</p><div id="wx-import-drop" tabindex="0" style="padding:24px;border:2px dashed #9fb4eb;border-radius:10px;text-align:center">将知识库文件或文件夹拖到这里</div><div aria-live="polite">${jobs.length?jobs.map(j=>`<article class="panel" style="margin-top:12px;padding:12px"><strong>${esc(j.title)}</strong>${j.importType?`<span class="badge">${esc(typeLabel(j.importType) || j.importType)}</span>`:''}${j.importProject?`<span class="badge">项目：${esc(j.importProject)}</span>`:''}<p>${esc(j.stage)} · ${esc(j.progress.done)}/${esc(j.progress.total)} · 新增 ${j.entryIds.length} · 重复 ${j.duplicates} · 冲突保留 ${j.conflicts} · 跳过 ${j.skipped.length}</p>${j.error?`<p class="error">${esc(j.error)}</p>`:''}${j.skipped.length?`<details><summary>查看跳过项</summary><ul>${j.skipped.slice(0,100).map(x=>`<li>${esc(x.path)}：${esc(x.reason)}</li>`).join('')}</ul>${j.skipped.length>100?'其余项保存在本地任务记录中':''}</details>`:''}${['queued','running'].includes(j.status)?`<button class="btn" data-action="import-cancel" data-id="${esc(j.id)}">取消</button>`:['failed','cancelled'].includes(j.status)?`<button class="btn" data-action="import-retry" data-id="${esc(j.id)}">继续</button>`:''}</article>`).join(''):'<p class="muted">暂无导入记录</p>'}</div>`
}
export function setupImports(ui:UI){
  let uploading=false
  const selection: ImportSelection = { type: 'note', project: '' }
  const render=async()=>{ ui.openModal(ui.head('导入知识库')+importPage(await ui.api<ImportJobRow[]>('imports'),ui.esc,selection,ui.projects()),true) }
  const readSelection=()=>{
    const typeEl=document.querySelector<HTMLSelectElement>('#wx-import-type')
    const projectEl=document.querySelector<HTMLSelectElement>('#wx-import-project-select')
    selection.type=typeEl?.value||'note'
    selection.project=projectEl?.value||''
  }
  document.addEventListener('change',(event)=>{
    const target=event.target as HTMLElement
    if(target.id==='wx-import-type'){
      readSelection()
      const wrap=document.querySelector<HTMLElement>('#wx-import-project')
      if(wrap)wrap.hidden=selection.type!=='project'
    }
    if(target.id==='wx-import-project-select')readSelection()
  })
  async function upload(files:File[]){
    if(uploading)return;uploading=true
    try{
      if(!files.length)throw new Error('没有选择文件');if(files.length>2000)throw new Error('单批最多2000个文件')
      readSelection()
      if(!IMPORT_TYPES.some(item=>item.value===selection.type))throw new Error('请选择知识类型')
      if(selection.type==='project'&&!selection.project.trim())throw new Error('知识类型为「项目」时，请选择具体项目')
      let bytes=0;const input:{path:string;data:string}[]=[]
      for(const f of files){
        bytes+=f.size;if(f.size>(/\.zip$/i.test(f.name)?64:2)*1024*1024||bytes>64*1024*1024)throw new Error('单文档最多2MiB，ZIP和单批最多64MiB')
        const data=await new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>{ const value=typeof r.result==='string'?r.result:''; resolve(value.split(',')[1]??'') };r.onerror=()=>{ reject(new Error('文件读取失败：'+f.name)) };r.readAsDataURL(f)})
        input.push({ path:(f as DirectoryFile).wxRelativePath||f.webkitRelativePath||f.name,data })
      }
      await ui.api('import/start',{ files:input,title:files.length===1?files[0].name:`导入 ${files.length} 个文件`,type:selection.type,project:selection.type==='project'?selection.project:'' });await ui.refresh();await render();ui.toast('已开始导入，完成后自动更新检索和图谱')
    }catch(e){ui.toast(messageOf(e),true)}finally{uploading=false}
  }
  function pick(folder:boolean){const input=document.createElement('input');input.type='file';input.multiple=true;if(folder)input.setAttribute('webkitdirectory','');input.addEventListener('change',()=>void upload(Array.from(input.files||[])));input.click()}
  async function dropped(data:DataTransfer){
    const files:File[]=[];let visited=0
    async function visit(entry:FileSystemEntry,prefix=''){
      if(++visited>20000)throw new Error('目录条目过多，请缩小导入范围')
      if(entry.isFile){const fileEntry=entry as FileSystemFileEntry;const file=await new Promise<File>((resolve,reject)=>{ fileEntry.file(resolve,reject) });(file as DirectoryFile).wxRelativePath=prefix+file.name;files.push(file);if(files.length>2000)throw new Error('单批最多2000文件')}
      else if(entry.isDirectory){
        if(['.git','node_modules','.awbotdsh-kb','.venv','dist','build','__pycache__'].includes(entry.name))return
        const reader=(entry as FileSystemDirectoryEntry).createReader()
        while(true){const entries=await new Promise<FileSystemEntry[]>((resolve,reject)=>{ reader.readEntries(resolve,reject) });if(!entries.length)break;for(const child of entries)await visit(child,prefix+entry.name+'/')}
      }
    }
    const items=Array.from(data.items).filter(i=>i.kind==='file')
    if(items.length&&items.every(i=>entryOf(i)))for(const item of items){const entry=entryOf(item);if(entry)await visit(entry)}
    else files.push(...Array.from(data.files))
    await upload(files)
  }
  document.addEventListener('dragover',(e)=>{if(Array.from(e.dataTransfer?.types||[]).includes('Files')){e.preventDefault();if(e.dataTransfer)e.dataTransfer.dropEffect='copy'}})
  document.addEventListener('drop',(e)=>{if(!e.dataTransfer||!Array.from(e.dataTransfer.types).includes('Files'))return;e.preventDefault();void dropped(e.dataTransfer).catch((error:unknown)=>{ ui.toast(messageOf(error),true) })})
  return { show:render,files:()=>{ pick(false) },folder:()=>{ pick(true) } }
}
