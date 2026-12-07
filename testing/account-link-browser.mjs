import assert from 'node:assert/strict';

// Exercise browser interactions in the isolated workbench. Never contact TikTok.
export async function verifyAccountPicker(page,base){
  let authorize=0,commits=0,configured=false,imported=false;
  const answer=(r,data)=>r.fulfill({json:data});
  await page.route('**/api/live/state',async route=>{
    const response=await route.fetch(),body=await response.json();
    const accounts=commits?[{id:'operator-b',handle:'operator_b',zone:'UTC',project:'默认项目',slots:'10:00',days:'1,2,3,4,5',cap:1,access:1,active:1}]:body.accounts;
    await route.fulfill({json:{...body,accounts,configured}});
  });
  await page.route('**/api/live/configure',route=>{configured=true;return answer(route,{ok:true})});
  await page.route('**/api/live/authorize',route=>{
    const d=route.request().postDataJSON();authorize++;assert.ok(!('expected' in d));
    return answer(route,{opened:d.window==='isolated',url:base+'/oauth/tiktok/accounts/callback/#state=mock&auth_code=mock'});
  });
  await page.route('**/api/live/callback',route=>answer(route,{ticket:'test-ticket',handle:'operator_b',name:'模拟账号 B',access:true,canImportHistory:true,retry:{account:null}}));
  await page.route('**/api/live/confirm-account',route=>{assert.deepEqual(route.request().postDataJSON(),{ticket:'test-ticket',importHistory:true});commits++;return answer(route,{handle:'operator_b',access:true})});
  await page.route('**/api/live/saved-history?*',route=>answer(route,{posts:imported?[{id:'11',caption:'接入之前的测试作品',video_views:0,likes:2,comments:null,shares:0}]:[],total:+imported,page:1,pages:1,job:imported?{state:'done',updated:Date.now()}:null}));
  await page.route('**/api/live/import-history',route=>{assert.equal(route.request().postDataJSON().account,'operator-b');imported=true;return answer(route,{ok:true})});
  await page.goto(base+'/?mode=live#accounts');
  await page.getByRole('button',{name:'添加账号',exact:true}).click();
  await page.getByRole('button',{name:'去应用设置'}).click();
  await page.getByRole('button',{name:'配置密钥'}).click();
  await page.getByLabel('应用密钥',{exact:true}).fill('synthetic-test-secret');
  await page.getByRole('button',{name:'保存密钥'}).click();
  await page.locator('dialog').waitFor({state:'hidden'});
  assert.equal(authorize,0);assert.equal(new URL(page.url()).hash,'#settings');
  await page.goto(base+'/?mode=live#accounts');
  await page.getByRole('button',{name:'添加账号',exact:true}).click();
  assert.equal(await page.locator('dialog input[type=password]').count(),0);
  assert.equal(await page.getByLabel('登录方式').inputValue(),'isolated');
  assert.equal(await page.getByLabel('登录方式').locator('option:checked').innerText(),'使用 Chrome 无痕窗口登录');
  await page.getByRole('button',{name:'前往 TikTok 选择账号'}).click();
  await page.locator('dialog').waitFor({state:'hidden'});assert.equal(authorize,1);
  await page.getByRole('button',{name:'添加账号',exact:true}).click();
  assert.equal(await page.locator('dialog input').count(),0);
  await page.getByLabel('登录方式').selectOption('current');
  await page.getByRole('button',{name:'前往 TikTok 选择账号'}).click();
  await page.getByText('@operator_b',{exact:true}).waitFor();
  assert.equal(commits,0);
  assert.equal(await page.getByLabel('导入历史视频和数据').isChecked(),false);
  await page.getByLabel('导入历史视频和数据').check();
  await page.reload();await page.getByText('@operator_b',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('导入历史视频和数据').isChecked(),true);
  await page.getByRole('button',{name:'确认添加',exact:true}).click();
  await page.getByRole('heading',{name:'TikTok 账号',exact:true}).waitFor();assert.equal(commits,1);
  await page.getByRole('button',{name:'历史视频',exact:true}).click();
  await page.getByRole('button',{name:'补充导入历史视频'}).click();
  await page.getByText('接入之前的测试作品').waitFor();
}

