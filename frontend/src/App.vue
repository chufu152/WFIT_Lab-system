<script setup lang="ts">
import {computed,ref,watch,onUnmounted} from 'vue'
import {ElMessage,ElMessageBox} from 'element-plus'
import * as echarts from 'echarts'
import {labels,pages,roles,choices,actions,operations,match,totals,ratio,display} from './model'
import type {Row} from './model'
import {request,upload} from './client'
import {readFile} from './importer'

const auth=ref<Row>({}), account=ref(''), password=ref('')
const key=ref('home'), menu=ref(false), busy=ref(false), error=ref('')
const data=ref<Record<string,Row[]>>({}), query=ref(''), filters=ref<Row>({})
const modal=ref(false),action=ref(''),target=ref<Row>({}),form=ref<Row>({}),detail=ref<Row>()
const counts=ref<Record<string,number>>({})
const page=ref(1), chart=ref<HTMLElement>(), submissionKey=ref(''), progressHistory=ref<Row[]>([])
const role=computed(()=>auth.value.role), current=computed(()=>pages[key.value])
const nav=computed(()=>Object.keys(pages).filter(k=>pages[k].roles.split(' ').includes(role.value)))
const groups=computed(()=>[...new Set(nav.value.map(k=>pages[k].group))])
const labs=computed(()=>data.value.labs||[])
const rows=computed(()=>data.value[key.value]||[])
const shown=computed(()=>rows.value.filter(r=>match(r,query.value,filters.value)))
const cards=computed(()=>nav.value.filter(k=>k!=='home' && k!=='stats'))
const recent=computed(()=>cards.value.flatMap(k=>data.value[k]||[]).sort((a,b)=>b.created.localeCompare(a.created)).slice(0,7))
const filterKeys=computed(()=>({labs:['major','type'],materials:['course','className','category'],stats:['semester','college','type'],courses:['semester','college'],checks:['status'],repairs:['status']} as Record<string,string[]>)[key.value]||[])
const stats=computed(()=>totals({labs:[],courses:[],devices:[],bookings:[],...data.value},filters.value))
const verb=computed(()=>key.value==='courses' && role.value==='ADMIN'?'导入课程':current.value.verb)
const fields=computed(()=>{
  const text=action.value && action.value!=='edit'?actions[action.value][1]:current.value.fields
  return text.split(' ').filter(f=>{
    if(f==='teacher' && role.value==='TEACHER') return false
    if(f==='issue' || f==='due') return ['power','device','environment'].some(p=>form.value[p]==='隐患')
    return !!f
  })
})
function values(field:string){
  const list=key.value==='stats'?['labs','courses','bookings','devices'].flatMap(k=>data.value[k]||[]):rows.value
  return [...new Set(list.map(r=>r[field]).filter(Boolean))]
}
function go(k:string){
  key.value=k; query.value='';filters.value={};page.value=1;menu.value=false;detail.value=undefined
  if(auth.value.token)run(refresh)
}
async function logout(){
  if(!auth.value.token)return
  busy.value=true
  try{await request('logout',auth.value,'POST')}
  catch(e){if(!(e as Error).message.startsWith('会话已过期'))ElMessage.warning('服务端退出未确认，请联系管理员撤销会话')}
  finally{resetSession();busy.value=false}
}
function resetSession(){
  progressHistory.value=[];submissionKey.value=''
  auth.value={};counts.value={};data.value={};password.value='';form.value={};target.value={};modal.value=false;go('home');error.value=''
}
async function run(fn:()=>Promise<void>){
  if(busy.value)return
  busy.value=true
  try{await fn()}catch(e){
    const msg=(e as Error).message
    if(msg.startsWith('会话已过期'))resetSession()
    ElMessage.error(msg)
  }finally{busy.value=false}
}
async function refresh(){
  try{
    const home=key.value==='home'
    const modules=home?cards.value:key.value==='stats'?['labs','courses','bookings','devices']:[...new Set(['labs',key.value])]
    const session=auth.value
    const count:Record<string,number>={}
    const results=await Promise.all(modules.map(async k=>{
      const size=home?7:200
      const first:Row[]=await request(k+'?limit='+size+'&count=true',session,'GET',undefined,false,{},n=>count[k]=n)
      // Keep the home screen bounded. Load only the selected module for client-side filters.
      if(!home)for(let offset=size; offset<count[k]; offset+=size){
        const batch:Row[]=await request(k+'?limit='+size+'&offset='+offset,session)
        first.push(...batch)
        if(batch.length<size)break
      }
      return [k,first]
    }))
    if(auth.value===session){data.value=Object.fromEntries(results);counts.value=count;error.value=''}
  }catch(e){error.value='数据加载失败，请刷新重试';throw e}
}
function login(){
  run(async()=>{
    auth.value=await request('login',{},'POST',{username:account.value.trim(),password:password.value})
    password.value=''
    await refresh()
  })
}
async function open(op='',row:Row={}){
  submissionKey.value=crypto.randomUUID()
  if(op==='remove'){
    try{await ElMessageBox.confirm('确认移除 '+row.lab+' 的这条记录？','确认操作',{type:'warning'})}catch{return}
    const path=key.value+'/'+row.id
    return run(async()=>{await request(path,auth.value,'DELETE',undefined,false,{'Idempotency-Key':submissionKey.value});ElMessage.success('已移除');await refresh()})
  }
  if(op==='reserve'){go('bookings');op=''}
  target.value=row;action.value=op
  form.value=Object.fromEntries(current.value.fields.split(' ').map(k=>[k,row[k]||'']))
  if(op && op!=='edit')form.value={}
  modal.value=true
}
async function pick(e:Event){
  const input=e.target as HTMLInputElement
  const file=input.files?.[0], draft=form.value
  delete draft.filename;delete draft.attachment
  if(!file)return
  try{draft.attachment=await upload(file);draft.filename=file.name}
  catch(err){ElMessage.error((err as Error).message);input.value=''}
}
async function importRecord(e:Event){
  const input=e.target as HTMLInputElement
  const file=input.files?.[0]
  const draft=form.value
  if(!file)return
  try{
    const values=await readFile(key.value,file)
    if(form.value===draft)form.value=values
  }catch(err){ElMessage.error((err as Error).message)}finally{input.value=''}
}
function sample(){
  const slot={lab:labs.value[0]?.lab||'',semester:'模拟学期',college:'模拟学院'}
  form.value=key.value==='courses'?{...slot,course:'[模拟] 数据库实验',teacher:'teacher',students:'student',start:'2027-01-06T09:00',end:'2027-01-06T10:00'}:{...slot,used:'8',available:'12'}
}
function submit(){
  run(async()=>{
    const body:Row={}
    for(const field of fields.value){
      const v=form.value[field]?.trim()||''
      if(field!=='students' && !v)throw new Error('请填写'+labels[field])
      body[field]=v
    }
    if(body.attachment)body.filename=form.value.filename
    const op=action.value,id=target.value.id
    const path=key.value+(op==='edit'?'/'+id:op?'/'+id+'/actions/'+op:'')
    const extra:Row={'Idempotency-Key':submissionKey.value || (submissionKey.value=crypto.randomUUID())}
    if(op==='edit')extra['If-Match']=target.value.version
    const result=await request(path,auth.value,op==='edit'?'PUT':'POST',body,false,extra)
    modal.value=false;form.value={};page.value=1;submissionKey.value=''
    if(op==='quiz'){
      ElMessage({message:'本次考核'+result.result,type:result.result==='通过'?'success':'warning'})
    }else{
      ElMessage.success('已保存')
      await refresh()
    }
  })
}
function showDetail(row:Row){
  detail.value=row;progressHistory.value=[]
  if(row.kind==='repairs')run(async()=>{progressHistory.value=await request('repairs/'+row.id+'/progress',auth.value)})
}
function download(row:Row){
  run(async()=>{
    const blob=await request(row.kind+'/'+row.id+'/file',auth.value,'GET',undefined,true)
    const a=document.createElement('a')
    a.href=URL.createObjectURL(blob);a.download=row.filename;a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),30000)
  })
}
const numeric=['area','capacity','quantity','threshold','used','available']
const long=['question','content','feedback','description','issue']
const isLate=(r:Row)=>r.status==='待整改' && Date.parse(r.due+'+08:00')<Date.now()
const tone=(status:string)=>status.startsWith('待') || status==='库存预警' || status==='退回'?'warn':'good'
watch([filters,query],()=>page.value=1,{deep:true})
watch(shown,list=>{page.value=Math.min(page.value,Math.max(1,Math.ceil(list.length/10)))})
let graph:echarts.ECharts|undefined
const resize=()=>graph?.resize()
window.addEventListener('resize',resize)
watch([chart,stats],()=>{
  if(!chart.value){graph?.dispose();graph=undefined;return}
  graph??=echarts.init(chart.value)
  graph.setOption({
    color:['#2460ce','#51b9b0'],tooltip:{trigger:'axis',renderMode:'richText'},
    legend:{right:15},grid:{left:45,right:20,bottom:34},
    xAxis:{type:'category',data:stats.value.map(r=>r.lab)},yAxis:{type:'value',name:'小时'},
    series:[{name:'课程',type:'bar',stack:'hours',barMaxWidth:36,data:stats.value.map(r=>r.course)},
      {name:'预约',type:'bar',stack:'hours',data:stats.value.map(r=>r.booking)}]
  })
},{flush:'post'})
onUnmounted(()=>{window.removeEventListener('resize',resize);graph?.dispose()})
</script>
<template>
  <main v-if="!auth.token" class="signin">
    <section class="cover">
      <div class="brand"><i>W</i>潍坊理工学院</div>
      <div class="coverTitle"><small>WFIT &nbsp; / &nbsp; LABORATORY</small><h1>实验室管理系统</h1><p>实验教学 · 资源调度 · 安全保障</p></div>
      <svg viewBox="0 0 720 420" fill="none" aria-hidden="true">
        <g stroke="currentColor" stroke-width="1.6">
          <path d="M-30 320 378 115 780 316M-30 356 378 151 780 352M-30 392 378 187 780 388M-30 428 378 223 780 424"/>
          <g fill="#224da8"><path d="M76 263V135l224-111 165 83v129L242 346z"/>
            <path d="M76 135l166 83 223-111M242 218v128M76 161l166 83 223-111M76 204l166 83 223-111M76 247l166 83 223-111"/>
            <path d="M312 304V167l158-79 143 72v137l-158 79z" fill="#2e60c8"/>
            <path d="M312 167l143 72 158-79M455 239v137M312 194l143 72 158-79M312 234l143 72 158-79M312 274l143 72 158-79"/>
          </g>
          <path v-for="n in 8" :key="n" :d="'M'+(455+n*18)+' '+(239-n*9)+'v137M'+(76+n*18)+' '+(135+n*9)+'v128'"/>
          <path d="M150 134l69 34 158-79-69-34zM384 162l79 40 77-38-79-40z"/>
          <path d="M312 167v-48l158-79 143 72v48M455 239v-48l158-79M455 191l-143-72" stroke-dasharray="6 6"/>
        </g>
      </svg>
    </section>
    <section class="login">
      <form @submit.prevent="login">
        <small>WFIT LAB</small><h2>登录系统</h2><p>请使用分配的实验室账号登录</p>
        <label>账号<el-input v-model="account" required autocomplete="username" placeholder="请输入账号" size="large"/></label>
        <label>密码<el-input v-model="password" type="password" required show-password autocomplete="current-password" placeholder="请输入密码" size="large"/></label>
        <el-button type="primary" size="large" native-type="submit" :loading="busy">登 录</el-button>
      </form>
    </section>
  </main>
  <div v-else class="shell">
    <div v-if="menu" class="veil" @click="menu=false"></div>
    <aside :class="{active:menu}">
      <div class="brand"><i>W</i><div>潍坊理工学院<small>实验室管理系统</small></div></div>
      <nav v-for="g in groups" :key="g">
        <small>{{g}}</small>
        <button v-for="k in nav.filter(x=>pages[x].group===g)" :key="k" :class="{current:k===key}" @click="go(k)" :disabled="busy">
          <span class="mark"></span>{{pages[k].title}}
        </button>
      </nav>
    </aside>
    <main class="workspace">
      <header><button class="toggle" @click="menu=true" aria-label="展开菜单">☰</button>
        <span class="crumb">{{current.group}}　/　</span><strong>{{current.title}}</strong><div class="spacer"></div>
        <span class="badge">{{roles[role].slice(0,1)}}</span>{{auth.username}}<span class="crumb"> · {{roles[role]}}</span>
        <el-button link :disabled="busy" @click="logout">退出</el-button>
      </header>
      <article>
        <el-alert v-if="error" :title="error" type="error" :closable="false"/>
        <div class="heading"><div><small>WFIT &nbsp; / &nbsp; LAB</small><h2>{{key==='home'?roles[role]+'工作台':current.title}}</h2></div>
          <div class="spacer"></div><el-button :loading="busy" @click="run(refresh)">刷新</el-button>
          <el-button v-if="current.add.split(' ').includes(role)" type="primary" :disabled="busy" @click="open()">＋ {{verb}}</el-button>
        </div>
        <template v-if="key==='home'">
          <div class="cards">
            <button v-for="k in cards.filter(x=>['labs','courses','repairs','checks','bookings'].includes(x)).slice(0,4)" :key="k" @click="go(k)" :disabled="busy">
              <span>{{pages[k].title}}<b>↗</b></span><strong>{{counts[k]??data[k]?.length??'—'}}</strong><small>条记录</small>
            </button>
          </div>
          <section class="panel"><h3>近期登记</h3>
            <button class="recent" v-for="r in recent" :key="r.id" :disabled="busy" @click="go(r.kind)">
              <span>{{pages[r.kind].title}}</span><strong>{{r.course||r.name||r.equipment||r.question||r.lab}}</strong>
              <em :class="tone(r.status)">{{isLate(r)?'整改逾期':r.status}}</em><time>{{display(r.created)}}</time>
            </button>
            <el-empty v-if="!recent.length" description="暂无登记记录"/>
          </section>
        </template>
        <section v-else class="panel">
          <div class="filters">
            <el-input v-if="key!=='stats'" v-model="query" clearable placeholder="输入关键词检索"/>
            <el-select v-for="f in filterKeys" :key="f" v-model="filters[f]" clearable filterable :placeholder="'全部'+labels[f]">
              <el-option v-for="v in values(f)" :key="v" :value="v" :label="v"/>
            </el-select>
            <template v-if="key==='materials'">
              <label>起 <input type="date" v-model="filters.from"></label><label>止 <input type="date" v-model="filters.to"></label>
            </template>
            <el-button link type="primary" @click="filters={};query=''">重置</el-button>
            <div class="spacer"></div><span v-if="key!=='stats'">共 {{shown.length}} 条</span>
          </div>
          <template v-if="key==='stats'">
            <h3>计划使用时长</h3><p>课程占比按课程时长占计划总时长试算。设备使用率来自导入用量，缺少数据时显示“—”。</p>
            <div ref="chart" class="chart"></div>
            <el-table :data="stats">
              <el-table-column prop="lab" label="实验室" min-width="120"/>
              <el-table-column label="计划时长 (小时)" min-width="140"><template #default="{row}">{{row.total.toFixed(2)}}</template></el-table-column>
              <el-table-column label="课程占比" min-width="110"><template #default="{row}">{{ratio(row.course,row.total)}}</template></el-table-column>
              <el-table-column label="设备使用率" min-width="120"><template #default="{row}">{{ratio(row.used,row.available)}}</template></el-table-column>
            </el-table>
          </template>
          <template v-else>
            <p v-if="key==='bookings'">可从“开放管理”选择开放时段预约，已排课和已预约的时段不可重复占用。</p>
            <p v-if="key==='devices' || (key==='courses' && role==='ADMIN')">校内接口待联调。可导入单条 JSON 文件，核对后保存。</p>
            <el-table :data="shown.slice((page-1)*10,page*10)" row-key="id" empty-text="暂无匹配记录">
              <el-table-column v-for="col in current.cols.split(' ')" :key="col" :label="labels[col]" :min-width="['start','end','due','created'].includes(col)?166:120" show-overflow-tooltip>
                <template #default="{row}">
                  <em v-if="col==='status'" :class="tone(row.status)">{{isLate(row)?'整改逾期':row.status}}</em>
                  <span v-else>{{display(row[col])}}</span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="174" fixed="right">
                <template #default="{row}">
                  <div class="ops"><el-button link type="primary" @click="showDetail(row)">详情</el-button>
                    <el-button v-for="op in operations(key,row,role)" :key="op" link :type="op==='remove'?'danger':'primary'" :disabled="busy" @click="open(op,row)">{{actions[op][0]}}</el-button>
                    <el-button v-if="row.filename" link type="primary" @click="download(row)">下载</el-button></div>
                </template>
              </el-table-column>
            </el-table>
            <el-pagination v-model:current-page="page" layout="prev,pager,next" :page-size="10" :total="shown.length" :pager-count="5" hide-on-single-page/>
          </template>
        </section>
      </article>
    </main>
    <el-dialog :model-value="!!detail" title="记录详情" width="min(92vw,540px)" @close="detail=undefined">
      <dl v-if="detail"><template v-for="(value,field) in detail" :key="field">
        <template v-if="labels[String(field)]"><dt>{{labels[String(field)]}}</dt><dd>{{display(value)}}</dd></template>
      </template></dl>
      <section v-if="detail?.kind==='repairs'" class="progress-history">
        <h3>维修进度记录</h3>
        <p v-if="!progressHistory.length">暂无进度记录</p>
        <ol v-else><li v-for="event in progressHistory" :key="event.event_id">
          <small>{{display(event.created_at)}} · {{event.actor_name}}</small>
          <p>{{event.feedback}}</p>
        </li></ol>
      </section>
    </el-dialog>
    <el-dialog v-model="modal" :title="action?actions[action][0]:verb" width="min(94vw,560px)" top="6vh" destroy-on-close :close-on-click-modal="false">
      <div v-if="action==='quiz'" class="lesson"><p>{{target.content}}</p><strong>{{target.question}}</strong></div>
      <p v-if="action==='decide'">{{target.course}} · {{target.category}} <el-button link type="primary" @click="download(target)">下载佐证</el-button></p>
      <div v-if="!action && role==='ADMIN' && ['courses','devices'].includes(key)">
        <label>从文件读取单条记录<input type="file" accept=".json" @change="importRecord"></label>
        <el-button link type="primary" @click="sample">载入模拟样本</el-button>
      </div>
      <form id="record" class="record" @submit.prevent="submit">
        <label v-for="f in fields" :key="f">{{key==='repairs'&&f==='equipment'?'故障设备':labels[f]}}
          <el-select v-if="choices(f,key,labs)" v-model="form[f]" filterable :placeholder="'请选择'+labels[f]">
            <el-option v-for="v in choices(f,key,labs)" :key="v" :value="v" :label="v"/>
          </el-select>
          <input v-else-if="['start','end','due'].includes(f)" v-model="form[f]" type="datetime-local" required>
          <template v-else-if="f==='attachment'">
            <input type="file" required :accept="key==='repairs'?'.png,.jpg,.jpeg':'.png,.jpg,.jpeg,.pdf,.docx'" @change="pick">
            <span>最大 5 MiB · {{key==='repairs'?'故障照片 PNG / JPEG':'PDF / DOCX / PNG / JPEG'}}</span>
          </template>
          <el-input v-else v-model="form[f]" :disabled="f==='lab'&&action==='edit'" :type="long.includes(f)?'textarea':numeric.includes(f)?'number':'text'" :step="f==='area'?'0.01':'1'" :rows="3" :placeholder="f==='worker'?'请输入维修人员账号':'请输入'+labels[f]"/>
        </label>
      </form>
      <template #footer><el-button @click="modal=false" :disabled="busy">取消</el-button><el-button type="primary" native-type="submit" form="record" :loading="busy">确认提交</el-button></template>
    </el-dialog>
  </div>
</template>
