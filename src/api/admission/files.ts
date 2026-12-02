import {lstat,open} from 'node:fs/promises';
import {relative,sep,join} from 'node:path';
import type {Config} from '../config.js';
import {inside} from '../config.js';
import {AppError,requireThat} from '../lib/errors.js';
import {sha256} from '../lib/crypto.js';
export function admissionRequire(ok:unknown,code='ADMISSION_EVIDENCE_INVALID'):asserts ok{requireThat(ok,code,'准入证据不完整、已变化或与原版本不一致',422);}
export function exactAdmission(value:unknown,keys:string[]):asserts value is Record<string,unknown>{admissionRequire(value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k)));}
export async function readAdmissionBytes(cfg:Config,path:string,max=1048576):Promise<Buffer>{
 const full=inside(cfg.projectRoot,path);let current=cfg.projectRoot;
 for(const part of relative(current,full).split(sep).filter(Boolean)){current=join(current,part);const s=await lstat(current);admissionRequire(!s.isSymbolicLink()&&(current===full?s.isFile():s.isDirectory()),'ADMISSION_PATH_UNSAFE');}
 const s=await lstat(full);admissionRequire(s.size>0&&s.size<=max,'ADMISSION_FILE_LIMIT');const h=await open(full,'r');try{
 const before=await h.stat();admissionRequire(before.isFile()&&before.dev===s.dev&&before.ino===s.ino&&before.size===s.size);const bytes=Buffer.alloc(before.size+1);let used=0;
 while(used<bytes.length){const r=await h.read(bytes,used,bytes.length-used,used);if(!r.bytesRead)break;used+=r.bytesRead;}
 const after=await h.stat(),now=await lstat(full);admissionRequire(used===before.size&&after.size===before.size&&after.mtimeMs===before.mtimeMs&&after.ctimeMs===before.ctimeMs&&!now.isSymbolicLink()&&now.ino===before.ino&&now.dev===before.dev&&now.size===before.size&&now.mtimeMs===before.mtimeMs,'ADMISSION_FILE_CHANGED');return bytes.subarray(0,used);
 }finally{await h.close();}
}
export async function readAdmissionJson(cfg:Config,path:string,max=1048576):Promise<{value:unknown;sha256:string}>{const bytes=await readAdmissionBytes(cfg,path,max);try{return{value:JSON.parse(bytes.toString('utf8')),sha256:sha256(bytes)};}catch{throw new AppError('ADMISSION_EVIDENCE_INVALID','准入证据必须为完整JSON',422);}}
