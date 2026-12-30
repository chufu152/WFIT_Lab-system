#!/usr/bin/env node
// WFIT 实验室管理系统上线前审查脚本（仅使用隔离数据库和临时应用实例，不修改业务代码）。
//
// 用法：
//   node tools/prelaunch-audit.mjs
// 可选环境变量：
//   WFIT_PRELAUNCH_BOOT_TRIALS=3  追加“空库多实例同时启动”竞态轮数（默认 0）
//   WFIT_TEST_ENV=...              测试环境配置（默认 D:/WFIT_mysql/test-env.json）
//   WFIT_JAVA_BIN / WFIT_JAR / WFIT_MYSQL_BIN / WFIT_PRELAUNCH_OUT
//   WFIT_MYSQL_HOST / WFIT_MYSQL_PORT / WFIT_MYSQL_ADMIN_USER / WFIT_MYSQL_ADMIN_PASSWORD
//
// 说明：命令本身会创建临时库、启动临时 JAR、注入仅存在于隔离库的延迟触发器，结束后停止进程并删除临时库。
// 不会打印数据库密码、账号密码、JWT 或文件密钥。

import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HELP = `
WFIT 上线前隔离审查脚本
命令：
  node tools/prelaunch-audit.mjs
  $env:WFIT_PRELAUNCH_BOOT_TRIALS='3'; node tools/prelaunch-audit.mjs

脚本会在当前隔离 MySQL 中新建临时库、启动临时 JAR、运行下列用例并清理临时进程和临时库：
  T01 并发：实验室编号首尾空格导致互斥键不一致
  T02 并发：课程实验室首尾空格导致互斥键不一致
  T03 边界：超长互斥键是否导致 HTTP 500
  T04 协议：不携带 Idempotency-Key 时写请求是否被拒绝且不落库
  T05 数据：管理员建课是否校验教师账号和学生账号
  T06 留痕：完成维修反馈是否进入进度历史
  T07 安全：登录限流、账号时序差与 JWT 有效期（环境观测）
  G01 防护：培训答案隐藏与答题结果
  G02 防护：材料附件跨账号隔离
  G03 防护：伪造 PNG 拒绝且不落库
  B01 条件：空库多实例同时启动竞态（仅 WFIT_PRELAUNCH_BOOT_TRIALS>0 时）

退出码：0 全部通过；1 发现问题；2 运行环境或脚本异常。
结果文件写入 WFIT_PRELAUNCH_OUT 下的 latest.txt / latest.json。
`
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(HELP.trim())
  process.exit(0)
}

const TEST_ENV = process.env.WFIT_TEST_ENV || 'D:/WFIT_mysql/test-env.json'
const MYSQL = process.env.WFIT_MYSQL_BIN || 'D:/WFIT_mysql/mysql-8.0.29-winx64/bin/mysql.exe'
const JAVA = process.env.WFIT_JAVA_BIN || 'C:/Users/Administrator/.jdks/ms-17.0.20.1/bin/java.exe'
const JAR = process.env.WFIT_JAR || path.join(ROOT, 'backend', 'target', 'lab-1.0.0.jar')
const OUT = process.env.WFIT_PRELAUNCH_OUT || 'D:/WFIT_mysql/prelaunch-audit'
const DB_HOST = process.env.WFIT_MYSQL_HOST || '127.0.0.1'
const DB_PORT = process.env.WFIT_MYSQL_PORT || '3306'
const DB_ADMIN_USER = process.env.WFIT_MYSQL_ADMIN_USER || 'root'
const DB_ADMIN_PASSWORD = process.env.WFIT_MYSQL_ADMIN_PASSWORD || ''
const BOOT_TRIALS = Math.max(0, Number.parseInt(process.env.WFIT_PRELAUNCH_BOOT_TRIALS || '0', 10) || 0)
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const PNG_BYTES = Buffer.from(PNG, 'base64')
const UID = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`
const STAMP = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')

const results = []
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function emit(kind, id, data) {
  const record = { kind, id, at: new Date().toISOString(), ...data }
  results.push(record)
  console.log(`[${kind}] ${id} ${JSON.stringify(data)}`)
}

function readConfig() {
  if (!fs.existsSync(TEST_ENV)) throw new Error(`找不到测试环境配置 ${TEST_ENV}`)
  if (!fs.existsSync(JAR)) throw new Error(`找不到 JAR ${JAR}，请先构建或设置 WFIT_JAR`)
  if (!fs.existsSync(MYSQL)) throw new Error(`找不到 mysql 客户端 ${MYSQL}`)
  if (!fs.existsSync(JAVA)) throw new Error(`找不到 java ${JAVA}`)
  return JSON.parse(fs.readFileSync(TEST_ENV, 'utf8').replace(/^\uFEFF/, ''))
}

function sqlLit(value) {
  return `'${String(value).replaceAll('\\', '\\\\').replaceAll("'", "''")}'`
}

