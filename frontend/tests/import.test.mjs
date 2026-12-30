import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {readImport} from '../src/importer.ts'
const sample=k=>readFileSync(new URL('../../tools/samples/'+k+'.json',import.meta.url),'utf8')
test('教务示例、设备数量转换',()=>{
  assert.equal(readImport('courses',sample('course')).students,'student')
  assert.equal(readImport('devices',sample('device')).used,'28')
})
test('不接收缺字段或非单条记录',()=>{
  for(const s of ['[]','null','x','{}']) assert.throws(()=>readImport('courses',s))
})
test('导入忽略身份与状态字段',()=>{
  const value=JSON.parse(sample('course'))
  value.owner='admin';value.status='已批准'
  assert.equal(readImport('courses',JSON.stringify(value)).owner,undefined)
  assert.equal(readImport('courses',JSON.stringify(value)).status,undefined)
})
