import {mkdir,lstat,readdir,open,rename} from 'node:fs/promises';
import {join,relative,resolve,sep} from 'node:path';
import type {Config} from '../config.js';
import {inside} from '../config.js';
import {sha256} from '../lib/crypto.js';
import {requireThat,AppError} from '../lib/errors.js';
import {SEALED_LOCAL_PROTOCOL,publicationProof,checkPublication,type ObjectWriteIdentity,type ObjectPublicationProof} from './publication.js';
export type SealedWriteCheckpoint='OPEN'|'PAYLOAD_CLOSED'|'SEALED'|'PUBLISHED';
/** One original local attempt owns a claim forever. The identity-only claim is
 * retained after erasure; neither recovery nor an old caller allocates again. */
export class LocalSealedPublication{
 private claims:string;private published:string;
 constructor(private cfg:Config){this.claims=inside(cfg.runtimeRoot,'object-write-claims');this.published=inside(cfg.runtimeRoot,'object-publications');}
 private locations(key:string){const name=sha256(key);return{claim:join(this.claims,name),final:join(this.published,name)};}
 private async ordinary(path:string,kind:'file'|'directory'):Promise<boolean>{
  let at=this.cfg.projectRoot;const parts=relative(this.cfg.projectRoot,inside(this.cfg.projectRoot,path)).split(sep).filter(Boolean);
  for(let n=0;n<parts.length;n++){at=resolve(at,parts[n]!);let s;try{s=await lstat(at);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}
   requireThat(!s.isSymbolicLink()&&(n===parts.length-1?kind==='file'?s.isFile():s.isDirectory():s.isDirectory()),'STORAGE_PATH_REPARSE','原写入路径必须为受控普通文件和目录',503);
  }return true;
 }
 private async read(path:string,max:number):Promise<Buffer>{
  requireThat(await this.ordinary(path,'file'),'OBJECT_SEAL_UNVERIFIED','原封存文件不存在',503);const s=await lstat(path);requireThat(s.size<=max,'OBJECT_TOO_LARGE','原封存文件超过核验上界',413);
  const h=await open(path,'r');try{const before=await h.stat();requireThat(before.isFile()&&before.dev===s.dev&&before.ino===s.ino&&before.size===s.size,'OBJECT_SEAL_CHANGED','原封存文件已变化',503);
   const buffer=Buffer.alloc(Math.min(max,before.size)+1);let used=0;while(used<buffer.length){const part=await h.read(buffer,used,buffer.length-used,used);if(!part.bytesRead)break;used+=part.bytesRead;}
   const bytes=buffer.subarray(0,used),after=await h.stat(),current=await lstat(path);
   requireThat(bytes.length<=max&&bytes.length===before.size&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs
    &&!current.isSymbolicLink()&&current.dev===before.dev&&current.ino===before.ino&&current.mtimeMs===before.mtimeMs,'OBJECT_SEAL_CHANGED','原封存文件在核验期间已变化',503);return bytes;
  }finally{await h.close();}
 }
 private async write(path:string,bytes:Buffer):Promise<void>{const h=await open(path,'wx',0o600);try{await h.writeFile(bytes);await h.sync();}finally{await h.close();}}
 private async identity(key:string,identity:ObjectWriteIdentity):Promise<void>{const {claim}=this.locations(key);
  const value=JSON.parse((await this.read(join(claim,'identity.json'),1024)).toString('utf8'));checkPublication(value,key,identity,SEALED_LOCAL_PROTOCOL);
  requireThat((await readdir(claim)).every(n=>['identity.json','open','sealed'].includes(n)),'OBJECT_SEAL_UNVERIFIED','原写入目录含未知内容',503);
 }
 private async inspectDirectory(path:string,key:string,identity:ObjectWriteIdentity,max:number):Promise<ObjectPublicationProof>{
  requireThat(await this.ordinary(path,'directory'),'OBJECT_SEAL_UNVERIFIED','原封存目录不存在',503);
  const names=await readdir(path);requireThat(names.length===2&&names.includes('payload')&&names.includes('proof.json'),'OBJECT_SEAL_UNVERIFIED','原封存目录不完整',503);
  const proof=checkPublication(JSON.parse((await this.read(join(path,'proof.json'),1024)).toString('utf8')),key,identity,SEALED_LOCAL_PROTOCOL);
  requireThat(sha256(await this.read(join(path,'payload'),max))===identity.sha256,'PRIVATE_OBJECT_HASH_MISMATCH','原封存字节与登记不一致',503);return proof;
 }
 async put(key:string,bytes:Buffer,identity:ObjectWriteIdentity,alreadyExists:()=>Promise<boolean>,checkpoint:(phase:SealedWriteCheckpoint)=>Promise<void>):Promise<void>{
  const proof=publicationProof(key,identity,SEALED_LOCAL_PROTOCOL),{claim,final}=this.locations(key);
  requireThat(sha256(bytes)===identity.sha256,'OBJECT_PUBLICATION_PROOF_MISMATCH','原写入字节摘要不匹配',503);
  requireThat(!await alreadyExists(),'OBJECT_PUBLICATION_EXISTS','对象已经存在，禁止再次写入',409);
  await this.ordinary(this.claims,'directory');await this.ordinary(this.published,'directory');
  await mkdir(this.claims,{recursive:true});await mkdir(this.published,{recursive:true});await this.ordinary(this.claims,'directory');await this.ordinary(this.published,'directory');
  try{await mkdir(claim);}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')throw new AppError('OBJECT_ORIGINAL_ATTEMPT_EXISTS','原写入尝试已经存在，只能核对原封存',409);throw e;}
  const openPath=join(claim,'open');await mkdir(openPath);
  await this.write(join(claim,'identity.json'),Buffer.from(JSON.stringify(proof)));
  await checkpoint('OPEN');await this.write(join(openPath,'payload'),bytes);await checkpoint('PAYLOAD_CLOSED');
  await this.write(join(openPath,'proof.json'),Buffer.from(JSON.stringify(proof)));
  // All original file descriptors closed. No path below open is ever opened for
  // writing again. Only this one directory can move to sealed and then final.
  await rename(openPath,join(claim,'sealed'));await checkpoint('SEALED');
  await this.finish(key,identity,Math.max(1,bytes.length));await checkpoint('PUBLISHED');
 }
 async finish(key:string,identity:ObjectWriteIdentity,max:number):Promise<ObjectPublicationProof>{
  const {claim,final}=this.locations(key);await this.identity(key,identity);
  if(await this.ordinary(final,'directory'))return this.inspectDirectory(final,key,identity,max);
  requireThat(!await this.ordinary(join(claim,'open'),'directory'),'OBJECT_SEAL_NOT_READY','原写入尚未封存，禁止接管',503);
  const sealed=join(claim,'sealed');await this.inspectDirectory(sealed,key,identity,max);
  try{await rename(sealed,final);}catch(error){
   // A concurrent original finisher may have moved exactly this directory. No
   // fallback file creation, copy or PUT is ever allowed on this path.
   if(!await this.ordinary(final,'directory'))throw error;
  }
  return this.inspectDirectory(final,key,identity,max);
 }
 async inspect(key:string,identity:ObjectWriteIdentity,max:number):Promise<ObjectPublicationProof>{await this.identity(key,identity);return this.inspectDirectory(this.locations(key).final,key,identity,max);}
 async beforeErase(key:string):Promise<void>{
  const {claim}=this.locations(key);if(!await this.ordinary(claim,'directory'))return;
  // Merely allocating a claim or writing partial/equal bytes does not prove the
  // writer cannot return later. Only an empty post-publication claim may erase.
  const names=await readdir(claim);requireThat(names.length===1&&names[0]==='identity.json','OBJECT_SEAL_ERASURE_BLOCKED','原写入未完成安全转移，保留等待核对',503);
  const marker=JSON.parse((await this.read(join(claim,'identity.json'),1024)).toString('utf8')) as ObjectWriteIdentity;
  checkPublication(marker,key,marker,SEALED_LOCAL_PROTOCOL);
 }
}
