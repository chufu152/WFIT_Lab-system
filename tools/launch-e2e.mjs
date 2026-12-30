import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {X509Certificate,createHash} from 'node:crypto'
const {chromium}=createRequire(import.meta.url)('playwright-core')
assert.equal(process.env.WFIT_TEST_DATABASE,'isolated')
const cert=new X509Certificate(readFileSync(process.env.WFIT_CA))
const spki=createHash('sha256').update(cert.publicKey.export({type:'spki',format:'der'})).digest('base64')
const browser=await chromium.launch({executablePath:process.env.WFIT_CHROME,headless:true,args:['--ignore-certificate-errors-spki-list='+spki]})
const path='https://127.0.0.1:18443/'
try{
  console.log('Chromium',browser.version())
  for(const [width,user,role] of [[1366,'admin','管理员'],[375,'student','学生'],[390,'teacher','教师'],[1366,'worker','维修人员']]){
    const page=await browser.newPage({viewport:{width,height:820},isMobile:width<700,hasTouch:width<700})
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    page.on('response',r=>{if(r.status()>=400 && r.url().includes('/api/'))errors.push(r.url()+' '+r.status())})
    page.setDefaultTimeout(15000)
    await page.goto(path)
    await page.locator('input[autocomplete=username]').fill(user)
    await page.locator('input[autocomplete=current-password]').fill(process.env['WFIT_'+user.toUpperCase()+'_PASSWORD'])
    const tokenResponse=page.waitForResponse(r=>r.url().endsWith('/api/v1/login'))
    await page.locator('button[type=submit]').first().click()
    const login=await tokenResponse
    assert.equal(login.status(),200)
    const {token}=await login.json()
    await page.getByRole('heading',{name:role+'工作台'}).waitFor()
    await page.locator('.cards button:not([disabled])').first().waitFor()
    if(width<700)await page.locator('.toggle').click()
    await page.locator('aside').getByText(user==='admin'?'使用统计':user==='teacher'?'三性实验认定':'设备报修',{exact:true}).click()
    await page.locator('.heading button:not([disabled])').first().waitFor()
    if(user==='admin')await page.locator('canvas').first().waitFor()
    if(user==='student'||user==='teacher'){
      await page.locator('.heading .el-button--primary').click()
      await page.locator('#record input[type=file]').waitFor()
      const widthOK=await page.locator('#record').evaluate(form=>form.scrollWidth<=form.clientWidth+1)
      assert.ok(widthOK,'form overflow')
      await page.keyboard.press('Escape')
      await page.locator('#record').waitFor({state:'hidden'})
    }
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    const logout=page.waitForResponse(r=>r.url().endsWith('/api/v1/logout'))
    await page.locator('header').getByText('退出').click()
    assert.equal((await logout).status(),204)
    await page.locator('input[autocomplete=username]').waitFor()
    for(const port of [18402,18403]){
      const r=await fetch('http://127.0.0.1:'+port+'/api/v1/labs',{headers:{Authorization:'Bearer '+token}})
      assert.equal(r.status,401)
    }
    assert.deepEqual(errors,[])
    console.log('PASS',width,user,'menu / page / logout / both nodes rejected previous session')
    await page.close()
  }
} finally {await browser.close()}
