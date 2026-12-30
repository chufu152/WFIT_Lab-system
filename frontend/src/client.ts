import type {Row} from './model'
export async function request(path:string,session:Row,method='GET',body?:Row,download=false,extra:Row={},onCount?:(total:number)=>void){
  const headers:Row={...extra}
  if(session.token) headers.Authorization='Bearer '+session.token
  if(body) headers['Content-Type']='application/json'
  const cancel=new AbortController()
  const timer=setTimeout(()=>cancel.abort(),20000)
  try{
    const res=await fetch('/api/v1/'+path,{method,headers,body:body?JSON.stringify(body):undefined,signal:cancel.signal})
    if(res.status===401 && session.token) throw new Error('会话已过期，请重新登录')
    if(!res.ok) throw new Error((await res.json().catch(()=>({}))).message||'请求失败（'+res.status+'），请刷新核对')
    if(res.status===204) return
    if(onCount && res.headers.has('X-Total-Count'))onCount(Number(res.headers.get('X-Total-Count')))
    return download?await res.blob():await res.json()
  }catch(e){
    if(e instanceof TypeError || cancel.signal.aborted) throw new Error('连接中断或超时，请核对记录后再操作')
    throw e
  }finally{clearTimeout(timer)}
}
export function upload(file:File):Promise<string>{
  return new Promise((resolve,reject)=>{
    if(file.size>5242880 || file.size===0) return reject(new Error('请选择不超过 5 MiB 的非空文件'))
    const reader=new FileReader()
    reader.onerror=()=>reject(new Error('文件读取失败'))
    reader.onload=()=>resolve(String(reader.result).split(',')[1])
    reader.readAsDataURL(file)
  })
}
