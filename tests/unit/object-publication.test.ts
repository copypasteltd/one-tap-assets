import {beforeEach,afterEach,it,expect} from 'vitest';
import {mkdir,mkdtemp,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createHmac} from 'node:crypto';
import type {Config} from '../../src/api/config';
import {id,sha256} from '../../src/api/lib/crypto';
import {LocalStorage,OssStorage} from '../../src/api/storage/storage';
import {PUBLICATION_PROTOCOL,publicationProof} from '../../src/api/storage/publication';
let root:string,store:LocalStorage;
const bytes=Buffer.from('synthetic-object'),key='tenant-proof/media/result.png';
const identity=()=>({write_id:id('object'),sha256:sha256(bytes)});
beforeEach(async()=>{await mkdir('runtime/tmp',{recursive:true});root=await mkdtemp(resolve('runtime/tmp/publication-'));store=new LocalStorage({projectRoot:process.cwd(),runtimeRoot:root} as Config);});
afterEach(async()=>{if(root)await rm(root,{recursive:true,force:true});});
it('atomically publishes the exact original identity and payload once and erases proof, payload and interrupted siblings',async()=>{
  const original=identity();await store.putRecorded(key,bytes,'image/png',original);
  expect(await store.get(key)).toEqual(bytes);expect(await store.inspectPublication(key,original,100)).toEqual(publicationProof(key,original));
  await expect(store.putRecorded(key,bytes,'image/png',original)).rejects.toMatchObject({code:'OBJECT_PUBLICATION_EXISTS'});
  await expect(store.inspectPublication(key,identity(),100)).rejects.toMatchObject({code:'OBJECT_PUBLICATION_PROOF_MISMATCH'});
  await expect(store.get(key,2)).rejects.toMatchObject({code:'OBJECT_TOO_LARGE'});
  const interrupted=join(root,'object-publications',sha256(key)+'.upload_interrupted.tmp');await mkdir(interrupted);await writeFile(join(interrupted,'payload'),'partial');
  const other=key+'.neighbour';await store.put(other,Buffer.from('keep'),'image/png');
  expect(await store.erase(key)).toMatchObject({current_absent:true,all_versions_absent:true,versions_removed:2});
  expect(await store.exists(key)).toBe(false);expect(await store.get(other)).toEqual(Buffer.from('keep'));
  await expect(readFile(join(interrupted,'payload'))).rejects.toMatchObject({code:'ENOENT'});
});
it('never accepts a partial unrenamed publication, mismatched payload or replaced metadata',async()=>{
  const original=identity(),dir=join(root,'object-publications');await mkdir(dir);
  const temp=join(dir,sha256(key)+'.upload_partial.tmp');await mkdir(temp);await writeFile(join(temp,'payload'),bytes);
  await expect(store.inspectPublication(key,original,100)).rejects.toMatchObject({code:'OBJECT_PUBLICATION_UNVERIFIED'});
  expect(await store.exists(key)).toBe(false);await store.putRecorded(key,bytes,'image/png',original);
  await store.put(key,Buffer.from('corrupt'),'image/png');
  await expect(store.inspectPublication(key,original,100)).rejects.toMatchObject({code:'PRIVATE_OBJECT_HASH_MISMATCH'});
  await store.put(key,bytes,'image/png');const proof=join(dir,sha256(key),'proof.json');
  await writeFile(proof,JSON.stringify({...publicationProof(key,original),write_id:id('object')}));
  await expect(store.inspectPublication(key,original,100)).rejects.toMatchObject({code:'OBJECT_PUBLICATION_PROOF_MISMATCH'});
});
it('rejects a reparse publication directory before creating files outside the owned storage',async()=>{
  const outside=join(root,'outside');await mkdir(outside);const link=join(root,'object-publications');await symlink(outside,link,'junction');
  await expect(store.putRecorded(key,bytes,'image/png',identity())).rejects.toMatchObject({code:'STORAGE_PATH_REPARSE'});
  await expect(store.erase(key)).rejects.toMatchObject({code:'STORAGE_PATH_REPARSE'});
});
it('keeps the proof protocol off plain legacy adapter object spreads',()=>{
  const copied={...store,put:store.put.bind(store),get:store.get.bind(store),exists:store.exists.bind(store),delete:store.delete.bind(store)};
  expect(store.publicationProtocol).toBe(PUBLICATION_PROTOCOL);expect('publicationProtocol' in copied).toBe(false);
});
const cfg={env:'test',storage:{endpoint:'https://oss-example.aliyuncs.com',bucket:'test-bucket',keyId:'synthetic-id',secret:'synthetic-secret'}} as Config;
it('signs immutable OSS metadata in the same PUT and checks the same GET payload and proof',async()=>{
  const original=identity();let recorded='';let puts=0;
  const http:typeof fetch=async(input,init)=>{
    const headers=new Headers(init!.headers),url=new URL(String(input)),method=init!.method!;
    const metadata=[...headers.entries()].filter(([k])=>k.startsWith('x-oss-')).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>k+':'+v+String.fromCharCode(10)).join('');
    const canonical=[method,'',headers.get('Content-Type')??'',headers.get('Date'),metadata+'/test-bucket'+url.pathname].join(String.fromCharCode(10));
    expect(headers.get('Authorization')).toBe('OSS synthetic-id:'+createHmac('sha1',cfg.storage.secret).update(canonical).digest('base64'));
    if(method==='PUT'){puts++;expect(headers.get('x-oss-forbid-overwrite')).toBe('true');recorded=headers.get('x-oss-meta-ypcc-publication')!;return new Response(null,{status:200});}
    return new Response(bytes,{headers:{'x-oss-meta-ypcc-publication':recorded}});
  };
  const remote=new OssStorage(cfg,http);await remote.putRecorded(key,bytes,'image/png',original);
  expect(await remote.inspectPublication(key,original,100)).toEqual(publicationProof(key,original));expect(puts).toBe(1);
  await expect(remote.inspectPublication(key,identity(),100)).rejects.toMatchObject({code:'OBJECT_PUBLICATION_PROOF_MISMATCH'});
});
it('does not infer OSS publication from missing metadata or equal bytes alone',async()=>{
  const remote=new OssStorage(cfg,async()=>new Response(bytes));
  await expect(remote.inspectPublication(key,identity(),100)).rejects.toMatchObject({code:'OBJECT_PUBLICATION_UNVERIFIED'});
});
