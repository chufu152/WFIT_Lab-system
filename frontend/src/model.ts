export type Row=Record<string,string>
export type Page={title:string,group:string,roles:string,add:string,fields:string,cols:string,verb:string}
export const roles:Row={ADMIN:'管理员',TEACHER:'教师',STUDENT:'学生',WORKER:'维修人员'}
export const pages:Record<string,Page>={}
const all='ADMIN TEACHER STUDENT WORKER', school='ADMIN TEACHER STUDENT', staff='TEACHER STUDENT'
function page(key:string,title:string,group:string,roles:string,add:string,verb:string,fields:string,cols:string){
  pages[key]={title,group,roles,add,verb,fields,cols}
}
const slot='lab semester college start end'
page('home','工作台','概览',all,'','','','')
page('labs','实验室信息','实验教学',all,'ADMIN','新增实验室','lab location area capacity major type equipment','lab location type major capacity area equipment')
page('courses','课程安排','实验教学',school,'ADMIN TEACHER','申请使用','course teacher students '+slot,'course lab teacher start end semester college')
page('openings','开放管理','实验教学',all,'ADMIN','发布开放时段',slot,'lab start end college semester')
page('bookings','实验室预约','实验教学',school,staff,'预约实验室',slot,'lab start end owner status')
page('reviews','三性实验认定','教学档案','ADMIN TEACHER','TEACHER','提交认定','course category attachment','course category owner status feedback created')
page('materials','实验材料','教学档案',school,staff,'上传材料','course className category attachment','filename course className category owner created')
page('checks','安全检查','安全与保障','ADMIN','ADMIN','发起检查','lab','lab power device environment issue due status')
page('training','安全培训','安全与保障',school,'ADMIN','发布培训','content question answer','question content created')
page('repairs','设备报修','安全与保障',all,staff,'故障报修','lab equipment description attachment','equipment lab description owner worker status progress')
page('stocks','耗材管理','安全与保障','ADMIN','ADMIN','登记耗材','name quantity threshold','name quantity threshold status')
page('stats','使用统计','数据分析','ADMIN','','','','')
page('devices','设备用量','数据分析','ADMIN','ADMIN','导入用量','lab semester college used available','lab semester college used available')
export const labels:Row={
  lab:'实验室编号',location:'位置',area:'面积 (㎡)',capacity:'容纳人数',major:'专业',type:'功能类型',equipment:'设备配置',
  semester:'学期',college:'学院',start:'开始时间',end:'结束时间',course:'课程',teacher:'教师账号',students:'学生账号（逗号分隔，可空）',
  owner:'提交人',created:'登记时间',status:'状态',category:'类别',attachment:'附件',filename:'文件名',className:'班级',
  power:'用电安全',device:'设备安全',environment:'环境安全',issue:'隐患描述',due:'整改期限',feedback:'处理意见',
  content:'学习内容',question:'判断题',answer:'答案',description:'故障描述',worker:'维修账号',progress:'维修进度',
  name:'耗材名称',quantity:'数量',threshold:'预警阈值',used:'已使用量',available:'可用总量',result:'审核结果'
}
export const actions:Record<string,[string,string]>={
  inspect:['填写检查','power device environment issue due'],resolve:['登记整改','feedback'],
  decide:['审核','result feedback'],assign:['派单','worker'],progress:['更新进度','feedback'],finish:['完成维修','feedback'],
  in:['入库','quantity'],out:['出库','quantity'],quiz:['参加考核','answer'],edit:['编辑',''],remove:['删除',''],reserve:['预约','']
}
export function operations(k:string,r:Row,role:string){
  const admin=role==='ADMIN'
  if(admin){
    if(k==='labs') return ['edit','remove']
    if(k==='openings') return ['remove']
    if(k==='stocks') return ['in','out']
    if(k==='reviews' && r.status==='待审核') return ['decide']
    if(k==='checks') return r.status==='待检查'?['inspect']:r.status==='待整改'?['resolve']:[]
    if(k==='repairs' && r.status==='待派单') return ['assign']
  }
  if(k==='repairs' && role==='WORKER') return r.status==='已派单'?['progress']:r.status==='维修中'?['progress','finish']:[]
  if(staff.split(' ').includes(role)){
    if(k==='training') return ['quiz']
    if(k==='openings') return ['reserve']
  }
  return []
}
export function choices(key:string,k:string,labs:Row[]):string[]|undefined{
  if(key==='lab' && k!=='labs') return labs.map(r=>r.lab)
  if(key==='category') return k==='reviews'?['综合性','设计性','创新性']:['实验报告','实验方案','耗材使用记录']
  if(['power','device','environment'].includes(key)) return ['正常','隐患']
  if(key==='answer') return ['正确','错误']
  if(key==='result') return ['通过','退回']
}
export function match(r:Row,term:string,filters:Row){
  return Object.values(r).some(v=>v.toLowerCase().includes(term.trim().toLowerCase())) &&
    Object.entries(filters).every(([key,v])=>!v || (key==='from'?r.created.slice(0,10)>=v:key==='to'?r.created.slice(0,10)<=v:r[key]===v))
}
export function totals(data:Record<string,Row[]>,filters:Row){
  const inScope=(r:Row)=>['semester','college'].every(key=>!filters[key] || r[key]===filters[key])
  const duration=(r:Row)=>(Date.parse(r.end+'Z')-Date.parse(r.start+'Z'))/3600000
  return data.labs.filter(r=>!filters.type || r.type===filters.type).map(lab=>{
    const get=(k:string)=>data[k].filter(r=>r.lab===lab.lab && inScope(r))
    const hours=(k:string)=>get(k).reduce((sum,r)=>sum+duration(r),0)
    const course=hours('courses'),booking=hours('bookings')
    const sum=(field:string)=>get('devices').reduce((n,r)=>n+Number(r[field]),0)
    const used=sum('used'),available=sum('available')
    return {lab:lab.lab,course,booking,total:course+booking,used,available}
  })
}
export function ratio(n:number,d:number){return d?(100*n/d).toFixed(1)+'%':'—'}
export function display(value:string){
  if(!value) return '—'
  return /^\d{4}-\d\d-\d\dT/.test(value)?value.slice(0,16).replace('T',' '):value
}
