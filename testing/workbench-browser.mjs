import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {verifyAccountPicker} from './account-link-browser.mjs';
import {releaseFixture} from './release-fixture.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const dir=await mkdtemp(join(tmpdir(),'yeaher-browser-'));
const port=process.env.TEST_PORT||'39864',base='http://127.0.0.1:'+port;
const {release}=await releaseFixture(dir);
const server=spawn(process.execPath,['workbench/server.mjs'],{cwd:release,env:{...process.env,PORT:port,YEAHER_DATA_DIR:join(dir,'data'),TIKTOK_APP_SECRET:'',YEAHER_MEDIA_UPLOAD_TOKEN:''},windowsHide:true,stdio:'ignore'});
async function verifyOverviewLinks(page){
  const stateUrl=base+'/api/demo/state';
  const fixture=await (await fetch(stateUrl)).json();
  fixture.now=Date.UTC(2030,0,5,12);
  fixture.accounts=fixture.accounts.map((a,i)=>({...a,zone:'UTC',slots:'13:00',cap:1,active:i===2?0:1}));
  const [missing,covered]=fixture.accounts;
  const sample=fixture.tasks[0];
  const task=(state,a,id,due)=>({...sample,id,title:id,state,account:a.id,handle:a.handle,due,zone:a.zone});
  const yesterday=fixture.now-86400000;
  fixture.tasks=[task('scheduled',covered,'covered',fixture.now+3600000),task('failed',missing,'failure-one',yesterday),
    task('failed',covered,'failure-two',yesterday),task('unknown',missing,'unconfirmed',yesterday)];
  await page.route(stateUrl,route=>route.fulfill({json:fixture}));
  try{
    await page.goto(base+'/?mode=demo#receipts');
    await page.getByRole('searchbox',{name:'搜索'}).fill('old-search');
    await page.getByRole('searchbox',{name:'搜索'}).press('Enter');
    await page.getByRole('link',{name:'运营总览',exact:true}).click();
    const inbox=page.getByRole('navigation',{name:'运营待办'});
    for(const [label,count,chip,items] of [
      ['下个时段缺片',1,'下个时段缺片',['@'+missing.handle]],
      ['发布失败',2,'失败',['failure-one','failure-two']],
      ['待核实',1,'待核实',['unconfirmed']]
    ]){
      const link=inbox.getByRole('link',{name:new RegExp(label+'\\s*'+count)});
      await link.locator('strong').click();
      const active=page.getByRole('button',{name:new RegExp('^'+chip+' '+count+'$'),pressed:true});
      await active.waitFor();await page.reload();await active.waitFor();
      const rows=page.locator('#view tbody tr');
      assert.equal(await rows.count(),count);
      for(const item of items)assert.ok((await rows.allTextContents()).some(s=>s.includes(item)));
      if(chip==='失败')assert.equal(await page.getByRole('searchbox').inputValue(),'');
      await page.goBack();await inbox.waitFor();
    }
    fixture.tasks=[];fixture.accounts=[];
    await page.reload();await inbox.getByRole('link',{name:/发布失败\s*0/}).focus();
    await page.keyboard.press('Enter');await page.getByText('暂无发布失败的任务').waitFor();
  }finally{await page.unroute(stateUrl)}
}
let browser;
try{
  let ready=false;for(let i=0;i<40;i++){if(server.exitCode!=null)throw Error('测试服务启动失败');try{if((await fetch(base+'/api/demo/state')).ok){ready=true;break}}catch{}await delay(200)}
  assert.ok(ready);
  browser=await chromium.launch({executablePath:process.env.BROWSER_PATH||undefined,headless:true});
  const page=await browser.newPage({viewport:{width:1400,height:930}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  await verifyOverviewLinks(page);
  await page.goto(base+'/?mode=demo#overview');await page.getByRole('heading',{name:'运营总览'}).waitFor();
  if(process.env.QA_SCREENSHOT)await page.screenshot({path:process.env.QA_SCREENSHOT});
  await page.getByRole('link',{name:'排期发布',exact:true}).last().click();
  const nextStage=name=>page.getByRole('button',{name:'下一步 · '+name+' ›',exact:true});
  assert.equal(await nextStage('追加素材').isDisabled(),true);
  assert.equal(await page.locator('.calendar').count(),0);
  await page.getByRole('radio',{name:'@atlas.studio'}).check();
  if(process.env.QA_STEPS_SCREENSHOT)await page.screenshot({path:process.env.QA_STEPS_SCREENSHOT});
  await nextStage('追加素材').click();
  assert.equal(await nextStage('设置排期').isDisabled(),true);
  const sample=await readFile('testing/tiktok-black-upload-test.mp4');
  await page.getByLabel('追加视频').setInputFiles({name:'浏览器验收成片.mp4',mimeType:'video/mp4',buffer:sample});
  const first=page.locator('.publish-row').filter({hasText:'浏览器验收成片'});
  await first.getByLabel('发布文案').fill('验收 #原片');
  await first.getByLabel('话题').fill('原片 #Test');
  await first.getByLabel('AI 生成内容').check();
  await page.getByRole('button',{name:'切换账号'}).click();
  await page.getByRole('radio',{name:'@mori.notes'}).check();
  await nextStage('追加素材').click();
  await page.getByLabel('追加视频').setInputFiles(['@atlas.studio__附加素材.mp4','同批第二条.mp4'].map(name=>({name,mimeType:'video/mp4',buffer:sample})));
  const second=page.locator('.publish-row').filter({hasText:'附加素材'});
  const third=page.locator('.publish-row').filter({hasText:'同批第二条'});
  await third.getByText(/@mori.notes/).waitFor();
  await second.getByText(/@mori.notes/).waitFor();
  await first.getByText(/@atlas.studio/).waitFor();
  await page.reload();
  await second.getByText(/@mori.notes/).waitFor();
  assert.equal(await first.getByLabel('AI 生成内容').isChecked(),true);
  await third.getByRole('button',{name:'移出'}).click();
  await page.getByText(/从待排素材中选择/).click();
  const saved=page.getByRole('combobox',{name:'待排素材'});
  const savedId=await saved.getByRole('option',{name:/同批第二条/}).getAttribute('value');
  await saved.selectOption(savedId);
  await page.getByRole('button',{name:'加入本批'}).click();
  await third.getByText(/@mori.notes/).waitFor();
  await third.getByRole('button',{name:'移出'}).click();
  await second.getByRole('button',{name:'移出'}).click();
  await nextStage('设置排期').click();
  // Keep time to revisit the previous step even when the test starts at a minute boundary.
  const local=new Date(Date.now()+75000);
  const when=new Date(local.getTime()-local.getTimezoneOffset()*60000).toISOString().slice(0,16);
  await first.getByLabel('指定时间').fill(when);
  await first.locator('[data-slot]').filter({hasText:'计划发布'}).waitFor();
  await nextStage('提交发布').click();
  try{await page.getByRole('cell',{name:'AI 生成内容',exact:true}).waitFor({timeout:5000})}
  catch(err){throw new Error((await page.locator('#publishComposer').innerText())+' '+errors.join('\n'),{cause:err})}
  await page.getByRole('button',{name:'上一步',exact:true}).click();
  assert.equal(await first.getByLabel('指定时间').inputValue(),when);
  await nextStage('提交发布').click();
  await page.getByRole('heading',{name:'提交发布',exact:true}).waitFor();
  if(process.env.QA_PUBLISH_SCREENSHOT)await page.screenshot({path:process.env.QA_PUBLISH_SCREENSHOT});
  await page.getByRole('button',{name:'提交发布（1）'}).click();
  await page.waitForURL(url=>url.hash==='#receipts');
  const row=page.getByRole('row').filter({hasText:'浏览器验收成片'});
  await row.getByText('已发布',{exact:true}).waitFor({timeout:85000});
  const taskId=await row.getByRole('button',{name:'详情'}).getAttribute('data-id');
  await page.waitForFunction(async id=>(await (await fetch('/api/demo/detail?id='+encodeURIComponent(id))).json()).snapshots.length>0,taskId,{timeout:10000});
  await row.getByRole('button',{name:'详情'}).click();await page.locator('#modalBody').getByText('已采集',{exact:true}).waitFor({timeout:10000});
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  await page.getByRole('link',{name:'数据复盘',exact:true}).first().click();
  await page.locator('#view').getByText('浏览器验收成片',{exact:true}).waitFor();
  const remote=await (await fetch(base+'/api/demo/report')).json();const post=remote.posts.find(p=>p.title==='浏览器验收成片');
  assert.equal(post.latest.video_views,0);assert.equal(post.account,'atlas');assert.ok(post.post&&post.posted);assert.equal(post.ai_generated,1);assert.equal(post.hashtags,'#原片 #Test');assert.equal(post.latest.favorites,0);
  await page.reload();await page.locator('#view').getByText('浏览器验收成片',{exact:true}).waitFor();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'导出明细'}).click()]);
  assert.match(download.suggestedFilename(),/demo/);
  await page.goto(base+'/?mode=demo#overview');
  await page.getByRole('link',{name:'日历 ›'}).click();
  const calendar=page.locator('section').filter({has:page.getByRole('heading',{name:'任务日历',exact:true})});
  await calendar.waitFor();
  const dayMore=calendar.getByRole('button',{name:/查看全部 [3-9]\d* 条任务/}).first();
  await dayMore.click();
  const dayDialog=page.getByRole('dialog',{name:/的任务$/});
  assert.ok(await dayDialog.locator('[data-act=detail]').count()>2);
  await dayDialog.locator('[data-act=detail]').last().click();
  await page.getByRole('dialog',{name:'发布任务详情'}).waitFor();
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  assert.match(page.url(),/#receipts\?view=calendar/);
  assert.equal(await calendar.locator('.cardhead button').count(),1);
  await calendar.getByRole('button',{name:/浏览器验收成片/}).click();
  await page.getByRole('dialog',{name:'发布任务详情'}).waitFor();
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  if(process.env.QA_CALENDAR_SCREENSHOT)await page.screenshot({path:process.env.QA_CALENDAR_SCREENSHOT});
  await page.getByRole('searchbox',{name:'搜索'}).fill('浏览器验收成片');
  await page.getByRole('searchbox',{name:'搜索'}).press('Enter');
  await page.getByRole('button',{name:/^已发布 1$/}).click();
  assert.equal(await calendar.locator('.calendar-task').count(),1);
  await page.getByRole('button',{name:'列表',exact:true}).click();
  assert.equal(await page.locator('#view tbody tr').count(),1);
  await page.getByRole('button',{name:'日历',exact:true}).click();
  await page.reload();await calendar.waitFor();
  assert.equal(await page.getByRole('searchbox').inputValue(),'浏览器验收成片');
  assert.equal(await calendar.locator('.calendar-task').count(),1);
  await calendar.getByRole('button',{name:/选择月份/}).click();
  const picker=page.getByRole('dialog');
  let year=Number((await picker.locator('.monthyear strong').innerText()).replace('年',''));
  while(year%4 || (year%100===0 && year%400!==0)){await picker.getByRole('button',{name:'下一年'}).click();year++}
  await picker.getByRole('button',{name:'2月',exact:true}).click();
  assert.equal(await calendar.locator('time').count(),29);
  assert.equal(await calendar.locator('time').first().getAttribute('datetime'),year+'-02-01');
  await page.reload();await calendar.getByText('本月暂无符合条件的任务').waitFor();
  assert.equal(await calendar.locator('.weekday').first().textContent(),'周一');
  await page.goto(base+'/?mode=demo#accounts');
  const accountRow=page.getByRole('row').filter({hasText:'@mori.notes'});
  await accountRow.getByRole('button',{name:'更多',exact:true}).click();
  await accountRow.getByRole('button',{name:'移除',exact:true}).click();
  await picker.getByRole('button',{name:'保留账号'}).click();
  await accountRow.getByRole('button',{name:'更多',exact:true}).click();
  await accountRow.getByRole('button',{name:'移除',exact:true}).click();
  await picker.getByRole('button',{name:'确认移除'}).click();
  await accountRow.waitFor({state:'detached'});
  await page.setViewportSize({width:390,height:844});await page.goto(base+'/?mode=live#accounts');
  await page.getByRole('heading',{name:'TikTok 账号'}).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.goto(base+'/?mode=demo#schedule');await page.getByRole('radio',{name:'@atlas.studio'}).check();await nextStage('追加素材').click();await page.getByLabel('追加视频').waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.getByLabel('追加视频').setInputFiles({name:'手机端验收.mp4',mimeType:'video/mp4',buffer:sample});
  await nextStage('设置排期').click();
  await page.locator('.publish-row [data-slot]').filter({hasText:'计划发布'}).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.QA_MOBILE_SCREENSHOT)await page.screenshot({path:process.env.QA_MOBILE_SCREENSHOT});
  await page.goto(base+'/?mode=demo#receipts?view=calendar');await calendar.waitFor();
  const dayCount=calendar.locator('.day-total:visible').first();
  await dayCount.click();await dayDialog.waitFor();
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await verifyAccountPicker(page,base);
  assert.deepEqual(errors,[]);console.log('PASS: targeted assignment, draft recovery, scheduling, timed dispatch, receipt, metrics, export, mobile and live isolation.');
}finally{
  await browser?.close();const stopped=server.exitCode!=null?Promise.resolve():new Promise(r=>server.once('exit',r));server.kill();await stopped;await rm(dir,{recursive:true,force:true});
}