function adminSql(query, database = '') {
  const args = [
    '-h', DB_HOST, '-P', String(DB_PORT), '-u', DB_ADMIN_USER,
    '--default-character-set=utf8mb4', '-N', '-B'
  ]
  if (!DB_ADMIN_PASSWORD) args.push('--skip-password')
  if (database) args.push(database)
  args.push('-e', query)
  const env = { ...process.env }
  if (DB_ADMIN_PASSWORD) env.MYSQL_PWD = DB_ADMIN_PASSWORD
  const result = spawnSync(MYSQL, args, {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true
  })
  if (result.error) throw new Error(`无法执行 mysql: ${result.error.message}`)
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim().slice(0, 800)
    throw new Error(`mysql 执行失败（exit=${result.status}）: ${detail}`)
  }
  return (result.stdout || '').trim()
}

function createSchema(secrets) {
  const schema = `wfit_prelaunch_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`
  adminSql(`CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4`, 'mysql')
  for (const host of ['localhost', '127.0.0.1']) {
    adminSql(`GRANT ALL PRIVILEGES ON \`${schema}\`.* TO ${sqlLit(secrets.dbUser)}@${sqlLit(host)}`, 'mysql')
  }
  return schema
}

function dropSchema(schema) {
  if (!schema) return
  adminSql(`DROP DATABASE IF EXISTS \`${schema}\``, 'mysql')
}

async function getFreePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}

function appEnv(secrets, schema, port) {
  return {
    ...process.env,
    WFIT_DB_URL: `jdbc:mysql://${DB_HOST}:${DB_PORT}/${schema}?serverTimezone=Asia/Shanghai&characterEncoding=UTF-8`,
    WFIT_DB_USER: secrets.dbUser,
    WFIT_DB_PASSWORD: secrets.dbPassword,
    WFIT_JWT_KEY: secrets.jwtKey,
    WFIT_FILE_KEY: secrets.fileKey,
    WFIT_DEMO_ACCOUNTS: 'true',
    WFIT_ADMIN_PASSWORD: secrets.adminPassword,
    WFIT_TEACHER_PASSWORD: secrets.teacherPassword,
    WFIT_STUDENT_PASSWORD: secrets.studentPassword,
    WFIT_WORKER_PASSWORD: secrets.workerPassword,
    WFIT_BIND: '127.0.0.1',
    WFIT_PORT: String(port)
  }
}

function spawnApp(secrets, schema, port, logPath) {
  const fd = fs.openSync(logPath, 'w')
  let child
  try {
    child = spawn(JAVA, ['-jar', JAR], {
      cwd: ROOT,
      env: appEnv(secrets, schema, port),
      stdio: ['ignore', fd, fd],
      windowsHide: true
    })
  } finally {
    fs.closeSync(fd)
  }
  return { child, logPath, port, base: `http://127.0.0.1:${port}` }
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return
  child.kill()
  for (let i = 0; i < 30 && child.exitCode === null; i++) await sleep(100)
  if (child.exitCode === null) child.kill('SIGKILL')
  await sleep(250)
}

function logTail(logPath, max = 2500) {
  try {
    const text = fs.readFileSync(logPath, 'utf8')
    return text.slice(-max)
  } catch {
    return ''
  }
}

async function requestApi(base, method, pathname, { token, body, headers = {}, timeout = 15000, raw = false } = {}) {
  const requestHeaders = { ...headers }
  if (token) requestHeaders.Authorization = `Bearer ${token}`
  if (body !== undefined) requestHeaders['Content-Type'] = 'application/json'
  const started = performance.now()
  try {
    const response = await fetch(base + pathname, {
      method,
      headers: requestHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout)
    })
    const ms = +(performance.now() - started).toFixed(1)
    if (raw) {
      const bytes = Buffer.from(await response.arrayBuffer())
      return { status: response.status, bytes, ms, headers: response.headers }
    }
    const text = await response.text()
    let parsed = null
    try { parsed = text ? JSON.parse(text) : null } catch {}
    return { status: response.status, body: parsed, text, ms, headers: response.headers }
  } catch (error) {
    return { status: 0, error: `${error.name}: ${error.message}`, ms: +(performance.now() - started).toFixed(1), headers: new Headers() }
  }
}

