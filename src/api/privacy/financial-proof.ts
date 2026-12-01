import {createPublicKey,verify} from 'node:crypto';
import {lstat,open} from 'node:fs/promises';
import {relative,sep,join} from 'node:path';
import type {Config} from '../config.js';
import {inside} from '../config.js';
import {AppError,requireThat} from '../lib/errors.js';
import {hash,sha256} from '../lib/crypto.js';
export const FINANCIAL_CERTIFICATE_VERSION='YPCC-FINANCIAL-RESTORE-1';
const digest=/^[a-f0-9]{64}$/,actor=/^[A-Za-z0-9_-]{1,100}$/;
export function exactFinancial(value:unknown,keys:string[]):asserts value is Record<string,unknown>{
 requireThat(value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k)),
  'FINANCIAL_EVIDENCE_INVALID','财务恢复证据结构无效',503);
}
export async function readFinancialJson(cfg:Config,path:string,maxBytes=65536):Promise<{value:unknown;sha256:string}>{
 const full=inside(cfg.projectRoot,path);let current=cfg.projectRoot;
 for(const part of relative(current,full).split(sep).filter(Boolean).slice(0,-1)){current=join(current,part);const s=await lstat(current);
  requireThat(s.isDirectory()&&!s.isSymbolicLink(),'FINANCIAL_EVIDENCE_PATH_UNSAFE','恢复证据不得穿过链接或特殊目录',503);}
 const s=await lstat(full);requireThat(s.isFile()&&!s.isSymbolicLink()&&s.size>0&&s.size<=maxBytes,'FINANCIAL_EVIDENCE_INVALID','财务恢复证据文件无效',503);
 const file=await open(full,'r');try{const before=await file.stat();requireThat(before.isFile()&&before.dev===s.dev&&before.ino===s.ino&&before.size===s.size,
   'FINANCIAL_EVIDENCE_CHANGED','恢复证据打开期间已变化',503);
  const buffer=Buffer.alloc(maxBytes+1);let used=0;
  while(used<buffer.length){const result=await file.read(buffer,used,buffer.length-used,used);if(!result.bytesRead)break;used+=result.bytesRead;}
  const bytes=buffer.subarray(0,used),after=await file.stat(),current=await lstat(full);
  requireThat(bytes.length<=maxBytes&&bytes.length===before.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs
   &&!current.isSymbolicLink()&&current.dev===before.dev&&current.ino===before.ino&&current.size===before.size&&current.mtimeMs===before.mtimeMs,
   'FINANCIAL_EVIDENCE_CHANGED','恢复证据读取期间已变化或超过上限',503);
  let value:unknown;try{value=JSON.parse(bytes.toString('utf8'));}catch{throw new AppError('FINANCIAL_EVIDENCE_INVALID','恢复证据不是完整JSON',503);}
  return {value,sha256:sha256(bytes)};}finally{await file.close();}
}
export interface FinancialCertificateBody {
 version:typeof FINANCIAL_CERTIFICATE_VERSION;source_id:string;recovery_id:string;anchor_sha256:string;backup_sha256:string;
 privacy_head_sha256:string;inventory_sha256:string;external_manifest_sha256:string;
 coverage:'ALL_ORIGINAL_PAYMENT_REFUND_MODEL_ACCOUNTS_BACKUP_TO_CUTOFF';cutoff_at:string;verified_at:string;expires_at:string;
 unresolved_count:0;missing_count:0;delta_count:0;
}
export interface FinancialCertificate {body:FinancialCertificateBody;signatures:{actor_id:string;signature:string}[]}
export interface FinancialCertificateExpected {source_id:string;recovery_id:string;anchor_sha256:string;backup_sha256:string;privacy_head_sha256:string;inventory_sha256:string;opened_at:string}
/** Verification only. Production code contains no certificate signing port. */
export async function verifyFinancialCertificate(cfg:Config,raw:unknown,expected:FinancialCertificateExpected,at=Date.now()):Promise<{certificate:FinancialCertificate;trust_sha256:string;certificate_sha256:string}>{
 const config=cfg.financialRecovery;
 requireThat(config?.trustPath&&digest.test(config.trustSha256),'FINANCIAL_TRUST_NOT_CONFIGURED','需独立固定的核验者和批准者公钥清单',503);
 const trust=await readFinancialJson(cfg,config.trustPath);requireThat(trust.sha256===config.trustSha256,'FINANCIAL_TRUST_CHANGED','财务恢复公钥清单与独立固定摘要不符',503);
 exactFinancial(trust.value,['version','keyset_id','signers']);const t=trust.value;
 requireThat(t.version==='YPCC-FINANCIAL-TRUST-1'&&typeof t.keyset_id==='string'&&actor.test(t.keyset_id)&&Array.isArray(t.signers)&&t.signers.length>=2&&t.signers.length<=20,
  'FINANCIAL_TRUST_INVALID','财务恢复核验公钥清单无效',503);
 const identities=new Set<string>(),keys=new Set<string>();
 const signers=t.signers.map(value=>{exactFinancial(value,['actor_id','role','public_key_pem']);
  requireThat(typeof value.actor_id==='string'&&actor.test(value.actor_id)&&['RECONCILER','APPROVER'].includes(String(value.role))&&typeof value.public_key_pem==='string'&&value.public_key_pem.length<4096&&value.public_key_pem.startsWith('-----BEGIN PUBLIC KEY-----')&&!value.public_key_pem.includes('PRIVATE KEY'),
   'FINANCIAL_TRUST_INVALID','核验者身份和公钥无效',503);
  let key;try{key=createPublicKey(value.public_key_pem);}catch{throw new AppError('FINANCIAL_TRUST_INVALID','恢复核验公钥格式无效',503);}requireThat(key.asymmetricKeyType==='ed25519','FINANCIAL_TRUST_INVALID','恢复核验只接受Ed25519公钥',503);
  const keyHash=sha256(key.export({format:'der',type:'spki'}));requireThat(!identities.has(value.actor_id)&&!keys.has(keyHash),'FINANCIAL_TRUST_NOT_INDEPENDENT','核验者及批准者须独立身份和公钥',503);
  identities.add(value.actor_id);keys.add(keyHash);return {actor_id:value.actor_id,role:value.role,key};});
 exactFinancial(raw,['body','signatures']);exactFinancial(raw.body,['version','source_id','recovery_id','anchor_sha256','backup_sha256','privacy_head_sha256','inventory_sha256','external_manifest_sha256','coverage','cutoff_at','verified_at','expires_at','unresolved_count','missing_count','delta_count']);
 const b=raw.body;const stamp=(x:unknown)=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
 requireThat(b.version===FINANCIAL_CERTIFICATE_VERSION&&b.source_id===expected.source_id&&b.recovery_id===expected.recovery_id
  &&['anchor_sha256','backup_sha256','privacy_head_sha256','inventory_sha256'].every(k=>b[k]===expected[k as keyof FinancialCertificateExpected])
  &&typeof b.external_manifest_sha256==='string'&&digest.test(b.external_manifest_sha256)&&b.external_manifest_sha256!=='0'.repeat(64)
  &&b.coverage==='ALL_ORIGINAL_PAYMENT_REFUND_MODEL_ACCOUNTS_BACKUP_TO_CUTOFF'
  &&b.unresolved_count===0&&b.missing_count===0&&b.delta_count===0&&stamp(b.cutoff_at)&&stamp(b.verified_at)&&stamp(b.expires_at)
  &&Date.parse(String(b.cutoff_at))>=Date.parse(expected.opened_at)&&Date.parse(String(b.verified_at))>=Date.parse(String(b.cutoff_at))
  &&Date.parse(String(b.verified_at))<=at&&Date.parse(String(b.expires_at))>at
  &&Date.parse(String(b.expires_at))-Date.parse(String(b.verified_at))<=86400000,
  'FINANCIAL_CERTIFICATE_MISMATCH','恢复批次、账本、备份、时间或外部核验范围不一致',503);
 requireThat(Array.isArray(raw.signatures)&&raw.signatures.length===2,'FINANCIAL_SIGNATURES_REQUIRED','需要独立核验者和批准者的两份签名',503);
 const roles=new Set<unknown>(),used=new Set<string>(),message=Buffer.from(FINANCIAL_CERTIFICATE_VERSION+'\n'+hash(b));
 for(const signature of raw.signatures){exactFinancial(signature,['actor_id','signature']);
  requireThat(typeof signature.actor_id==='string'&&typeof signature.signature==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(signature.signature),'FINANCIAL_SIGNATURE_INVALID','恢复批准签名无效',503);
  const signer=signers.find(s=>s.actor_id===signature.actor_id);requireThat(signer&&!used.has(signer.actor_id)&&!roles.has(signer.role)
   &&verify(null,message,signer.key,Buffer.from(signature.signature,'base64')),'FINANCIAL_SIGNATURE_INVALID','恢复签名或独立职责不匹配',503);
  used.add(signer.actor_id);roles.add(signer.role);
 }
 requireThat(roles.has('RECONCILER')&&roles.has('APPROVER'),'FINANCIAL_SIGNATURES_REQUIRED','恢复需要独立核验及批准职责',503);
 return {certificate:raw as unknown as FinancialCertificate,trust_sha256:trust.sha256,certificate_sha256:hash(raw)};
}
