// Loopback TLS and rolling-deployment rehearsal. Change the pool file atomically, one port per line.
import https from 'node:https'
import http from 'node:http'
import fs from 'node:fs'
const env=process.env
let healthy=[],cursor=0
async function check(){
  try{
    const ports=[...new Set(fs.readFileSync(env.WFIT_POOL,'utf8').trim().split(/\s+/).map(Number))]
    if(!ports.every(p=>Number.isInteger(p)&&p>=1024&&p<=65535))throw Error('invalid pool')
    healthy=(await Promise.all(ports.map(async port=>{
      try{
        const probe=await fetch('http://127.0.0.1:'+port+'/readyz',{signal:AbortSignal.timeout(1200)})
        return probe.ok?port:0
      }catch{return 0}
    }))).filter(Boolean)
  }catch{healthy=[]}
  setTimeout(check,1000)
}
await check()
https.createServer({pfx:fs.readFileSync(env.WFIT_PFX),passphrase:env.CERT_SECRET,minVersion:'TLSv1.2'},(req,res)=>{
  const port=healthy[cursor++%healthy.length]
  if(!port){res.writeHead(503);res.end();return}
  const headers={'host':'localhost','x-forwarded-for':req.socket.remoteAddress,'x-forwarded-proto':'https'}
  for(const name of ['content-type','content-length','authorization','accept','if-match','idempotency-key'])
    if(req.headers[name])headers[name]=req.headers[name]
  const upstream=http.request({host:'127.0.0.1',port,path:req.url,method:req.method,headers,timeout:20000},back=>{
    res.writeHead(back.statusCode,{...back.headers,'x-rehearsal-node':String(port)})
    back.pipe(res)
  })
  upstream.on('timeout',()=>upstream.destroy())
  upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end()})
  req.pipe(upstream)
}).listen(18443,'127.0.0.1',()=>console.log('TLS rehearsal listening on 18443'))