function countStatuses(items) {
  return items.reduce((map, item) => {
    const key = String(item.status)
    map[key] = (map[key] || 0) + 1
    return map
  }, {})
}

async function login(base, username, password, timeout = 7000) {
  return requestApi(base, 'POST', '/api/v1/login', { body: { username, password }, timeout })
}

async function loginToken(base, secrets, role) {
  const response = await login(base, role, secrets[`${role}Password`])
  if (response.status !== 200 || !response.body?.token) {
    throw new Error(`登录失败 ${role}: status=${response.status} body=${JSON.stringify(response.body)}`)
  }
  return response.body.token
}

async function waitReady(app, secrets) {
  const started = Date.now()
  let last = null
  while (Date.now() - started < 45000) {
    if (app.child.exitCode !== null) {
      throw new Error(`应用提前退出（exit=${app.child.exitCode}）\n${logTail(app.logPath)}`)
    }
    last = await fetch(new URL('/readyz',app.base),{signal:AbortSignal.timeout(2000)}).catch(()=>({status:0}))
    if (last.status === 200) return
    await sleep(350)
  }
  throw new Error(`应用在 45 秒内未就绪，最后响应 status=${last?.status}\n${logTail(app.logPath)}`)
}

async function createRecord(base, token, pathname, body, key) {
  const response = await requestApi(base, 'POST', pathname, {
    token,
    body,
    headers: key ? { 'Idempotency-Key': key } : {}
  })
  if (response.status !== 200 || !response.body?.id) {
    throw new Error(`准备数据失败 ${pathname}: status=${response.status} body=${JSON.stringify(response.body)}`)
  }
  return response.body
}

const LAB_TEMPLATE = {
  location: '上线前测试楼',
  area: '88.50',
  equipment: '并发测试设备',
  capacity: '40',
  major: '计算机',
  type: '专业机房'
}

const TRIGGER_SQL = `CREATE TRIGGER pl_race_delay BEFORE INSERT ON lab_record FOR EACH ROW SET @pl_race_sleep = IF(((NEW.kind='labs' AND JSON_UNQUOTE(JSON_EXTRACT(NEW.payload,'$.lab')) LIKE 'PLRACE-%') OR (NEW.kind='courses' AND JSON_UNQUOTE(JSON_EXTRACT(NEW.payload,'$.course')) LIKE 'PLRACE-%')), SLEEP(0.8), 0)`

async function runCase(id, fn) {
  try {
    await fn()
  } catch (error) {
    emit('ERROR', id, { message: error?.message || String(error) })
  }
}

