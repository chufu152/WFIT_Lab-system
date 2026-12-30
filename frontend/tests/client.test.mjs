import test from 'node:test'
import assert from 'node:assert/strict'
import {request} from '../src/client.ts'

test('写请求携带认证、幂等键和记录版本',async()=>{
  const original=globalThis.fetch
  let captured
  globalThis.fetch=async(url,options)=>{
    captured={url,options}
    return new Response('{"version":"4"}',{status:200,headers:{'Content-Type':'application/json'}})
  }
  try{
    const body=await request('labs/lab-1',{token:'session-token'},'PUT',{location:'新地点'},false,
      {'Idempotency-Key':'request-1','If-Match':'3'})
    assert.equal(captured.url,'/api/v1/labs/lab-1')
    assert.equal(captured.options.method,'PUT')
    assert.equal(captured.options.headers.Authorization,'Bearer session-token')
    assert.equal(captured.options.headers['Idempotency-Key'],'request-1')
    assert.equal(captured.options.headers['If-Match'],'3')
    assert.deepEqual(body,{version:'4'})
  }finally{globalThis.fetch=original}
})
