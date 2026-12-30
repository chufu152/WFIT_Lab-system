// Run only against an isolated local test database. Rows are retained for inspection.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {totals,ratio} from '../frontend/src/model.ts'
const preview=process.argv.includes('--preview')
if(!preview)assert.equal(process.env.WFIT_TEST_DATABASE,'isolated','仅允许在独立测试库中运行')
const base=process.env.WFIT_TEST_BASE || (preview?'http://127.0.0.1:8181/api/v1/':'http://127.0.0.1:8080/api/v1/')
const tokens={}
let keySeq=0
async function call(user,path,body,expected=200,binary=false){
  const headers={'Content-Type':'application/json'}
  if(user)headers.Authorization='Bearer '+tokens[user]
  if(body && path!=='login')headers['Idempotency-Key']=`smoke-${++keySeq}-${randomUUID()}`
  const result=await fetch(base+path,{method:body?'POST':'GET',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(20000)})
  assert.equal(result.status,expected,user+' '+path+' HTTP '+result.status)
  if(!result.ok)return
  return binary?Buffer.from(await result.arrayBuffer()):result.json()
}
for(const username of ['admin','teacher','student','worker']){
  const password=preview?'simulation':process.env['WFIT_'+username.toUpperCase()+'_PASSWORD']
  assert.ok(password,'缺少测试密码 '+username)
  const account=await call(null,'login',{username,password})
  assert.equal(account.role,username.toUpperCase())
  tokens[username]=account.token
}
await call(null,'labs',undefined,401)
console.log(preview?'B01 模拟身份与未认证拦截通过':'B01 账号登录与未认证拦截通过')
const lab='TEST-'+randomUUID().slice(0,8)
const room={lab,location:'隔离测试库',area:'45',capacity:'40',equipment:'模拟设备',major:'测试',type:'测试'}
await call('student','labs',{...room,role:'ADMIN'},403)
await call('admin','labs',room)
assert.ok((await call('student','labs')).some(r=>r.lab===lab))
console.log('B02 实验室已写入并查回，重启后单独核对',lab)
const dims={lab,semester:'模拟学期',college:'模拟学院'}
const slot={...dims,start:'2027-01-01T09:00',end:'2027-01-01T11:00'}
const course={...slot,course:'[模拟] 实验课',teacher:'teacher',students:'student'}
await call('admin','openings',{...slot,end:'2027-01-01T16:00'})
const statuses=await Promise.all([0,1].map(async i=> (await fetch(base+'courses',{
  method:'POST',headers:{Authorization:'Bearer '+tokens.teacher,'Content-Type':'application/json',
    'Idempotency-Key':`smoke-course-${i}-${randomUUID()}`},
  body:JSON.stringify(course),signal:AbortSignal.timeout(20000)
})).status))
assert.deepEqual(statuses.sort(),[200,409])
assert.equal((await call('student','courses')).filter(r=>r.lab===lab).length,1)
await call('student','bookings',slot,409)
await call('student','bookings',{...dims,start:'2027-01-01T11:00',end:'2027-01-01T12:00'})
console.log('B03 并发时段互斥与相邻预约通过')
const act=(user,row,op,body,status)=>call(user,row.kind+'/'+row.id+'/actions/'+op,body,status)
const check=await call('admin','checks',{lab})
await act('admin',check,'inspect',{power:'正常',device:'隐患',environment:'正常',issue:'测试',due:'2027-01-02T09:00'})
assert.equal((await act('admin',check,'resolve',{feedback:'测试完成'})).status,'已完成')
console.log('B04 检查整改通过')
const attachment='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const file={filename:'sample.png',attachment}
const review=await call('teacher','reviews',{course:lab,category:'创新性',...file})
await act('admin',review,'decide',{result:'通过',feedback:'测试审核'})
const item=await call('student','materials',{course:lab,className:'模拟班',category:'实验报告',...file})
const path='materials/'+item.id+'/file'
await call('teacher',path,undefined,404)
assert.deepEqual(await call('student',path,undefined,200,true),Buffer.from(attachment,'base64'))
console.log('B05 认定与附件权限通过')
const repair=await call('student','repairs',{lab,equipment:'测试设备',description:'测试故障',...file})
await act('admin',repair,'assign',{worker:'worker'})
await act('worker',repair,'progress',{feedback:'已接单'})
await act('worker',repair,'finish',{feedback:'已处理'})
await act('worker',repair,'finish',{feedback:'重复'},409)
assert.equal((await call('student','repairs')).find(r=>r.id===repair.id).status,'已完成')
console.log('B06 报修闭环通过')
const stock=await call('admin','stocks',{name:lab,quantity:'5',threshold:'3'})
assert.equal((await act('admin',stock,'out',{quantity:'2'})).status,'库存预警')
const lesson=await call('admin','training',{content:lab+' 模拟培训',question:'本题为模拟题',answer:'正确'})
assert.equal((await act('student',lesson,'quiz',{answer:'正确'})).result,'通过')
await call('admin','devices',{...dims,used:'1',available:'2'})
const stats=totals({labs:[room],courses:await call('admin','courses'),bookings:await call('admin','bookings'),devices:await call('admin','devices')},dims)[0]
assert.equal(stats.total,3)
assert.equal(ratio(stats.used,stats.available),'50.0%')
console.log('B07 库存、培训和统计通过，测试编号',lab)