async function bootRace(secrets, trials) {
  for (let trial = 1; trial <= trials; trial++) {
    let schema = ''
    const apps = []
    try {
      schema = createSchema(secrets)
      const portA = await getFreePort()
      const portB = await getFreePort()
      const logA = path.join(OUT, `boot-${STAMP}-${trial}-1.log`)
      const logB = path.join(OUT, `boot-${STAMP}-${trial}-2.log`)
      apps.push(spawnApp(secrets, schema, portA, logA))
      apps.push(spawnApp(secrets, schema, portB, logB))

      const started = Date.now()
      const ready = [false, false]
      while (Date.now() - started < 25000) {
        for (const [index, app] of apps.entries()) {
          if (!ready[index] && app.child.exitCode === null) {
            const response = await fetch(new URL('/readyz',app.base), {signal:AbortSignal.timeout(600)}).catch(()=>({status:0}))
            ready[index] = response.status === 200
          }
        }
        if (apps.every((app, index) => ready[index] || app.child.exitCode !== null)) break
        await sleep(250)
      }
      // 保持原观察时长以捕捉异常退出，readyz 经 ApplicationRunner 完成后才会通过。
      await sleep(4500)
      const logText = apps.map(app => logTail(app.logPath, 20000)).join('\n')
      const duplicate = /Duplicate entry '[^']+' for key 'lab_account\.PRIMARY'/.test(logText)
      const failed = apps.filter(app => app.child.exitCode !== null && app.child.exitCode !== 0).length
      const accounts = +(adminSql('SELECT COUNT(*) FROM lab_account', schema) || 0)
      const reproduced = !ready.every(Boolean) || duplicate || failed >= 1 || accounts !== 4
      emit(reproduced ? 'ISSUE' : 'PASS', `B01-boot-race-trial-${trial}`, {
        instances: 2,
        start: '同一空库，两个 JVM 同时启动',
        ready,
        failedInstances: failed,
        accountRows: accounts,
        duplicateAccountKey: duplicate,
        expected: '双实例均能正常启动或安全退出；账号恰好 4 个且无 Duplicate entry',
        consequenceIfFailed: '启动失败实例退出或账号初始化不完整',
        logFiles: [path.basename(logA), path.basename(logB)]
      })
    } catch (error) {
      emit('ERROR', `B01-boot-race-trial-${trial}`, { message: error?.message || String(error) })
    } finally {
      for (const app of apps) await stopChild(app.child)
      await sleep(400)
      try { dropSchema(schema) } catch (error) {
        emit('WARN', `B01-cleanup-trial-${trial}`, { message: error?.message || String(error) })
      }
    }
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const secrets = readConfig()

  let schema = ''
  let app = null
  const tokens = {}
  let roomLab = ''

  try {
    // 1. 确认隔离 MySQL 可用并建立本次专用库。
    let mysqlVersion = ''
    try {
      mysqlVersion = adminSql('SELECT VERSION()', 'mysql')
    } catch (error) {
      throw new Error(`无法连接 MySQL ${DB_HOST}:${DB_PORT}（${error.message}）。请先启动便携 MySQL 后重试。`)
    }
    schema = createSchema(secrets)

    // 2. 启动临时 JAR；轮询 admin 登录成功，确保 ApplicationRunner 已完成。
    const port = await getFreePort()
    const logPath = path.join(OUT, `app-${STAMP}.log`)
    app = spawnApp(secrets, schema, port, logPath)
    await waitReady(app, secrets)

    for (const role of ['admin', 'teacher', 'student', 'worker']) {
      tokens[role] = await loginToken(app.base, secrets, role)
    }

    const accounts = +(adminSql('SELECT COUNT(*) FROM lab_account', schema) || 0)
    const isolation = adminSql('SELECT @@transaction_isolation', 'mysql')
    const lockWait = adminSql('SELECT @@innodb_lock_wait_timeout', 'mysql')
    emit('ENV', 'runtime', {
      node: process.version,
      mysql: mysqlVersion,
      mysqlAccountCount: accounts,
      isolation,
      innodbLockWaitTimeoutSeconds: +lockWait,
      jar: path.basename(JAR),
      jarModifiedAt: fs.statSync(JAR).mtime.toISOString(),
      appPort: port,
      bootRaceTrials: BOOT_TRIALS,
      note: '仅使用临时隔离库和临时实例；未读取生产配置。'
    })
    if (accounts !== 4) {
      emit('WARN', 'bootstrap-accounts', { accounts, expected: 4, note: '空库首次启动应只初始化四个引导账号' })
    }

    // 只作用于隔离库的 BEFORE INSERT 延迟触发器：用于在业务快照读取之后、插入之前拉开窗口。
    adminSql('DROP TRIGGER IF EXISTS pl_race_delay', schema)
    adminSql(TRIGGER_SQL, schema)

    const api = (method, pathname, options = {}) => requestApi(app.base, method, pathname, options)

    // T01 实验室创建：同一逻辑编号带首尾空格并发创建。
    await runCase('T01-whitespace-lock-labs', async () => {
      const marker = `PLRACE-${UID}-L`
      const [a, b] = await Promise.all([
        api('POST', '/api/v1/labs', { token: tokens.admin, body: { ...LAB_TEMPLATE, lab: marker }, headers: { 'Idempotency-Key': `t01-a-${UID}` } }),
        api('POST', '/api/v1/labs', { token: tokens.admin, body: { ...LAB_TEMPLATE, lab: ` ${marker} ` }, headers: { 'Idempotency-Key': `t01-b-${UID}` } })
      ])
      const rows = +(adminSql(`SELECT COUNT(*) FROM lab_record WHERE kind='labs' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.lab'))=${sqlLit(marker)}`, schema) || 0)
      const statuses = countStatuses([a, b])
      const passed = statuses['200'] === 1 && statuses['409'] === 1 && rows === 1
      emit(passed ? 'PASS' : 'ISSUE', 'T01-whitespace-lock-labs', {
        concurrency: 2,
        delay: '隔离库 BEFORE INSERT 触发器 SLEEP(0.8)，位于业务快照读取之后、插入提交之前',
        inputs: [`labs.lab=${marker}`, `labs.lab=" ${marker} "`],
        statuses,
        persistedRows: rows,
        distinctIds: new Set([a.body?.id, b.body?.id].filter(Boolean)).size,
        expected: '恰好 1×200、1×409、库中 1 条；互斥键应基于 trim 后编号',
        actual: passed ? '符合预期' : '同一逻辑编号并发创建未被互斥'
      })
    })

    // 创建后续测试共用的正常实验室。
    roomLab = `PL-ROOM-${UID}`
    await createRecord(app.base, tokens.admin, '/api/v1/labs', { ...LAB_TEMPLATE, lab: roomLab }, `setup-room-${UID}`)

    // T02 课程创建：同一实验室编号首尾空格绕过房间互斥，同时段并发排课。
    await runCase('T02-whitespace-lock-courses', async () => {
      const marker = `PLRACE-${UID}-C`
      const baseBody = {
        start: '2027-06-01T09:00',
        end: '2027-06-01T11:00',
        semester: `PL-${UID}`,
        college: '上线前测试学院',
        course: marker,
        students: 'student'
      }
      const [a, b] = await Promise.all([
        api('POST', '/api/v1/courses', { token: tokens.teacher, body: { ...baseBody, lab: roomLab }, headers: { 'Idempotency-Key': `t02-a-${UID}` } }),
        api('POST', '/api/v1/courses', { token: tokens.teacher, body: { ...baseBody, lab: ` ${roomLab} ` }, headers: { 'Idempotency-Key': `t02-b-${UID}` } })
      ])
      const rows = +(adminSql(`SELECT COUNT(*) FROM lab_record WHERE kind='courses' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.course'))=${sqlLit(marker)}`, schema) || 0)
      const statuses = countStatuses([a, b])
      const passed = statuses['200'] === 1 && statuses['409'] === 1 && rows === 1
      emit(passed ? 'PASS' : 'ISSUE', 'T02-whitespace-lock-courses', {
        concurrency: 2,
        delay: '隔离库 BEFORE INSERT 触发器 SLEEP(0.8)，位于业务快照读取之后、插入提交之前',
        inputs: [`courses.lab=${roomLab}`, `courses.lab=" ${roomLab} "`, 'start=2027-06-01T09:00', 'end=2027-06-01T11:00'],
        statuses,
        persistedRows: rows,
        expected: '恰好 1×200、1×409、库中 1 条；同时段同实验室不得重复',
        actual: passed ? '符合预期' : '同时段同实验室出现重复课程记录'
      })
    })

    // T03 超长互斥键边界：管理员超长实验室编号，以及学生带空格的修复实验室编号。
    await runCase('T03-overlong-mutex-key-500', async () => {
      const longLab = 'L'.repeat(200)
      const r1 = await api('POST', '/api/v1/labs', {
        token: tokens.admin,
        body: { ...LAB_TEMPLATE, lab: longLab },
        headers: { 'Idempotency-Key': `t03-a-${UID}` }
      })
      const paddedLab = `${' '.repeat(180)}${roomLab}`
      const r2 = await api('POST', '/api/v1/repairs', {
        token: tokens.student,
        body: { lab: paddedLab, equipment: '边界测试设备', description: '边界测试描述', filename: 'edge.png', attachment: PNG },
        headers: { 'Idempotency-Key': `t03-b-${UID}` }
      })
      const statuses = countStatuses([r1, r2])
      const passed = r1.status > 0 && r1.status < 500 && r2.status > 0 && r2.status < 500
      emit(passed ? 'PASS' : 'ISSUE', 'T03-overlong-mutex-key-500', {
        cases: [
          { name: 'admin-create-lab', input: 'lab=L×200', status: r1.status, bodyExcerpt: String(r1.text || '').slice(0, 160) },
          { name: 'student-create-repair-padded-lab', input: `lab=space×180 + ${roomLab}`, status: r2.status, bodyExcerpt: String(r2.text || '').slice(0, 160) }
        ],
        statuses,
        expected: '超长/带首尾空格输入应返回明确 4xx，或规范化后按规则成功；不得返回 500',
        actual: passed ? '未出现 500' : '互斥键超过 lab_mutex.lock_key VARCHAR(200) 长度，返回 500'
      })
    })

    // T04 不携带 Idempotency-Key 的两次相同创建。
    await runCase('T04-optional-idempotency-duplicates', async () => {
      const course = `PL-NOKEY-${UID}`
      const body = {
        course,
        className: '计科2502',
        category: '实验报告',
        filename: `nokey-${UID}.png`,
        attachment: PNG
      }
      const a = await api('POST', '/api/v1/materials', { token: tokens.student, body })
      const b = await api('POST', '/api/v1/materials', { token: tokens.student, body })
      const rows = +(adminSql(`SELECT COUNT(*) FROM lab_record WHERE kind='materials' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.course'))=${sqlLit(course)}`, schema) || 0)
      const ids = [a.body?.id, b.body?.id].filter(Boolean)
      const passed = rows <= 1 && [a, b].every(r => r.status === 400 || r.status === 428)
      emit(passed ? 'PASS' : 'ISSUE', 'T04-optional-idempotency-duplicates', {
        requests: 2,
        idempotencyHeader: '未携带',
        statuses: countStatuses([a, b]),
        persistedRows: rows,
        distinctIds: new Set(ids).size,
        expected: '写请求必须携带 Idempotency-Key；缺失时返回 400/428 且不写入业务记录',
        actual: passed ? '缺失幂等键已被拒绝且未落库' : '未携带幂等键仍被接受或产生重复记录'
      })
    })

    // T05 管理员建课的教师/学生账号校验。
    await runCase('T05-course-account-validation', async () => {
      const marker = `PL-BADACCT-${UID}`
      const missingTeacher = `pl_missing_teacher_${UID}`
      const missingStudent = `pl_missing_student_${UID}`
      const body = {
        lab: roomLab,
        start: '2031-03-01T09:00',
        end: '2031-03-01T10:00',
        semester: `PL-${UID}-T5`,
        college: '上线前测试学院',
        course: marker,
        teacher: missingTeacher,
        students: `${missingStudent},worker`
      }
      const created = await api('POST', '/api/v1/courses', {
        token: tokens.admin,
        body,
        headers: { 'Idempotency-Key': `t05-${UID}` }
      })
      let visibility = null
      if (created.status === 200 && created.body?.id) {
        const listed = async token => {
          const result = await api('GET', '/api/v1/courses', { token })
          return result.status === 200 && Array.isArray(result.body) && result.body.some(item => item.id === created.body.id)
        }
        visibility = {
          teacherSees: await listed(tokens.teacher),
          studentSees: await listed(tokens.student),
          adminSees: await listed(tokens.admin)
        }
      }
      const passed = created.status >= 400 && created.status < 500
      emit(passed ? 'PASS' : 'ISSUE', 'T05-course-account-validation', {
        input: { teacher: missingTeacher, students: body.students },
        createStatus: created.status,
        createdRecordId: created.body?.id || null,
        visibility,
        expected: '教师/学生账号字段应校验存在且角色匹配，非法返回 400；若允许外部字符串，需明确业务口径',
        actual: passed ? '已拒绝非法账号' : '创建成功，且无对应账号可看到该课程（仅管理员可见）'
      })
    })

    // T06 维修进度留痕：progress 与 finish 两个动作。
    await runCase('T06-repair-finish-history', async () => {
      const repair = await createRecord(app.base, tokens.student, '/api/v1/repairs', {
        lab: roomLab,
        equipment: `PL-设备-${UID}`,
        description: `PL-完成留痕-${UID}`,
        filename: `repair-${UID}.png`,
        attachment: PNG
      }, `t06-repair-${UID}`)
      await createRecord(app.base, tokens.admin, `/api/v1/repairs/${repair.id}/actions/assign`, { worker: 'worker' }, `t06-assign-${UID}`)
      await createRecord(app.base, tokens.worker, `/api/v1/repairs/${repair.id}/actions/progress`, { feedback: `开始维修-${UID}` }, `t06-progress-${UID}`)
      const finishFeedback = `已更换部件-${UID}`
      await createRecord(app.base, tokens.worker, `/api/v1/repairs/${repair.id}/actions/finish`, { feedback: finishFeedback }, `t06-finish-${UID}`)
      const history = await api('GET', `/api/v1/repairs/${repair.id}/progress`, { token: tokens.student })
      const list = await api('GET', '/api/v1/repairs', { token: tokens.student })
      const record = Array.isArray(list.body) ? list.body.find(item => item.id === repair.id) : null
      const events = Array.isArray(history.body) ? history.body : []
      const finishInHistory = events.some(item => item.feedback === finishFeedback)
      const passed = events.length === 2 && finishInHistory &&
        record?.feedback === finishFeedback && record?.status === '已完成'
      emit(passed ? 'PASS' : 'ISSUE', 'T06-repair-finish-history', {
        progressEvents: events.length,
        feedbacks: events.map(item => item.feedback),
        finishFeedbackInHistory: finishInHistory,
        recordFeedback: record?.feedback || null,
        recordStatus: record?.status || null,
        expectedByContract: '全过程留痕：进度历史包含 progress 和 finish 两条事件，且主记录保留完成反馈与“已完成”状态'
      })
    })

    // T07 登录限流、时序差与 JWT 有效期。
    await runCase('T07-auth-rate-limit-timing-jwt', async () => {
      const missingUser = `pl_missing_user_${UID}`
      const wrongPass = `Prelaunch_Wrong_${UID}`
      const attempts = []
      const timed = async username => {
        const response = await login(app.base, username, wrongPass, 8000)
        return {
          status: response.status,
          ms: response.ms,
          retryAfter: response.headers.get('retry-after'),
          rateLimitHeaders: ['x-ratelimit-remaining', 'ratelimit-remaining', 'x-rate-limit-remaining']
            .filter(name => response.headers.has(name))
            .map(name => `${name}=${response.headers.get(name)}`)
        }
      }
      for (let i = 0; i < 6; i++) {
        attempts.push({ kind: 'unknown', ...(await timed(missingUser)) })
        attempts.push({ kind: 'wrong-password', ...(await timed('student')) })
      }
      const median = values => {
        const sorted = [...values].sort((a, b) => a - b)
        return sorted[Math.floor(sorted.length / 2)]
      }
      const unknownMedian = median(attempts.filter(a => a.kind === 'unknown' && a.status===401).map(a => a.ms))
      const wrongMedian = median(attempts.filter(a => a.kind === 'wrong-password' && a.status===401).map(a => a.ms))
      const rateLimited = attempts.some(a => a.status === 429 || a.retryAfter)
      const jwtPayload = JSON.parse(Buffer.from(tokens.student.split('.')[1], 'base64url').toString('utf8'))
      const ok = attempts.length===12 && attempts.slice(0,10).every(a=>a.status===401) &&
        attempts.slice(10).every(a=>a.status===429 && Number(a.retryAfter)>0) &&
        jwtPayload.exp-jwtPayload.iat<=900 && Boolean(jwtPayload.jti)
      emit(ok?'PASS':'ISSUE', 'T07-auth-rate-limit-timing-jwt', {
        failedLoginAttempts: attempts.length,
        statusCounts: countStatuses(attempts),
        rateLimited,
        retryAfterObserved: attempts.some(a => a.retryAfter),
        medianMs: { unknownUser: unknownMedian, wrongPassword: wrongMedian, ratioUnknownToWrong: wrongMedian ? +(unknownMedian / wrongMedian).toFixed(3) : null },
        jwt: { issuedAt: jwtPayload.iat, expiresAt: jwtPayload.exp, ttlSeconds: jwtPayload.exp - jwtPayload.iat, hasJti: Boolean(jwtPayload.jti) },
        expected: '应用层若承诺防爆破应出现 429/锁定或明确依赖网关限流；未知账号与错误密码耗时不应形成明显枚举差异；JWT 有效期应符合安全要求',
        note: '限流与 HTTPS 还可能由反向代理提供，需结合部署配置确认；时序差为代码观察，不作为唯一阻断依据。'
      })
    })

    // G01 培训答案隐藏与答题结果。
    await runCase('G01-training-answer-hidden', async () => {
      const training = await createRecord(app.base, tokens.admin, '/api/v1/training', {
        content: `上线前测试内容-${UID}`,
        question: '1 + 1 = 2 是否正确？',
        answer: '正确'
      }, `g01-train-${UID}`)
      const studentList = await api('GET', '/api/v1/training', { token: tokens.student })
      const adminList = await api('GET', '/api/v1/training', { token: tokens.admin })
      const studentRow = Array.isArray(studentList.body) ? studentList.body.find(item => item.id === training.id) : null
      const adminSees = Array.isArray(adminList.body) && adminList.body.some(item => item.id === training.id)
      const answerHidden = Boolean(studentRow) && !Object.prototype.hasOwnProperty.call(studentRow, 'answer')
      const quiz = await api('POST', `/api/v1/training/${training.id}/actions/quiz`, {
        token: tokens.student,
        body: { answer: '正确' },
        headers: { 'Idempotency-Key': `g01-quiz-${UID}` }
      })
      const passed = Boolean(studentRow) && adminSees && answerHidden && quiz.status === 200 && quiz.body?.result === '通过'
      emit(passed ? 'PASS' : 'ISSUE', 'G01-training-answer-hidden', {
        studentSees: Boolean(studentRow),
        adminSees,
        answerHidden,
        quizStatus: quiz.status,
        quizResult: quiz.body?.result ?? null,
        expected: '学生与管理员均可见培训；学生响应不含 answer；答对返回“通过”'
      })
    })

    // G02 附件跨账号隔离与字节一致。
    await runCase('G02-file-isolation', async () => {
      const material = await createRecord(app.base, tokens.student, '/api/v1/materials', {
        course: `PL-FILE-${UID}`,
        className: '计科2502',
        category: '实验报告',
        filename: `isolation-${UID}.png`,
        attachment: PNG
      }, `g02-material-${UID}`)
      const owner = await api('GET', `/api/v1/materials/${material.id}/file`, { token: tokens.student, raw: true })
      const other = await api('GET', `/api/v1/materials/${material.id}/file`, { token: tokens.teacher, raw: true })
      const sameBytes = owner.status === 200 && Buffer.isBuffer(owner.bytes) && owner.bytes.equals(PNG_BYTES)
      const passed = owner.status === 200 && sameBytes && other.status === 404
      emit(passed ? 'PASS' : 'ISSUE', 'G02-file-isolation', {
        ownerStatus: owner.status,
        ownerBytesMatchFixture: sameBytes,
        ownerByteLength: owner.bytes?.length ?? null,
        otherTeacherStatus: other.status,
        expected: '所有者下载 200 且字节与上传一致；其他账号下载 404 且无文件内容'
      })
    })

    // G03 伪造图片扩展名。
    await runCase('G03-fake-png-rejected', async () => {
      const filename = `fake-${UID}.png`
      const response = await api('POST', '/api/v1/materials', {
        token: tokens.student,
        body: {
          course: `PL-BADFILE-${UID}`,
          className: '计科2502',
          category: '实验报告',
          filename,
          attachment: Buffer.from('definitely not a png file').toString('base64')
        },
        headers: { 'Idempotency-Key': `g03-${UID}` }
      })
      const rows = +(adminSql(`SELECT COUNT(*) FROM lab_record WHERE kind='materials' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.filename'))=${sqlLit(filename)}`, schema) || 0)
      const passed = response.status === 400 && rows === 0
      emit(passed ? 'PASS' : 'ISSUE', 'G03-fake-png-rejected', {
        status: response.status,
        persistedRows: rows,
        expected: '400 文件格式不符合要求，且不写入主记录'
      })
    })

    // 可选：空库多实例同时启动竞态。
    if (BOOT_TRIALS > 0) {
      await bootRace(secrets, BOOT_TRIALS)
    }
  } catch (error) {
    emit('FATAL', 'runner', { message: error?.message || String(error) })
  } finally {
    if (app?.child) await stopChild(app.child)
    await sleep(400)
    try { dropSchema(schema) } catch (error) {
      emit('WARN', 'cleanup', { message: error?.message || String(error) })
    }

    const counts = results.reduce((map, item) => {
      map[item.kind] = (map[item.kind] || 0) + 1
      return map
    }, {})
    const issues = counts.ISSUE || 0
    const errors = counts.ERROR || 0
    const fatals = counts.FATAL || 0
    emit('SUMMARY', 'prelaunch', {
      pass: counts.PASS || 0,
      issue: issues,
      observe: counts.OBSERVE || 0,
      error: errors,
      fatal: fatals,
      warn: counts.WARN || 0,
      exitCode: fatals ? 2 : errors ? 2 : issues ? 1 : 0,
      resultFiles: [
        path.join(OUT, `prelaunch-result-${STAMP}.txt`),
        path.join(OUT, `prelaunch-result-${STAMP}.json`)
      ]
    })

    const text = results.map(item => `[${item.kind}] ${item.id} ${JSON.stringify(item)}`).join('\n') + '\n'
    const payload = { uid: UID, stamp: STAMP, counts, results }
    for (const file of [`prelaunch-result-${STAMP}.txt`, 'latest.txt']) {
      fs.writeFileSync(path.join(OUT, file), text, 'utf8')
    }
    for (const file of [`prelaunch-result-${STAMP}.json`, 'latest.json']) {
      fs.writeFileSync(path.join(OUT, file), JSON.stringify(payload, null, 2), 'utf8')
    }

    const code = fatals || errors ? 2 : issues ? 1 : 0
    process.exitCode = code
  }
}


main().catch(error => {
  console.error(`[FATAL] prelaunch ${error?.stack || error}`)
  process.exitCode = 2
})
