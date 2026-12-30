import type {Row} from './model'
import {pages} from './model.ts'

export function readImport(kind:string,source:string):Row {
  if(!['courses','devices'].includes(kind))throw new Error('不支持该导入类型')
  let input:unknown
  try{input=JSON.parse(source.replace(/^\uFEFF/,''))}
  catch{throw new Error('请选择 UTF-8 编码的 JSON 文件')}
  if(!input || typeof input!=='object' || Array.isArray(input))
    throw new Error('一次导入一条记录，请提供单个 JSON 对象')
  const sourceRow=input as Record<string,unknown>
  const result:Row={}
  for(const key of pages[kind].fields.split(' ')){
    const value=sourceRow[key]
    if(key==='students' && value==null){result[key]='';continue}
    if(typeof value!=='string' && typeof value!=='number')throw new Error('缺少或无法读取 '+key)
    result[key]=String(value).trim()
    if(!result[key] && key!=='students')throw new Error('字段不能为空 '+key)
  }
  return result
}
export async function readFile(kind:string,file:File) {
  if(file.size>128*1024)throw new Error('单条导入文件不能超过 128 KiB')
  return readImport(kind,await file.text())
}
