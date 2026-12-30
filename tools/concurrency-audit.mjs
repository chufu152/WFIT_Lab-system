#!/usr/bin/env node
// WFIT 并发审查测试：只调用现有接口和查询隔离库，不修改业务代码。
// 运行前：准备空库、按 tools/concurrency-audit.mjs 顶部说明启动应用，并设置 WFIT_AUDIT_CONFIG。
import fs from 'node:fs'
import http from 'node:http'
import { spawn, execFileSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'

const CONFIG = process.env.WFIT_AUDIT_CONFIG || 'D:/WFIT_mysql/concurrency-audit/run-config.json'
const TEST_ENV = process.env.WFIT_TEST_ENV || 'D:/WFIT_mysql/test-env.json'
const MYSQL = process.env.WFIT_MYSQL_BIN || 'D:/WFIT_mysql/mysql-8.0.29-winx64/bin/mysql.exe'
const JAVA = process.env.WFIT_JAVA_BIN || 'C:/Users/Administrator/.jdks/ms-17.0.20.1/bin/java.exe'
const JAR = process.env.WFIT_JAR || 'D:/WFIT_project/backend/target/lab-1.0.0.jar'
const OUT = process.env.WFIT_AUDIT_OUT || 'D:/WFIT_mysql/concurrency-audit'
const readJson = path => JSON.parse(fs.readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
const cfg = readJson(CONFIG)
const secrets = readJson(TEST_ENV)
const DB_PORT=process.env.WFIT_MYSQL_PORT || '3306'
const admin=['-h','127.0.0.1','-P',DB_PORT,'-u',process.env.WFIT_MYSQL_ADMIN_USER||'root']
if(process.env.WFIT_MYSQL_ADMIN_PASSWORD)process.env.MYSQL_PWD=process.env.WFIT_MYSQL_ADMIN_PASSWORD
else admin.push('--skip-password')
const BASE = cfg.base || 'http://127.0.0.1:18080'
const BASE2 = cfg.base2 || ''
const SCHEMA = cfg.schema
const UID = `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`
const results = []
const tokens = {}
let keySeq = 0
fs.mkdirSync(OUT, { recursive: true })

function emit(kind, name, detail) {
  const line = `${kind} ${name}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`
  console.log(line)
  results.push({ kind, name, detail, line })
}
function assert(ok, message) { if (!ok) throw new Error(message) }
function sql(query, database = SCHEMA) {
  return execFileSync(MYSQL, [
    ...admin,
    '--default-character-set=utf8mb4', '-N', '-B', database, '-e', query
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}
async function request(path, { base = BASE, method = 'GET', token, body, headers = {}, timeout = 10000 } = {}) {
  const started = performance.now()
  try {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout)
    })
    const text = await response.text()
    let data = text
    try { data = text ? JSON.parse(text) : null } catch {}
    return { status: response.status, body: data, raw: text, ms: +(performance.now() - started).toFixed(1) }
  } catch (error) {
    return { status: 0, error: `${error.name}: ${error.message}`, ms: +(performance.now() - started).toFixed(1) }
  }
}
async function login(user, password, base = BASE) {
  const r = await request('/api/v1/login', { base, method: 'POST', body: { username: user, password } })
  assert(r.status === 200 && r.body.token, `登录失败 ${user}@${base}: ${JSON.stringify(r)}`)
  return r.body.token
}
function statuses(items) {
  return items.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {})
}
async function create(path, token, body, base = BASE) {
  const r = await request(path, {
    base, method: 'POST', token, body, headers: { 'Idempotency-Key': `setup-${UID}-${++keySeq}` }
  })
  assert(r.status === 200, `准备数据失败 ${path}: ${JSON.stringify(r)}`)
  return r.body
}
function labBody(suffix) {
  return {
    lab: `CA-${UID}-${suffix}`, location: `原地点-${suffix}`, area: '100.00',
    equipment: '初始设备', capacity: '50', major: '计算机', type: '专业机房'
  }
}
function stockQty(id) {
  return +sql(`SELECT JSON_UNQUOTE(JSON_EXTRACT(payload,'$.quantity')) FROM lab_record WHERE id='${id}'`)
}
function recordPayload(id) {
  const text = sql(`SELECT JSON_UNQUOTE(JSON_EXTRACT(payload,'$.progress')) FROM lab_record WHERE id='${id}'`)
  return text === 'NULL' ? null : text
}
async function delayedResponseProxy(listenPort, delayMs) {
  let backendStatus = null
  const server = http.createServer((clientReq, clientRes) => {
    const chunks = []
    clientReq.on('data', c => chunks.push(c))
    clientReq.on('end', () => {
      const body = Buffer.concat(chunks)
      const upstream = http.request({
        hostname: '127.0.0.1', port: new URL(BASE).port, path: clientReq.url,
        method: clientReq.method,
        headers: { ...clientReq.headers, host: new URL(BASE).host, 'content-length': body.length }
      }, upstreamRes => {
        backendStatus = upstreamRes.statusCode
        const responseChunks = []
        upstreamRes.on('data', c => responseChunks.push(c))
        upstreamRes.on('end', () => {
          const responseBody = Buffer.concat(responseChunks)
          // 延迟点：后端已经处理并返回完整响应后，暂缓把响应交给客户端。
          setTimeout(() => {
            if (clientRes.destroyed) return
            clientRes.writeHead(upstreamRes.statusCode, upstreamRes.headers)
            clientRes.end(responseBody)
          }, delayMs)
        })
      })
      upstream.on('error', () => { if (!clientRes.destroyed) clientRes.destroy() })
      upstream.end(body)
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(listenPort, '127.0.0.1', resolve)
  })
  return { close: () => new Promise(r => server.close(r)), backendStatus: () => backendStatus }
}

async function main() {
  emit('ENV', 'runtime', {
    schema: SCHEMA, base: BASE, base2: BASE2 || null,
    mysql: sql('SELECT VERSION()', 'mysql'),
    isolation: sql('SELECT @@transaction_isolation', 'mysql'),
    lockWaitSeconds: sql('SELECT @@innodb_lock_wait_timeout', 'mysql'),
    node: process.version
  })
  for (const role of ['admin', 'teacher', 'student', 'worker']) {
    tokens[role] = await login(role, secrets[`${role}Password`])
  }
  if (BASE2) {
    for (const role of ['admin', 'teacher']) tokens[`${role}2`] = await login(role, secrets[`${role}Password`], BASE2)
  }

  // 1. 同时创建同一实验室、同一时段的不同课程：检查数据库行锁是否保护排课约束。
  const slotLab = await create('/api/v1/labs', tokens.admin, labBody('slot'))
  const slotPath = '/api/v1/courses'
  const slotRequests = Array.from({ length: 12 }, (_, i) => request(slotPath, {
    method: 'POST', token: tokens.teacher, headers: { 'Idempotency-Key': `slot-${UID}-${i}` },
    body: {
      lab: slotLab.lab, start: '2027-03-01T09:00', end: '2027-03-01T11:00',
      semester: `并发学期-${UID}`, college: '并发学院', course: `不同课程-${i}`,
      students: 'student'
    }
  }))
  const slotResults = await Promise.all(slotRequests)
  const slotRows = +sql(`SELECT COUNT(*) FROM lab_record WHERE kind='courses' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.lab'))='${slotLab.lab}'`)
  assert(slotResults.filter(r => r.status === 200).length === 1 && slotResults.filter(r => r.status === 409).length === 11 && slotRows === 1,
    `排课约束或锁行为异常: ${JSON.stringify({ statuses: statuses(slotResults), slotRows })}`)
  emit('GUARD_OK', 'P01-slot-overlap', { concurrency: 12, delay: '无，Promise.all 同时发出', statuses: statuses(slotResults), rows: slotRows, expected: '仅 1 条成功' })

  // 2. 同一库存的 12 个并发出库，初始库存 5，每个出库 1。
  const stock = await create('/api/v1/stocks', tokens.admin, { name: `库存-${UID}`, quantity: '5', threshold: '1' })
  const outResults = await Promise.all(Array.from({ length: 12 }, (_, i) => request(`/api/v1/stocks/${stock.id}/actions/out`, {
    method: 'POST', token: tokens.admin, body: { quantity: '1' }, headers: { 'Idempotency-Key': `out-${UID}-${i}` }
  })))
  const qtyAfterOut = stockQty(stock.id)
  assert(qtyAfterOut === 0 && outResults.filter(r => r.status === 200).length === 5 && outResults.filter(r => r.status === 409).length === 7,
    `库存扣减或锁行为异常: ${JSON.stringify({ statuses: statuses(outResults), qtyAfterOut })}`)
  emit('GUARD_OK', 'P02-stock-no-negative', { concurrency: 12, initial: 5, statuses: statuses(outResults), finalQuantity: qtyAfterOut, expected: '5 成功、7 个 409、库存 0' })

  // 3. 同键同请求体必须只执行一次，并逐字节重放首次响应。
  const repairKey = `repair-${UID}`
  const repairBody = {
    lab: slotLab.lab, equipment: `设备-${UID}`, description: `重复报修-${UID}`,
    filename: 'ok.png', attachment: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  }
  const duplicateRepairs = await Promise.all([0, 1].map(() => request('/api/v1/repairs', {
    method: 'POST', token: tokens.student, body: repairBody, headers: { 'Idempotency-Key': repairKey }
  })))
  const repairRows = +sql(`SELECT COUNT(*) FROM lab_record WHERE kind='repairs' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.description'))='${repairBody.description}'`)
  assert(duplicateRepairs.every(r => r.status === 200) && repairRows === 1 &&
    duplicateRepairs[0].body.id === duplicateRepairs[1].body.id && duplicateRepairs[0].raw === duplicateRepairs[1].raw,
    `同键报修未按恰好一次执行: ${JSON.stringify({ statuses: statuses(duplicateRepairs), repairRows })}`)
  const conflictingRepair = await request('/api/v1/repairs', {
    method: 'POST', token: tokens.student, body: { ...repairBody, description: `同键不同体-${UID}` }, headers: { 'Idempotency-Key': repairKey }
  })
  assert(conflictingRepair.status === 409, `同键不同请求体未被拒绝: ${JSON.stringify(conflictingRepair)}`)
  emit('FIXED', 'I01-create-idempotent', { concurrency: 2, sameIdempotencyKey: repairKey, statuses: statuses(duplicateRepairs), rows: repairRows, distinctIds: new Set(duplicateRepairs.map(r => r.body.id)).size, sameResponse: duplicateRepairs[0].raw === duplicateRepairs[1].raw, conflictingBodyStatus: conflictingRepair.status })

  // 4. 第一次出库在后端完成后延迟响应，客户端超时；随后用同一幂等键重试。
  const retryStock = await create('/api/v1/stocks', tokens.admin, { name: `重试库存-${UID}`, quantity: '5', threshold: '1' })
  const proxy = await delayedResponseProxy(18081, 800)
  const retryBody = { quantity: '1' }
  const retryKey = `stock-retry-${UID}`
  const first = await request(`/api/v1/stocks/${retryStock.id}/actions/out`, {
    base: 'http://127.0.0.1:18081', method: 'POST', token: tokens.admin,
    body: retryBody, headers: { 'Idempotency-Key': retryKey }, timeout: 200
  })
  await new Promise(r => setTimeout(r, 1000))
  const firstBackendStatus = proxy.backendStatus()
  await proxy.close()
  const second = await request(`/api/v1/stocks/${retryStock.id}/actions/out`, {
    method: 'POST', token: tokens.admin, body: retryBody, headers: { 'Idempotency-Key': retryKey }
  })
  const retryQty = stockQty(retryStock.id)
  assert(first.status === 0 && firstBackendStatus === 200 && second.status === 200 && retryQty === 4,
    `提交后超时重试仍产生额外副作用: ${JSON.stringify({ first, firstBackendStatus, second, retryQty })}`)
  emit('FIXED', 'I02-timeout-retry-replays-first-result', {
    firstClient: { status: first.status, error: first.error, ms: first.ms }, firstBackendStatus,
    delayPosition: '后端已处理并返回代理后、客户端收到响应前延迟 800ms；客户端 200ms 超时',
    retry: { status: second.status, sameIdempotencyKey: retryKey }, initialQuantity: 5,
    finalQuantity: retryQty, expected: '首次业务成功且客户端超时；重试只重放响应，库存恰好扣减一次至 4'
  })

  // 5. 两个管理员读取同一版本；A 改地点后，B 的陈旧快照必须被拒绝。
  const editLab = await create('/api/v1/labs', tokens.admin, labBody('edit'))
  const beforeEdit = (await request('/api/v1/labs', { token: tokens.admin })).body.find(x => x.id === editLab.id)
  const editA = await request(`/api/v1/labs/${editLab.id}`, {
    method: 'PUT', token: tokens.admin, body: { ...beforeEdit, location: `地点-A-${UID}` },
    headers: { 'If-Match': beforeEdit.version, 'Idempotency-Key': `edit-a-${UID}` }
  })
  await new Promise(r => setTimeout(r, 100))
  const editB = await request(`/api/v1/labs/${editLab.id}`, {
    method: 'PUT', token: tokens.admin, body: { ...beforeEdit, equipment: `设备-B-${UID}` },
    headers: { 'If-Match': beforeEdit.version, 'Idempotency-Key': `edit-b-${UID}` }
  })
  const editAReplay = await request(`/api/v1/labs/${editLab.id}`, {
    method: 'PUT', token: tokens.admin, body: { ...beforeEdit, location: `地点-A-${UID}` },
    headers: { 'If-Match': beforeEdit.version, 'Idempotency-Key': `edit-a-${UID}` }
  })
  const missingVersion = await request(`/api/v1/labs/${editLab.id}`, {
    method: 'PUT', token: tokens.admin, body: { ...beforeEdit, location: '缺少版本' }, headers: { 'Idempotency-Key': `edit-missing-${UID}` }
  })
  const afterEdit = (await request('/api/v1/labs', { token: tokens.admin })).body.find(x => x.id === editLab.id)
  assert(editA.status === 200 && editAReplay.status === 200 && editA.raw === editAReplay.raw &&
    editB.status === 409 && missingVersion.status === 428 &&
    afterEdit.location === `地点-A-${UID}` && afterEdit.equipment === beforeEdit.equipment,
    `实验室版本控制异常: ${JSON.stringify({ editA, editAReplay, editB, missingVersion, afterEdit })}`)
  emit('FIXED', 'L01-optimistic-lock-rejects-stale-put', {
    concurrency: '两个客户端读取同一快照后交错写入', delayPosition: 'A 成功后 100ms 再发送基于旧快照的 B',
    statuses: [editA.status, editB.status], idempotentReplayStatus: editAReplay.status, identicalReplay: editA.raw === editAReplay.raw, missingVersionStatus: missingVersion.status,
    initialVersion: beforeEdit.version, finalVersion: afterEdit.version,
    finalLocation: afterEdit.location, finalEquipment: afterEdit.equipment,
    expected: 'A 成功；B 返回 409；缺 If-Match 返回 428；A 的修改不被覆盖'
  })

  // 6. 8 个不同进度都追加到事件表；同键重试不新增事件。
  const progressRepair = await create('/api/v1/repairs', tokens.student, {
    ...repairBody, description: `进度留痕-${UID}`
  })
  await create(`/api/v1/repairs/${progressRepair.id}/actions/assign`, tokens.admin, { worker: 'worker' })
  const progressResults = await Promise.all(Array.from({ length: 8 }, (_, i) => request(`/api/v1/repairs/${progressRepair.id}/actions/progress`, {
    method: 'POST', token: tokens.worker, body: { feedback: `进度-${i}-${UID}` }, headers: { 'Idempotency-Key': `progress-distinct-${UID}-${i}` }
  })))
  const finalProgress = recordPayload(progressRepair.id)
  let progressEvents = (await request(`/api/v1/repairs/${progressRepair.id}/progress`, { token: tokens.student })).body
  assert(progressResults.every(r => r.status === 200) && finalProgress && progressEvents.length === 8 &&
    new Set(progressEvents.map(x => x.feedback)).size === 8,
    `维修进度未完整留痕: ${JSON.stringify({ statuses: statuses(progressResults), finalProgress, progressEvents })}`)
  emit('FIXED', 'L02-progress-events-append-only', {
    concurrency: 8, statuses: statuses(progressResults), submittedVersions: 8,
    persistedVersions: progressEvents.length, latestProgress: finalProgress,
    expected: '主记录保留最新进度；事件表完整保存 8 条不同反馈'
  })
  const progressKey = `progress-${UID}`
  const duplicateProgress = await Promise.all([0, 1].map(() => request(`/api/v1/repairs/${progressRepair.id}/actions/progress`, {
    method: 'POST', token: tokens.worker, body: { feedback: `同键进度-${UID}` }, headers: { 'Idempotency-Key': progressKey }
  })))
  progressEvents = (await request(`/api/v1/repairs/${progressRepair.id}/progress`, { token: tokens.student })).body
  assert(duplicateProgress.every(r => r.status === 200) && duplicateProgress[0].raw === duplicateProgress[1].raw && progressEvents.length === 9,
    `同键进度重试产生额外事件: ${JSON.stringify({ statuses: statuses(duplicateProgress), count: progressEvents.length })}`)
  emit('FIXED', 'I04-progress-retry-no-extra-event', { concurrency: 2, statuses: statuses(duplicateProgress), eventsAfterEightDistinctUpdates: 8, finalEventCount: progressEvents.length })

  // 7. 同键完成请求全部重放首次成功，状态只迁移一次。
  const finishKey = `finish-${UID}`
  const versionBeforeFinish = +sql(`SELECT version FROM lab_record WHERE id='${progressRepair.id}'`)
  const finishResults = await Promise.all(Array.from({ length: 6 }, () => request(`/api/v1/repairs/${progressRepair.id}/actions/finish`, {
    method: 'POST', token: tokens.worker, body: { feedback: '修复完成' }, headers: { 'Idempotency-Key': finishKey }
  })))
  const versionAfterFinish = +sql(`SELECT version FROM lab_record WHERE id='${progressRepair.id}'`)
  assert(finishResults.every(r => r.status === 200) && new Set(finishResults.map(r => r.raw)).size === 1 && versionAfterFinish === versionBeforeFinish + 1,
    `同键完成请求未重放首次结果: ${JSON.stringify({ statuses: statuses(finishResults), versionBeforeFinish, versionAfterFinish })}`)
  emit('FIXED', 'I03-finish-idempotent-replay', { concurrency: 6, statuses: statuses(finishResults), identicalResponses: new Set(finishResults.map(r => r.raw)).size, versionBeforeFinish, versionAfterFinish, expected: '全部返回同一成功响应；版本只递增一次' })

  const conflictRepair = await create('/api/v1/repairs', tokens.student, { ...repairBody, description: `状态冲突-${UID}` })
  await create(`/api/v1/repairs/${conflictRepair.id}/actions/assign`, tokens.admin, { worker: 'worker' })
  await create(`/api/v1/repairs/${conflictRepair.id}/actions/progress`, tokens.worker, { feedback: '开始维修' })
  const conflictingFinishes = await Promise.all(Array.from({ length: 6 }, (_, i) => request(`/api/v1/repairs/${conflictRepair.id}/actions/finish`, {
    method: 'POST', token: tokens.worker, body: { feedback: `完成-${i}` }, headers: { 'Idempotency-Key': `finish-conflict-${UID}-${i}` }
  })))
  assert(conflictingFinishes.filter(r => r.status === 200).length === 1 && conflictingFinishes.filter(r => r.status === 409).length === 5,
    `不同键的完成动作未按最新状态串行校验: ${JSON.stringify(statuses(conflictingFinishes))}`)
  emit('GUARD_OK', 'I05-distinct-keys-state-conflict', { concurrency: 6, statuses: statuses(conflictingFinishes), expected: '不同逻辑请求只允许一次状态迁移，其余返回 409' })

  // 8. 旧 lab_lock 被外部事务持有 2 秒时，新写路径仍应立即完成。
  const blockedStock = await create('/api/v1/stocks', tokens.admin, { name: `锁等待-${UID}`, quantity: '0', threshold: '0' })
  const holder = spawn(MYSQL, [...admin, SCHEMA, '-e',
    'BEGIN;SELECT id FROM lab_lock WHERE id=1 FOR UPDATE;SELECT SLEEP(2);COMMIT;'], { stdio: 'ignore' })
  const holderExit = new Promise(resolve => holder.once('exit', resolve))
  await new Promise(r => setTimeout(r, 300))
  const blockedResults = await Promise.all(Array.from({ length: 5 }, (_, i) => request(`/api/v1/stocks/${blockedStock.id}/actions/in`, {
    method: 'POST', token: tokens.admin, body: { quantity: '1' }, timeout: 10000,
    headers: { 'Idempotency-Key': `lock-in-${UID}-${i}` }
  })))
  const oldLockStillHeld = holder.exitCode === null
  await holderExit
  const maxWait = Math.max(...blockedResults.map(r => r.ms))
  assert(blockedResults.every(r => r.status === 200) && oldLockStillHeld && maxWait < 1500,
    `新写路径仍受旧全局锁影响: ${JSON.stringify({ statuses: statuses(blockedResults), oldLockStillHeld, maxWait })}`)
  emit('FIXED', 'A01-no-global-lock-head-of-line', {
    concurrency: 5, delayPosition: '外部事务持有旧 lab_lock 2 秒，300ms 后同时发出 5 个库存写请求',
    statuses: statuses(blockedResults), maxMs: maxWait, oldLockStillHeld,
    expected: '5 个请求在外部事务仍持锁时全部成功；新写路径不依赖 lab_lock'
  })

  // 9. 外部事务按 lab_record -> lab_lock 加锁；应用已不读取 lab_lock，因此只等待记录锁释放。
  const deadlockStock = await create('/api/v1/stocks', tokens.admin, { name: `死锁-${UID}`, quantity: '1', threshold: '0' })
  const reverse = spawn(MYSQL, [...admin, SCHEMA, '-e',
    `BEGIN;UPDATE lab_record SET state_name=state_name WHERE id='${deadlockStock.id}';SELECT SLEEP(1);SELECT id FROM lab_lock WHERE id=1 FOR UPDATE;COMMIT;`],
    { stdio: ['ignore', 'pipe', 'pipe'] })
  let reverseOutput = ''
  reverse.stdout.on('data', c => { reverseOutput += c })
  reverse.stderr.on('data', c => { reverseOutput += c })
  const reverseExit = new Promise(resolve => reverse.once('exit', resolve))
  await new Promise(r => setTimeout(r, 300))
  const deadlockRequest = await request(`/api/v1/stocks/${deadlockStock.id}/actions/in`, {
    method: 'POST', token: tokens.admin, body: { quantity: '1' }, timeout: 10000,
    headers: { 'Idempotency-Key': `deadlock-in-${UID}` }
  })
  const reverseCode = await reverseExit
  const deadlockDetected = /Deadlock found when trying to get lock|ERROR 1213/i.test(reverseOutput)
  const finalDeadlockQty = stockQty(deadlockStock.id)
  assert(!deadlockDetected && reverseCode === 0 && deadlockRequest.status === 200 && finalDeadlockQty === 2,
    `旧锁顺序场景仍异常: ${JSON.stringify({ deadlockRequest, reverseCode, reverseOutput, finalDeadlockQty })}`)
  emit('FIXED', 'D01-legacy-lock-order-no-deadlock', {
    actors: '应用 + 一个按旧相反顺序加锁的外部 SQL 事务', delayPosition: '外部事务先锁 lab_record，300ms 后发应用请求，外部事务 1 秒后再请求旧 lab_lock',
    applicationResponse: { status: deadlockRequest.status, ms: deadlockRequest.ms },
    externalExitCode: reverseCode, deadlockDetected, finalQuantity: finalDeadlockQty,
    expected: '应用只等待 lab_record 记录锁；外部事务提交后成功，不形成死锁'
  })

  // 10. 如果配置了第二个实例，跨进程同时抢占同一时段。
  if (BASE2) {
    const multiLab = await create('/api/v1/labs', tokens.admin, labBody('multi'))
    const multiResults = await Promise.all(Array.from({ length: 12 }, (_, i) => request('/api/v1/courses', {
      base: i % 2 ? BASE2 : BASE, method: 'POST', token: i % 2 ? tokens.teacher2 : tokens.teacher,
      headers: { 'Idempotency-Key': `multi-slot-${UID}-${i}` },
      body: {
        lab: multiLab.lab, start: '2027-04-01T09:00', end: '2027-04-01T11:00',
        semester: `多实例-${UID}`, college: '并发学院', course: `跨实例课程-${i}`, students: 'student'
      }
    })))
    const multiRows = +sql(`SELECT COUNT(*) FROM lab_record WHERE kind='courses' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.lab'))='${multiLab.lab}'`)
    assert(multiRows === 1 && multiResults.filter(r => r.status === 200).length === 1 && multiResults.filter(r => r.status === 409).length === 11,
      `同库多实例排课约束或锁行为异常: ${JSON.stringify({ statuses: statuses(multiResults), multiRows })}`)
    emit('GUARD_OK', 'M01-shared-db-cross-instance-lock', { instances: 2, concurrency: 12, distribution: '交替发往两个实例', statuses: statuses(multiResults), rows: multiRows })
  }

  const bootTrials = +(process.env.WFIT_BOOT_TRIALS || 3)
  await bootRace(bootTrials)
  emit('DONE', 'summary', {
    fixed: results.filter(x => x.kind === 'FIXED').map(x => x.name),
    guards: results.filter(x => x.kind === 'GUARD_OK').map(x => x.name),
    remainingEnvironmentRisks: results.filter(x => x.kind === 'REPRODUCED').map(x => x.name),
    bootRaceTrials: bootTrials,
    note: 'FIXED 表示修复后断言通过；REPRODUCED 仅用于保留的环境风险场景，不是本轮 C1-C6 验收通过。'
  })
}

async function bootRace(trials) {
  for (let trial = 1; trial <= trials; trial++) {
    const schema = `wfit_boot_${Date.now()}_${trial}`
    sql(`CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4`, 'mysql')
    for (const host of ['localhost', '127.0.0.1']) {
      sql(`GRANT ALL PRIVILEGES ON \`${schema}\`.* TO 'wfit_test'@'${host}'`, 'mysql')
    }
    const portA = 18100 + trial * 2, portB = portA + 1
    const children = []
    const logs = []
    try {
      for (const [index, port] of [portA, portB].entries()) {
        const logPath = `${OUT}/boot-race-${trial}-${index + 1}.log`
        const fd = fs.openSync(logPath, 'w')
        const env = {
          ...process.env,
          WFIT_DB_URL: `jdbc:mysql://127.0.0.1:${DB_PORT}/${schema}?serverTimezone=Asia/Shanghai&characterEncoding=UTF-8`,
          WFIT_DB_USER: secrets.dbUser, WFIT_DB_PASSWORD: secrets.dbPassword,
          WFIT_JWT_KEY: secrets.jwtKey, WFIT_FILE_KEY: secrets.fileKey,
          WFIT_DEMO_ACCOUNTS: 'true',
          WFIT_ADMIN_PASSWORD: secrets.adminPassword, WFIT_TEACHER_PASSWORD: secrets.teacherPassword,
          WFIT_STUDENT_PASSWORD: secrets.studentPassword, WFIT_WORKER_PASSWORD: secrets.workerPassword,
          WFIT_BIND: '127.0.0.1', WFIT_PORT: String(port)
        }
        const child = spawn(JAVA, ['-jar', JAR], { cwd: 'D:/WFIT_project', env, stdio: ['ignore', fd, fd], windowsHide: true })
        children.push(child)
        logs.push(logPath)
      }
      const started = Date.now()
      let ready = [false, false]
      while (Date.now() - started < 22000) {
        for (const [i, port] of [portA, portB].entries()) {
          if (!ready[i] && children[i].exitCode === null) {
            const r = await request('/', { base: `http://127.0.0.1:${port}`, timeout: 500 })
            ready[i] = r.status === 200
          }
        }
        if ((ready[0] || children[0].exitCode !== null) && (ready[1] || children[1].exitCode !== null)) break
        await new Promise(r => setTimeout(r, 250))
      }
      // Tomcat 可能先于 ApplicationRunner 对外提供首页；继续观察，避免把半启动误判为成功。
      await new Promise(r => setTimeout(r, 4500))
      const logText = logs.map(p => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '').join('\n')
      const duplicate = /Duplicate entry '[^']+' for key 'lab_account\.PRIMARY'/.test(logText)
      const failed = children.filter(c => c.exitCode !== null && c.exitCode !== 0).length
      const accountRows = +sql('SELECT COUNT(*) FROM lab_account', schema)
      if (duplicate || failed >= 1 || accountRows !== 4) {
        emit('REPRODUCED', `B01-startup-account-race-trial-${trial}`, {
          instances: 2, start: '同一空库、同一组初始账号，两个 JVM 近乎同时启动', ready, failed,
          accountRows, duplicate, evidence: logs,
          consequence: '实例启动失败或初始账号不完整；check-then-insert 与启动时序没有原子保护'
        })
      } else {
        emit('NOT_REPRODUCED', `B01-startup-account-race-trial-${trial}`, {
          instances: 2, ready, failed, accountRows, duplicate, evidence: logs,
          note: '本次时序未触发；代码中的 check-then-insert 仍无原子保护'
        })
      }
    } finally {
      for (const child of children) {
        if (child.exitCode === null) child.kill()
      }
      await new Promise(r => setTimeout(r, 800))
      try { sql(`DROP DATABASE \`${schema}\``, 'mysql') } catch {}
    }
  }
}

main().catch(error => {
  emit('FAIL', 'unexpected', { message: error.message, stack: error.stack })
  process.exitCode = 1
}).finally(() => {
  const stamp = new Date().toISOString().replaceAll(':', '-')
  fs.writeFileSync(`${OUT}/audit-result.json`, JSON.stringify({ uid: UID, schema: SCHEMA, results }, null, 2))
  fs.writeFileSync(`${OUT}/audit-result.txt`, results.map(x => x.line).join('\n') + '\n')
  fs.writeFileSync(`${OUT}/audit-result-${stamp}.txt`, results.map(x => x.line).join('\n') + '\n')
})
