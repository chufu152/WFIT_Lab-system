import {pages,roles,choices,operations,actions,match,labels,totals,ratio,display} from './model.js'
import {request,upload} from './client.js'
const el=id=>document.getElementById(id)
const escape=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
const attr=(value,text)=>'<option value="'+escape(value)+'">'+escape(text)+'</option>'
const dialog=el('dialog')
let auth={},data={},current='home',keys=[],timer,revision=0
const button=(op,label,id='')=>'<button type="button" class="link" data-op="'+op+'" data-id="'+escape(id)+'">'+label+'</button>'
const menuLink=(key,contents,style='')=>'<button class="'+style+'" data-page="'+key+'">'+contents+'</button>'
function notify(text){
  if(dialog.open){el('error').textContent=text;return}
  el('notice').textContent=text;clearTimeout(timer);timer=setTimeout(()=>el('notice').textContent='',4000)
}
function state(r){
  const expired=r.status==='待整改' && Date.parse(r.due+'+08:00')<Date.now()
  return '<em class="'+(r.status.startsWith('待')||r.status==='库存预警'?'warn':'good')+'">'+escape(expired?'整改逾期':r.status)+'</em>'
}
async function load(change=false){
  const run=++revision
  try {
    if(change){
      current='home'
      auth=await request('login',{},'POST',{username:el('actor').value})
    }
    keys=Object.keys(pages).filter(k=>pages[k].roles.split(' ').includes(auth.role))
    const list=await Promise.all(keys.filter(k=>!['home','stats'].includes(k)).map(async k=>[k,await request(k,auth)]))
    if(revision!==run)return
    data=Object.fromEntries(list)
    render()
  }catch(e){notify(e.message)}
}
function render(){
  const page=pages[current]
  const groups=[...new Set(keys.map(k=>pages[k].group))]
  el('sidebar').innerHTML='<div class="brand"><i>W</i><div>潍坊理工学院<small>实验室管理系统</small></div></div>'+
    groups.map(g=>'<nav><small>'+g+'</small>'+keys.filter(k=>pages[k].group===g).map(k=>menuLink(k,'<span class="mark"></span>'+pages[k].title,current===k?'current':'')).join('')+'</nav>').join('')
  if(current==='home'){
    const recent=Object.values(data).flat().sort((a,b)=>b.created.localeCompare(a.created)).slice(0,7)
    el('content').innerHTML='<section class="hero"><small>WFIT &nbsp; / &nbsp; LABORATORY</small><h2>'+roles[auth.role]+'工作台</h2><p>当前模拟账号 '+auth.username+' · 通过右上角切换角色体验业务流程</p></section>'+
      '<div class="cards">'+Object.keys(data).filter(k=>['labs','courses','repairs','checks','bookings'].includes(k)).slice(0,4).map(k=>menuLink(k,'<span>'+pages[k].title+'<b>↗</b></span><strong>'+data[k].length+'</strong><small>条记录</small>')).join('')+'</div>'+
      '<section class="panel"><h3>近期登记</h3>'+recent.map(r=>menuLink(r.kind,'<span>'+pages[r.kind].title+'</span><strong>'+escape(r.course||r.name||r.question||r.lab)+'</strong>'+state(r)+'<time>'+display(r.created)+'</time>','recent')).join('')+'</section>'
    return
  }
  const canAdd=page.add.split(' ').includes(auth.role)
  const filters=({labs:['major','type'],materials:['course','className','category'],courses:['college','semester'],stats:['type','semester','college'],checks:['status'],repairs:['status']})[current]||[]
  const source=current==='stats'?Object.values(data).flat():data[current]
  el('content').innerHTML='<div class="heading"><div><small>WFIT / LAB</small><h2>'+page.title+'</h2></div><div class="spacer"></div>'+
    (canAdd?'<button class="primary" data-op="new">＋ '+(current==='courses'&&auth.role==='ADMIN'?'导入课程':page.verb)+'</button>':'')+'</div>'+
    '<section class="panel"><div class="filters">'+(current==='stats'?'':'<input id="term" placeholder="输入关键词检索">')+
    filters.map(f=>'<select data-filter="'+f+'">'+attr('','全部'+labels[f])+[...new Set(source.map(r=>r[f]).filter(Boolean))].map(v=>attr(v,v)).join('')+'</select>').join('')+
    (current==='materials'?'起 <input type="date" data-filter="from"> 止 <input type="date" data-filter="to">':'')+
    '</div><div class="wrap" id="table"></div></section>'
  el('content').oninput=table
  table()
}
function table(){
  const filters=Object.fromEntries([...document.querySelectorAll('[data-filter]')].map(i=>[i.dataset.filter,i.value]))
  if(current==='stats'){
    const report=totals(data,filters)
    el('table').innerHTML='<p>计划使用时长为课时与预约时长之和，设备使用率按模拟数据试算。</p><table><thead><tr><th>实验室</th><th>计划时长</th><th>课程占比</th><th>设备使用率</th></tr></thead><tbody>'+
      report.map(r=>'<tr><td>'+escape(r.lab)+'</td><td>'+r.total.toFixed(2)+' 小时</td><td>'+ratio(r.course,r.total)+'</td><td>'+(r.available?'<meter min="0" max="'+r.available+'" value="'+r.used+'"></meter>':'')+ratio(r.used,r.available)+'</td></tr>').join('')+'</tbody></table>'
    return
  }
  const cols=pages[current].cols.split(' ')
  const rows=data[current].filter(r=>match(r,el('term').value,filters))
  el('table').innerHTML=rows.length?'<table><thead><tr>'+cols.map(f=>'<th>'+labels[f]+'</th>').join('')+'<th>操作</th></tr></thead><tbody>'+
    rows.map(r=>'<tr>'+cols.map(f=>'<td>'+(f==='status'?state(r):escape(display(r[f])))+'</td>').join('')+'<td>'+button('detail','详情',r.id)+
      operations(current,r,auth.role).map(op=>button(op,actions[op][0],r.id)).join('')+(r.filename?button('download','下载',r.id):'')+'</td></tr>').join('')+'</tbody></table>':'<p>暂无匹配记录</p>'
}
async function handle(op,r={}){
  if(op==='download'){
    const blob=await request(current+'/'+r.id+'/file',auth,'GET',undefined,true)
    const link=document.createElement('a')
    link.href=URL.createObjectURL(blob);link.download=r.filename;link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),20000);return
  }
  if(op==='reserve'){current='bookings';render();op='new'}
  const page=pages[current]
  el('title').textContent=op==='detail'?'记录详情':op==='new'?page.title:actions[op][0]
  el('error').textContent=''
  if(op==='detail'){
    el('fields').innerHTML='<dl>'+Object.keys(r).filter(k=>labels[k]).map(k=>'<dt>'+labels[k]+'</dt><dd>'+escape(display(r[k]))+'</dd>').join('')+'</dl>'
    dialog.showModal();return
  }
  const create=op==='new'||op==='edit'
  const fields=(create?page.fields:actions[op][1]).split(' ').filter(f=>f&&!(f==='teacher'&&auth.role==='TEACHER'))
  const intro=op==='quiz'?'<p>'+escape(r.content)+'</p><strong>'+escape(r.question)+'</strong>':op==='remove'?'<p>移除 '+escape(r.lab)+' 的模拟记录</p>':''
  const withImport=op==='new' && auth.role==='ADMIN' && ['devices','courses'].includes(current)
  const importInput=withImport?'<label>读取单条 JSON 文件<input type="file" id="import" accept=".json"></label>':''
  el('fields').innerHTML=intro+importInput+'<form id="edit">'+fields.map(f=>{
    const options=choices(f,current,data.labs)
    const value=create?r[f]||'':f==='worker'?'worker':''
    const required=['issue','due','students'].includes(f)?'':' required'
    const type=f==='attachment'?'file':['start','end','due'].includes(f)?'datetime-local':'text'
    return '<label>'+(current==='repairs'&&f==='equipment'?'故障设备':labels[f])+(options?'<select name="'+f+'" required>'+options.map(v=>attr(v,v)).join('')+'</select>':
      '<input name="'+f+'" type="'+type+'" value="'+escape(value)+'"'+required+(f==='lab'&&op==='edit'?' readonly':'')+'>')+'</label>'
  }).join('')+'<button class="primary">'+(op==='remove'?'移除记录':'提交')+'</button></form>'
  const form=el('edit')
  if(withImport)el('import').onchange=async e=>{
    try{
      const {readFile}=await import('./importer.js')
      const values=await readFile(current,e.target.files[0])
      for(const [key,value] of Object.entries(values))form.elements.namedItem(key).value=value
      el('error').textContent=''
    }catch(err){notify(err.message)}
  }
  if(create)for(const field of form.querySelectorAll('select'))if(r[field.name])field.value=r[field.name]
  form.onsubmit=async e=>{
    e.preventDefault()
    const submit=form.querySelector('button');submit.disabled=true
    try{
      const body=Object.fromEntries(new FormData(form))
      if(body.attachment){body.filename=body.attachment.name;body.attachment=await upload(body.attachment)}
      const method=op==='remove'?'DELETE':op==='edit'?'PUT':'POST'
      const path=current+(op==='new'?'':'/'+r.id+(method==='POST'?'/actions/'+op:''))
      const result=await request(path,auth,method,method==='DELETE'?undefined:body)
      dialog.close();notify(op==='quiz'?'考核'+result.result:'已更新演示记录')
      await load()
    }catch(e){notify(e.message)}finally{submit.disabled=false}
  }
  dialog.showModal()
}
function toggle(active){el('sidebar').classList.toggle('active',active);el('shade').hidden=!active}
el('actor').onchange=()=>load(true)
el('toggle').onclick=()=>toggle(true)
el('shade').onclick=()=>toggle(false)
el('close').onclick=()=>dialog.close()
document.addEventListener('click',e=>{
  const b=e.target.closest('button')
  if(!b)return
  if(b.dataset.page){current=b.dataset.page;toggle(false);render()}
  if(b.dataset.op) handle(b.dataset.op,data[current]?.find(r=>r.id===b.dataset.id)).catch(e=>notify(e.message))
})
load(true)
