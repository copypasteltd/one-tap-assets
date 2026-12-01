import {beforeEach,afterEach,it,expect} from 'vitest';
import {mkdir,mkdtemp,writeFile,readFile,readdir,rm,symlink,lstat} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import type {Config} from '../../src/api/config';
import {id,sha256} from '../../src/api/lib/crypto';
import {SealedLocalStorage,LocalStorage} from '../../src/api/storage/storage';
import {SEALED_LOCAL_PROTOCOL,PUBLICATION_PROTOCOL,publicationProof} from '../../src/api/storage/publication';
import type {SealedWriteCheckpoint} from '../../src/api/storage/local-sealed-publication';
let root:string,cfg:Config,store:SealedLocalStorage;
const bytes=Buffer.from('synthetic exact sealed payload'),key='tenant-sealed/media/original.png';
const identity=()=>({write_id:id('object'),sha256:sha256(bytes)});
beforeEach(async()=>{await mkdir('runtime/tmp',{recursive:true});root=await mkdtemp(resolve('runtime/tmp/sealed-object-'));cfg={projectRoot:process.cwd(),runtimeRoot:root} as Config;store=new SealedLocalStorage(cfg);});
afterEach(async()=>{if(root)await rm(root,{recursive:true,force:true});});
function paused(phase:SealedWriteCheckpoint){let entered!:()=>void,release!:()=>void;const began=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);
 class Held extends SealedLocalStorage{protected override async writeCheckpoint(now:SealedWriteCheckpoint){if(now===phase){entered();await gate;}}}
 return{held:new Held(cfg),began,release:()=>release()};}
it('finishes the exact original sealed directory without another write and retains only no-reuse identity metadata after erasure',async()=>{
 const original=identity(),f=paused('SEALED'),pending=f.held.putRecorded(key,bytes,'image/png',original);const outcome=pending.catch(e=>e);await f.began;
 try{expect(await store.exists(key)).toBe(false);await expect(store.get(key)).rejects.toMatchObject({code:'STORAGE_NOT_FOUND'});
  await expect(store.erase(key)).rejects.toMatchObject({code:'OBJECT_SEAL_ERASURE_BLOCKED'});
  expect(await store.recoverPublication(key,original,1000)).toEqual(publicationProof(key,original,SEALED_LOCAL_PROTOCOL));expect(await store.get(key)).toEqual(bytes);
  const final=join(root,'object-publications',sha256(key));expect((await readdir(final)).sort()).toEqual(['payload','proof.json']);
  await store.erase(key);expect(await store.exists(key)).toBe(false);expect((await readdir(join(root,'object-write-claims',sha256(key)))).sort()).toEqual(['identity.json']);
  const marker=await readFile(join(root,'object-write-claims',sha256(key),'identity.json'),'utf8');expect(marker).not.toContain(key);expect(marker).not.toContain(bytes.toString());
  await expect(store.putRecorded(key,bytes,'image/png',original)).rejects.toMatchObject({code:'OBJECT_ORIGINAL_ATTEMPT_EXISTS'});
 }finally{f.release();}
 expect(await outcome).toBeInstanceOf(Error);expect(await store.exists(key)).toBe(false);
});
it.each(['OPEN','PAYLOAD_CLOSED'] as const)('never uses a paused %s attempt, complete equal unsealed bytes or age as publication/erasure authority',async phase=>{
 const original=identity(),f=paused(phase),pending=f.held.putRecorded(key,bytes,'image/png',original);await f.began;
 try{await expect(store.recoverPublication(key,original,1000)).rejects.toMatchObject({code:'OBJECT_SEAL_NOT_READY'});
  await expect(store.erase(key)).rejects.toMatchObject({code:'OBJECT_SEAL_ERASURE_BLOCKED'});
  await expect(store.putRecorded(key,bytes,'image/png',original)).rejects.toMatchObject({code:'OBJECT_ORIGINAL_ATTEMPT_EXISTS'});expect(await store.exists(key)).toBe(false);
 }finally{f.release();}await pending;expect(await store.get(key)).toEqual(bytes);
});
it('rejects foreign identity/key, corruption, unknown files, missing proof and oversized originals before moving any sealed bytes',async()=>{
 const original=identity(),f=paused('SEALED'),pending=f.held.putRecorded(key,bytes,'image/png',original);const outcome=pending.catch(e=>e);await f.began;
 const sealed=join(root,'object-write-claims',sha256(key),'sealed');
 try{await expect(store.recoverPublication(key,identity(),1000)).rejects.toMatchObject({code:'OBJECT_PUBLICATION_PROOF_MISMATCH'});
  await expect(store.recoverPublication(key+'.other',original,1000)).rejects.toMatchObject({code:'OBJECT_SEAL_UNVERIFIED'});
  await expect(store.recoverPublication(key,original,2)).rejects.toMatchObject({code:'OBJECT_TOO_LARGE'});
  const payload=join(sealed,'payload');await writeFile(payload,'corrupt');await expect(store.recoverPublication(key,original,1000)).rejects.toMatchObject({code:'PRIVATE_OBJECT_HASH_MISMATCH'});await writeFile(payload,bytes);
  await writeFile(join(sealed,'unknown'),'synthetic');await expect(store.recoverPublication(key,original,1000)).rejects.toMatchObject({code:'OBJECT_SEAL_UNVERIFIED'});await rm(join(sealed,'unknown'));
  const proof=join(sealed,'proof.json'),saved=await readFile(proof);await rm(proof);await expect(store.recoverPublication(key,original,1000)).rejects.toMatchObject({code:'OBJECT_SEAL_UNVERIFIED'});await writeFile(proof,saved);
  expect(await store.exists(key)).toBe(false);
 }finally{f.release();}await outcome;
});
it('concurrent original finishers can only move the one sealed directory and cannot allocate, overwrite or resurrect it',async()=>{
 const original=identity(),f=paused('SEALED'),pending=f.held.putRecorded(key,bytes,'image/png',original);const outcome=pending.catch(e=>e);await f.began;
 try{const attempts=await Promise.allSettled([store.recoverPublication(key,original,1000),store.recoverPublication(key,original,1000)]);expect(attempts.some(x=>x.status==='fulfilled')).toBe(true);
  expect(await store.inspectPublication(key,original,1000)).toEqual(publicationProof(key,original,SEALED_LOCAL_PROTOCOL));await store.erase(key);
 }finally{f.release();}await outcome;expect(await store.exists(key)).toBe(false);
});
it('reads already published v1 originals under their unchanged proof and rejects reparse claims before private writes',async()=>{
 const old=new LocalStorage(cfg),original=identity();await old.putRecorded(key,bytes,'image/png',original);expect(await store.inspectPublication(key,original,1000,PUBLICATION_PROTOCOL)).toEqual(publicationProof(key,original));await store.erase(key);
 const outside=join(root,'outside');await mkdir(outside);await symlink(outside,join(root,'object-write-claims'),'junction');
 await expect(store.putRecorded(key+'.new',bytes,'image/png',identity())).rejects.toMatchObject({code:'STORAGE_PATH_REPARSE'});expect(await readdir(outside)).toEqual([]);
});
