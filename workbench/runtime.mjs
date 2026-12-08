import {existsSync, readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';

// Only the tagged distribution carries RELEASE. A source checkout always runs the simulator.
export function runtime(project, env=process.env){
  const {version,scripts}=JSON.parse(readFileSync(join(project,'package.json'),'utf8'));
  if(!/^\d+\.\d+\.\d+$/.test(version))throw Error('工作台版本格式错误');
  const marker=join(project,'workbench','RELEASE');
  const stable=existsSync(marker);
  if(stable&&(scripts?.dev||existsSync(join(project,'.git')))){
    throw Error('正式包与源码目录混用，请将正式包解压到单独目录');
  }
  if(stable && readFileSync(marker,'utf8').trim()!=='v'+version){
    throw Error('发布包版本不一致，请重新解压完整的正式发行包');
  }
  const port=Number(stable?(env.PORT||3000):(env.YEAHER_DEV_PORT||3100));
  if(!Number.isInteger(port)||port<1||port>65535||(!stable&&port===3000))throw Error('端口无效，开发版须使用独立于 3000 的端口');
  const devRoot=join(project,'local-data-dev');
  const userData=process.platform==='darwin'?join(homedir(),'Library','Application Support'):
    env.LOCALAPPDATA||join(homedir(),'.local','share');
  const stableRoot=join(userData,'Yeaher','data');
  if(stable&&!env.YEAHER_DATA_DIR&&existsSync(join(project,'local-data','live.sqlite'))){
    throw Error('发现旧版运营数据。请将 YEAHER_DATA_DIR 指向原 local-data 目录再启动，或先停机备份并迁移数据。');
  }
  const root=stable?resolve(env.YEAHER_DATA_DIR||stableRoot):devRoot;
  if(stable&&(root===devRoot||existsSync(join(root,'.yeaher-development'))))throw Error('正式版不能使用开发数据目录');
  if(!stable&&existsSync(join(root,'live.sqlite')))throw Error('开发数据目录包含运营数据库，请检查目录');
  const channel=stable?'stable':'development';
  const directory=process.platform==='win32'?root.toLowerCase():root;
  const identity=createHash('sha256').update(JSON.stringify([channel,version,directory])).digest('hex');
  return {channel,version,stable,port,root,identity};
}
