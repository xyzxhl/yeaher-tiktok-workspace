import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {constants, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

// New runtime files must be explicitly added and exercised from the extracted ZIP.
const modules=['accounts-api','account-link','demo','desktop','engine','history','login-window','mac-vault','install-mac','r2-media',
  'r2-quota','report','runtime','schedule','server','store','vault'];
const assets=['app.js','callback.html','callback.js','common.js','forms.js','index.html','publish.js','style.css'];
const files=['README.md','Start-Yeaher.wsf','package.json','testing/tiktok-black-upload-test.mp4',
  ...modules.map(name=>'workbench/'+name+'.mjs'),...assets.map(name=>'workbench/public/'+name)];

export function buildRelease(repo,tag){
  if(!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag||''))throw Error('请指定正式标签，例如 v0.1.0');
  const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8',windowsHide:true}).trim();
  const commit=git('rev-parse','--verify','refs/tags/'+tag+'^{commit}');
  if(commit!==git('rev-parse','HEAD'))throw Error('请在该标签的提交上制作发行包');
  const manifest=JSON.parse(git('show',commit+':package.json'));
  if('v'+manifest.version!==tag)throw Error('标签与该提交的 package.json 版本不一致');
  const runtimeManifest=JSON.stringify({name:manifest.name,version:manifest.version,type:'module',private:true,
    engines:manifest.engines,scripts:{start:'node workbench/server.mjs'}},null,2);
  const tracked=new Set(git('ls-tree','-r',commit,'--',...files).split('\n')
    .filter(line=>/^100(644|755) blob /.test(line)).map(line=>line.split('\t')[1]));
  for(const file of files)if(!tracked.has(file))throw Error('发行清单缺少普通文件：'+file);

  const dir=join(repo,'dist'),name='Yeaher-Workspace-'+tag+'.zip',archive=join(dir,name);
  mkdirSync(dir,{recursive:true});
  if(existsSync(archive)||existsSync(archive+'.sha256'))throw Error('本地已存在相同版本的发行产物，请先核对版本');
  const temp=join(dir,randomUUID()+'.zip');
  try{
    git('archive','--format=zip','--output='+temp,'--add-virtual-file=workbench/RELEASE:'+tag,
      '--add-virtual-file=package.json:'+runtimeManifest,commit,'--',...files.filter(file=>file!=='package.json'));
    const digest=createHash('sha256').update(readFileSync(temp)).digest('hex');
    copyFileSync(temp,archive,constants.COPYFILE_EXCL);
    try{writeFileSync(archive+'.sha256',digest+'  '+name+'\n',{flag:'wx'})}
    catch(err){rmSync(archive,{force:true});throw err}
  }finally{rmSync(temp,{force:true})}
  return archive;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{console.log(buildRelease(fileURLToPath(new URL('../',import.meta.url)),process.argv[2]))}
  catch(err){console.error(err.message);process.exitCode=1}
}
