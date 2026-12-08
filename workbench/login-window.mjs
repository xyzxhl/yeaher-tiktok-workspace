import {spawn} from 'node:child_process';
import {access,mkdtemp,rm} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {join,dirname,resolve,basename} from 'node:path';

const chromeRoots = () => [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA];

// Chrome shares cookies across incognito windows in one profile. Give each login its own profile.
export async function openLoginWindow(url, {platform=process.platform,
  installRoots=platform==='darwin'?['/Applications',join(homedir(),'Applications')]:chromeRoots(), launch = spawn} = {}) {
  const destination=new URL(url);
  if(destination.origin!=='https://www.tiktok.com'||destination.pathname!=='/v2/auth/authorize')throw Error('授权地址无效');
  let chrome;
  for (const root of installRoots.filter(Boolean)) {
    const candidate = platform==='darwin'?join(root,'Google Chrome.app','Contents','MacOS','Google Chrome'):
      join(root,'Google','Chrome','Application','chrome.exe');
    try { await access(candidate); } catch { continue; }
    chrome = candidate;
    break;
  }
  if (!chrome) return false;
  const directory=await mkdtemp(join(tmpdir(),'yeaher-tiktok-signin-'));
  const cleanup=async()=>{
    const d=resolve(directory);
    if(dirname(d)===resolve(tmpdir())&&basename(d).startsWith('yeaher-tiktok-signin-'))
      await rm(d,{recursive:true,force:true,maxRetries:4,retryDelay:250}).catch(()=>{});
  };
  try {
    const child = launch(chrome, ['--user-data-dir=' + directory, '--incognito', '--no-first-run',
      '--no-default-browser-check', '--new-window', destination.href], {stdio: 'ignore', shell: false});
    child.once('close', cleanup);
    return await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(true); });
    });
  } catch {
    await cleanup();
    return false;
  }
}

