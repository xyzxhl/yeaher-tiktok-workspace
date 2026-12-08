import {spawn} from 'node:child_process';
import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';

const service='com.yeaher.workspace.vault', account='local-encryption-v1';
const prefix='mac-keychain-v1:';
const vaultError=()=>new Error('无法访问本机凭据，请确认使用原 macOS 用户且登录钥匙串已解锁。');

function security(args,input=''){
  return new Promise((resolve,reject)=>{
    const child=spawn('/usr/bin/security',args,{stdio:['pipe','pipe','ignore']});
    let out='';
    child.stdout.setEncoding('utf8').on('data',chunk=>{out+=chunk});
    child.once('error',()=>reject(vaultError()));
    child.once('close',code=>resolve({code,text:out.trim()}));
    child.stdin.on('error',()=>{});child.stdin.end(input);
  });
}

async function masterKey(create){
  const find=['find-generic-password','-s',service,'-a',account,'-w'];
  let result=await security(find);
  if(create&&result.code===44){
    // Supply only generated hex through stdin. A concurrent creator cannot overwrite an existing key.
    await security(['-i'],`add-generic-password -s ${service} -a ${account} -w ${randomBytes(32).toString('hex')}\n`);
    result=await security(find);
  }
  if(result.code!==0||!/^[a-f0-9]{64}$/.test(result.text))throw vaultError();
  return Buffer.from(result.text,'hex');
}

export async function macSeal(value){
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',await masterKey(true),nonce);
  const ciphertext=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
  return prefix+Buffer.concat([nonce,cipher.getAuthTag(),ciphertext]).toString('base64');
}

export async function macUnseal(value){
  if(typeof value!=='string'||!value.startsWith(prefix))throw vaultError();
  const data=Buffer.from(value.slice(prefix.length),'base64');
  try{
    const cipher=createDecipheriv('aes-256-gcm',await masterKey(false),data.subarray(0,12));
    cipher.setAuthTag(data.subarray(12,28));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString('utf8'));
  }catch{throw vaultError()}
}
