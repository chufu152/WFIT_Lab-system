// Local, disposable acceptance fixture. No connection to the school's systems or MySQL.
import {createServer} from 'node:http'
import {spawn,execFileSync} from 'node:child_process'
import {readFileSync,mkdtempSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {randomUUID} from 'node:crypto'
import {stripTypeScriptTypes} from 'node:module'
import {once} from 'node:events'

const root=fileURLToPath(new URL('../../',import.meta.url))
const classes=mkdtempSync(join(tmpdir(),'wfit-preview-'))
const jdk=bin=>process.env.JAVA_HOME?join(process.env.JAVA_HOME,'bin',bin):bin
execFileSync(jdk('javac'),['-encoding','UTF-8','-d',classes,
  'backend/src/main/java/cn/wfit/lab/Rules.java','backend/src/main/java/cn/wfit/lab/FileBox.java',
  'tools/preview/Preview.java'],{cwd:root,stdio:'inherit'})
const jvm=spawn(jdk('java'),['-cp',classes,'cn.wfit.lab.Preview'],{stdio:['pipe','pipe','inherit']})
const pending=[]
const enc=text=>Buffer.from(text).toString('base64')
const dec=text=>Buffer.from(text,'base64').toString()
const row=text=>Object.fromEntries(text.split(',').map(field=>field.split(':').map(dec)))
createInterface({input:jvm.stdout}).on('line',line=>pending.shift()?.(line))
jvm.on('exit',()=>{for(const done of pending.splice(0))done('500 error '+enc('演示已关闭'));server.close()})
process.on('exit',()=>jvm.kill())
function invoke(actor,method,path,body={}){
  const args=[actor,method,path,...Object.entries(body).flatMap(([k,v])=>[enc(k),enc(String(v))])]
  return new Promise(done=>{pending.push(done);jvm.stdin.write(args.join('\t')+'\n')})
}
const roles={admin:'ADMIN',teacher:'TEACHER',student:'STUDENT',worker:'WORKER'}
const sessions=new Map()
const read=path=>readFileSync(resolve(root,path),'utf8')
const assets=new Map([
  ['/',['text/html',read('tools/preview/index.html')]],
  ['/preview.js',['text/javascript',read('tools/preview/preview.js')]],
  ['/model.js',['text/javascript',stripTypeScriptTypes(read('frontend/src/model.ts'))]],
  ['/importer.js',['text/javascript',stripTypeScriptTypes(read('frontend/src/importer.ts')).replace('./model.ts','./model.js')]],
  ['/client.js',['text/javascript',stripTypeScriptTypes(read('frontend/src/client.ts'))]],
  ['/style.css',['text/css',read('frontend/src/style.css')]]
])
const server=createServer(async (req,res)=>{
  const send=(status,obj,type='application/json')=>{
    res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'"})
    res.end(type==='application/json'?JSON.stringify(obj):obj)
  }
  try{
    if(req.headers.host!=='127.0.0.1:8181'||(req.headers.origin && req.headers.origin!=='http://127.0.0.1:8181'))return send(403,{})
    if(req.url==='/favicon.ico')return send(204,null)
    if(assets.has(req.url)){const [type,src]=assets.get(req.url);return send(200,src,type)}
    if(!/^\/api\/v1\/[a-zA-Z0-9/-]+$/.test(req.url))return send(404,{})
    const path=req.url.slice(8)
    let input='',length=0
    req.setEncoding('utf8')
    for await(const chunk of req){
      if((length+=chunk.length)>7200000)return send(400,{message:'请求过大'})
      input+=chunk
    }
    const body=input?JSON.parse(input):{}
    if(path==='login' && req.method==='POST'){
      const {username}=body
      if(!Object.hasOwn(roles,username)||typeof username!=='string')return send(401,{})
      const token=randomUUID();sessions.set(token,username)
      return send(200,{username,role:roles[username],token})
    }
    const actor=sessions.get(req.headers.authorization?.replace(/^Bearer /,''))
    if(!actor)return send(401,{})
    const [status,type,data]= (await invoke(actor,req.method,path,body)).split(' ')
    if(type==='file')return send(200,Buffer.from(data,'base64'),'application/octet-stream')
    if(type==='error')return send(+status,{message:dec(data)})
    if(type==='list')return send(200,data?data.split(';').map(row):[])
    return send(+status,type==='empty'?null:row(data))
  }catch{send(400,{message:'请求无效'})}
})
server.on('error',err=>{console.error(err.message);jvm.kill();process.exitCode=1})
const sample={lab:'模拟 A101',semester:'模拟学期',college:'模拟学院'}
const day=new Date(Date.now()+86400000).toISOString().slice(0,10)
const initial=[
  ['labs',{lab:sample.lab,location:'模拟教学楼 1 层',equipment:'计算机 40 台',area:'96',capacity:'40',major:'计算机科学与技术',type:'专业实验室'}],
  ['openings',{...sample,start:day+'T08:00',end:day+'T18:00'}],
  ['courses',{...sample,start:day+'T09:00',end:day+'T11:00',course:'[模拟] 数据库实验',teacher:'teacher',students:'student'}],
  ['devices',{...sample,used:'28',available:'40'}],
  ['stocks',{name:'[模拟] 标签纸',quantity:'12',threshold:'5'}],
  ['training',{content:'模拟培训内容。离开前应核对实验记录。',question:'离开前应核对实验记录。',answer:'正确'}]
]
for(const [kind,body] of initial){
  const response=await invoke('admin','POST',kind,body)
  if(!response.startsWith('200 ')){jvm.kill();throw Error('演示初始化失败 '+kind)}
}
server.listen(8181,'127.0.0.1',()=>console.log('WFIT preview http://127.0.0.1:8181/'))
if(process.argv.includes('--test')){
  await once(server,'listening')
  const test=spawn(process.execPath,['tools/smoke.mjs','--preview'],{cwd:root,stdio:'inherit'})
  const [code]=await once(test,'exit')
  process.exitCode=code??1
  server.close();jvm.stdin.end()
}
