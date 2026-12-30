import test from 'node:test'
import assert from 'node:assert/strict'
import {totals,ratio,operations,match,pages,choices} from '../src/model.ts'
const lab={lab:'A101',type:'基础'}
const base={lab:'A101',semester:'模拟学期',college:'模拟学院'}
const course={...base,start:'2027-02-01T08:30',end:'2027-02-01T10:00'}
const data={labs:[lab],courses:[course],bookings:[{...base,start:'2027-02-01T10:00',end:'2027-02-01T10:30'}],devices:[{...base,used:'4',available:'10'}]}
test('F07 合计和比率',()=>{
  const r=totals(data,{semester:'模拟学期',college:'模拟学院',type:'基础'})[0]
  assert.equal(r.total,2)
  assert.equal(ratio(r.course,r.total),'75.0%')
  assert.equal(ratio(r.used,r.available),'40.0%')
})
test('F07 空数据不生成比例',()=>{
  const r=totals(data,{semester:'新学期'})[0]
  assert.equal(ratio(r.course,r.total),'—')
  assert.equal(ratio(r.used,r.available),'—')
  assert.equal(totals(data,{type:'专业'}).length,0)
})
test('F05 组合检索及起止日期',()=>{
  const row={course:'数据库',className:'测试班',created:'2027-01-20T12:00'}
  assert.ok(match(row,'数据',{course:'数据库',className:'测试班',from:'2027-01-20',to:'2027-01-20'}))
  assert.ok(!match(row,'',{to:'2027-01-19'}))
})
test('F06 工单操作按角色和进度显示',()=>{
  assert.deepEqual(operations('repairs',{status:'维修中'},'STUDENT'),[])
  assert.deepEqual(operations('repairs',{status:'维修中'},'WORKER'),['progress','finish'])
  assert.deepEqual(operations('repairs',{status:'已完成'},'WORKER'),[])
})
test('F04 认定选项和审批权限',()=>{
  assert.deepEqual(choices('category','reviews',[]),['综合性','设计性','创新性'])
  assert.deepEqual(operations('reviews',{status:'待审核'},'TEACHER'),[])
  assert.deepEqual(operations('reviews',{status:'待审核'},'ADMIN'),['decide'])
})
test('F08 预约从开放记录进入',()=>{
  assert.deepEqual(operations('openings',{},'STUDENT'),['reserve'])
  assert.ok(!pages.bookings.add.includes('WORKER'))
})
