import {spawn} from 'node:child_process';
import {macSeal,macUnseal} from './mac-vault.mjs';
const dpapi = (action, value) => new Promise((resolve,reject)=>{
  if(process.platform!=='win32') return reject(new Error('真实账号凭据需要 Windows 当前用户的凭据保护服务'));
  const operation=action==='seal'?'Protect':'Unprotect';
  const script="Add-Type -AssemblyName System.Security; $v=[Convert]::FromBase64String([Console]::In.ReadToEnd()); try { $r=[Security.Cryptography.ProtectedData]::"+operation+"($v,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write([Convert]::ToBase64String($r)) } catch { exit 1 }";
  const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  let output='';child.stdout.on('data',b=>output+=b);
  child.on('error',()=>reject(new Error('无法访问 Windows 凭据保护服务')));
  child.on('close',code=>code===0?resolve(output):reject(new Error('当前 Windows 用户无法访问凭据')));
  child.stdin.on('error',()=>{});child.stdin.end(value);
});
export async function seal(value){
  if(process.platform==='darwin')return macSeal(value);
  return dpapi('seal',Buffer.from(JSON.stringify(value)).toString('base64'));
}
export async function unseal(value){
  if(process.platform==='darwin')return macUnseal(value);
  return JSON.parse(Buffer.from(await dpapi('open',value),'base64').toString('utf8'));
}

