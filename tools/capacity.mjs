// Run only with tools/capacity-seed.sql against a disposable local database.
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {performance} from 'node:perf_hooks'
import assert from 'node:assert/strict'
import fs from 'node:fs'
assert.equal(process.env.WFIT_TEST_DATABASE,'isolated')
const url=process.env.WFIT_TEST_BASE||'http://127.0.0.1:18401/api/v1/'
assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/api\/v1\/$/)
const config=JSON.parse(fs.readFileSync(process.env.WFIT_TEST_ENV,'utf8'))
const login=await fetch(url+'login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:config.adminPassword})})
assert.equal(login.status,200)
const auth={Authorization:'Bearer '+(await login.json()).token}
const readStocks=async()=>{
 const res=await fetch(url+'stocks',{headers:auth})
 assert.equal(res.status,200)
 const stock=(await res.json()).filter(r=>r.id.startsWith('fixture-'))
 assert.equal(stock.length,1000)
 return stock.reduce((n,r)=>n+Number(r.quantity),0)
}
const initial=await readStocks()
let changes=0
const out=process.env.WFIT_PERF_OUT
function record(value){
 console.log(JSON.stringify(value))
 if(out)fs.appendFileSync(out,JSON.stringify(value)+'\n')
}
async function phase(concurrency,seconds,rate=0){
 const start=performance.now(),end=start+seconds*1000
 let next=0,errors=0,writes=0,reads=0,active=0,peak=0
 const times=[],bad={},minutes=[]
 await Promise.all(Array.from({length:concurrency},async(_,index)=>{
  while(performance.now()<end){
   const i=next++
   if(rate){
     const target=start+i*1000/rate
     if(target>=end)break
     await delay(Math.max(0,target-performance.now()))
   }
   const t=performance.now(), write=i%10===0
   const min=Math.floor((t-start)/60000)
   const slice=minutes[min]??={requests:0,errors:0,times:[]}
   peak=Math.max(peak,++active)
   try{
    const kind=i%10<8?'materials':'courses'
    const id='fixture-'+String(101+(Math.floor(i/10)%1000)).padStart(6,'0')
    const path=write?'stocks/'+id+'/actions/in':kind+'?limit=20&offset='+(i%10)*20
    const response=await fetch(url+path,{signal:AbortSignal.timeout(10000),...(write?
      {method:'POST',headers:{...auth,'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:'{"quantity":"1"}'}:{headers:auth})})
    const body=await response.json()
    if(response.status!==200)throw Error('HTTP '+response.status)
    if(write){
      if(body.id!==id || !Number(body.quantity))throw Error('invalid write')
      writes++;changes++
    }else{
      if(body.length!==20||body.some(r=>r.kind!==kind))throw Error('invalid page')
      reads++
    }
   }catch(e){errors++;slice.errors++;bad[e.message]=(bad[e.message]||0)+1}
   finally{active--;const ms=performance.now()-t;times.push(ms);slice.times.push(ms);slice.requests++}
  }
 }))
 const elapsed=(performance.now()-start)/1000
 const measure=arr=>{arr.sort((a,b)=>a-b);return Object.fromEntries([50,95,99].map(q=>['p'+q,+arr[Math.ceil(arr.length*q/100)-1].toFixed(1)]))}
 const latency=measure(times),qps=+((reads+writes)/elapsed).toFixed(1),errorRate=errors/times.length
 const delta=(await readStocks())-initial
 const pass=delta===changes && errorRate<=0.005 && qps>=(rate?55:concurrency===50?100:150) &&
   latency.p95<=(concurrency===100?1000:750) && latency.p99<=(concurrency===100?2000:1500)
 record({concurrency,seconds,rate,peak,elapsed:+elapsed.toFixed(2),reads,writes,errors,bad,qps,...latency,errorRate,delta,changes,pass,
   minutes:minutes.map(s=>({n:s.requests,errors:s.errors,...measure(s.times)}))})
 if(!pass)process.exitCode=1
}
for(let i=0;i<20;i++)await (await fetch(url+'materials?limit=20',{headers:auth})).arrayBuffer()
await phase(50,60)
await phase(100,60)
await phase(50,300,60)
