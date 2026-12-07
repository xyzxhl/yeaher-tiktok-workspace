import {cp,copyFile,mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {buildRelease} from '../scripts/build-release.mjs';

// Build from a disposable tagged repository. Never tag the user's checkout or copy its data.
export async function releaseFixture(dir){
  const project=fileURLToPath(new URL('../',import.meta.url)),repo=join(dir,'source'),release=join(dir,'release');
  await mkdir(join(repo,'testing'),{recursive:true});await mkdir(release);
  await cp(join(project,'workbench'),join(repo,'workbench'),{recursive:true,filter:path=>!path.endsWith('RELEASE')});
  for(const f of ['README.md','Start-Yeaher.wsf','package.json','testing/tiktok-black-upload-test.mp4'])await copyFile(join(project,f),join(repo,f));
  const {version}=JSON.parse(await readFile(join(repo,'package.json'),'utf8')),tag='v'+version;
  const git=(...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=test@example.invalid',
    '-c','commit.gpgSign=false','-c','tag.gpgSign=false','-c','core.autocrlf=false','-c','core.hooksPath='+join(dir,'no-hooks'),...args],{cwd:repo,windowsHide:true});
  git('init','-q');git('add','--','workbench','testing','README.md','Start-Yeaher.wsf','package.json');git('commit','-qm','isolated fixture');git('tag',tag);
  const archive=buildRelease(repo,tag);
  if(process.platform==='win32')execFileSync('tar.exe',['-xf',archive,'-C',release],{windowsHide:true});
  else execFileSync('unzip',['-q',archive,'-d',release]);
  return {repo,release,archive,version};
}
