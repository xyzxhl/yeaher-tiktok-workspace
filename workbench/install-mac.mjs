import {execFileSync} from 'node:child_process';
import {access,mkdtemp,rename,rm,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runtime} from './runtime.mjs';

// Finder apps do not inherit shell PATH. Remember the Node binary used for installation.
const literal=value=>'"'+value.replaceAll('\\','\\\\').replaceAll('"','\\"')+'"';
async function install(){
  if(process.platform!=='darwin')throw Error('请在 Mac 上安装启动入口');
  const project=fileURLToPath(new URL('../',import.meta.url)),config=runtime(project);
  if(!config.stable||Number(process.versions.node.split('.')[0])<24)throw Error('请使用正式包和 Node.js 24 或以上版本');
  const appName='Yeaher 工作台.app',target=join(project,appName);
  const stamp=JSON.stringify([project,process.execPath,config.identity,config.port]);
  const marker=join(project,'.yeaher-mac-launcher.json');
  try{
    await access(join(target,'Contents/MacOS/applet'));
    if(await readFile(marker,'utf8')===stamp)return target;
    throw Error('启动入口的安装位置已更改，请移走旧 .app 后重新运行安装命令');
  }catch(err){if(err.code!=='ENOENT')throw err}
  const command=['/usr/bin/env','PORT='+config.port,'YEAHER_DATA_DIR='+config.root,
    process.execPath,join(project,'workbench','desktop.mjs')].map(arg=>'quoted form of '+literal(arg)).join(' & " " & ');
  const script=`on run
    try
      do shell script (${command})
      open location "http://127.0.0.1:${config.port}/"
    on error messageText number statusCode
      if statusCode is 3 or statusCode is 5 then
        display alert "工作台已被占用" message "请检查已有工作台使用的端口和运营数据目录。"
      else
        display alert "工作台未能启动" message "请确认安装目录和 Node.js 仍然可用。"
      end if
    end try
  end run`;
  const temporary=await mkdtemp(join(project,'.launcher-'));
  try{
    const app=join(temporary,appName);
    execFileSync('/usr/bin/osacompile',['-o',app,'-'],{input:script,stdio:['pipe','ignore','pipe']});
    await rename(app,target);
    await writeFile(marker,stamp,{mode:0o600});
  }finally{await rm(temporary,{recursive:true,force:true})}
  return target;
}

try{console.log(await install())}catch(err){console.error(err.message);process.exitCode=1}
