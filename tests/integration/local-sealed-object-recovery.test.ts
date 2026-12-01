import {beforeAll,afterAll,it,expect,vi} from 'vitest';
import {mkdir,rm,readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {build} from 'esbuild';
import {testDatabase,account,orderFixture,type TestDatabase} from '../helpers/database';
import {createProduct} from '../../src/api/modules/products';
import {requestDeletion} from '../../src/api/modules/support';
import {transaction} from '../../src/api/db/pool';
import {inside} from '../../src/api/config';
import {id,sha256,addSeconds} from '../../src/api/lib/crypto';
import {insert} from '../../src/api/db/store';
import {SealedLocalStorage,LocalStorage,storage,type ObjectStorage} from '../../src/api/storage/storage';
import {SEALED_LOCAL_PROTOCOL,PUBLICATION_PROTOCOL} from '../../src/api/storage/publication';
import {writePrivateObject,reconcileUncertainObjectWrites,type PrivateObjectScope} from '../../src/api/storage/private-objects';
import {MediaErasureService} from '../../src/worker/lifecycle/media-erasure';
import type {SealedWriteCheckpoint} from '../../src/api/storage/local-sealed-publication';
let db:TestDatabase,root:string,binary:string,store:SealedLocalStorage;
const bytes=Buffer.from('synthetic-sealed-original-bytes'),signal=()=>new AbortController().signal;
beforeAll(async()=>{db=await testDatabase();root=inside(db.cfg.runtimeRoot,'tests/local-sealed/'+id('case'));await mkdir(root,{recursive:true});
 store=new SealedLocalStorage({...db.cfg,runtimeRoot:root});binary=join(root,'crash.mjs');await build({entryPoints:['tests/fixtures/sealed-object-write-crash.mjs'],outfile:binary,bundle:true,platform:'node',target:'node24',format:'esm',packages:'external'});});
afterAll(async()=>{vi.restoreAllMocks();await db?.close();if(root)await rm(root,{recursive:true,force:true});});
async function fixture(kind:PrivateObjectScope['kind']='INPUT'){const {principal:p}=await account(db),product=await createProduct(db.pool,p);return{p,product,key:p.tenantId+'/original/'+id('media')+'.bin',scope:{tenantId:p.tenantId,ownerId:p.userId,productId:product.product_id,kind} as PrivateObjectScope};}
async function crash(f:Awaited<ReturnType<typeof fixture>>,phase:SealedWriteCheckpoint){const schema=String((await db.pool.query('SHOW search_path')).rows[0].search_path);expect(schema).toMatch(/^ypcc_test_[a-f0-9]{32}$/);
 const result=await new Promise<{code:number|null;timeout:boolean;diagnostic:string}>((done,reject)=>{const child=spawn(process.execPath,[binary],{cwd:process.cwd(),shell:false,windowsHide:true,stdio:['ignore','ignore','pipe'],env:{...process.env,APP_ENV:'test',YPCC_TEST_DATABASE_URL:db.cfg.databaseUrl,YPCC_TEST_WRITE_CONTEXT:JSON.stringify({schema,root,scope:f.scope,key:f.key,phase})}});
  let timeout=false,diagnostic='';const timer=setTimeout(()=>{timeout=true;child.kill();},20000);child.stderr.on('data',b=>{diagnostic=(diagnostic+b.toString()).slice(0,3000);});child.once('error',e=>{clearTimeout(timer);reject(e);});child.once('close',code=>{clearTimeout(timer);done({code,timeout,diagnostic});});});
 expect(result.timeout).toBe(false);expect(result.code,result.diagnostic).toBe(48);
 return(await db.pool.query('SELECT * FROM private_object_writes WHERE object_key=$1',[f.key])).rows[0];}
async function deletion(f:Awaited<ReturnType<typeof fixture>>){return transaction(db.pool,c=>requestDeletion(c,f.p,{scope:'PRODUCT',product_id:f.product.product_id,acknowledge_inflight_contract:true}));}
it('recovers actual process death after the closed original seal but before publication without another PUT and then erases after revocation',async()=>{
 const f=await fixture(),row=await crash(f,'SEALED');expect(row).toMatchObject({state:'WRITING',publication_protocol:SEALED_LOCAL_PROTOCOL,write_generation:'1'});expect(await store.exists(f.key)).toBe(false);
 const sealed=join(root,'object-write-claims',sha256(f.key),'sealed'),before=await readFile(join(sealed,'payload'));expect(before).toEqual(bytes);
 await deletion(f);const put=vi.spyOn(store,'put'),recorded=vi.spyOn(store,'putRecorded');
 try{expect((await reconcileUncertainObjectWrites(db.pool,store)).recovered).toBe(1);expect(await store.get(f.key)).toEqual(before);expect(put).not.toHaveBeenCalled();expect(recorded).not.toHaveBeenCalled();
  expect((await db.pool.query('SELECT state,delete_requested,evidence,write_generation FROM private_object_writes WHERE id=$1',[row.id])).rows[0]).toMatchObject({state:'STORED',delete_requested:true,write_generation:'1',evidence:{write_recovered:true,publication_protocol:SEALED_LOCAL_PROTOCOL}});
  expect(await new MediaErasureService(db.pool,store,id('eraser')).eraseOne(signal())).toBe(true);expect(await store.exists(f.key)).toBe(false);
  expect((await db.pool.query('SELECT state FROM private_object_writes WHERE id=$1',[row.id])).rows[0].state).toBe('DELETED');expect(await readdir(join(root,'object-write-claims',sha256(f.key)))).toEqual(['identity.json']);
  await expect(writePrivateObject(db.pool,store,f.scope,f.key,bytes,'image/png')).rejects.toMatchObject({code:'PRIVATE_OBJECT_REVOKED'});
 }finally{put.mockRestore();recorded.mockRestore();}
});
it.each(['OPEN','PAYLOAD_CLOSED'] as const)('does not infer recoverability from dead %s writers, elapsed time, complete equal payload, or a new protocol label',async phase=>{
 const f=await fixture(),row=await crash(f,phase);await db.pool.query("UPDATE private_object_writes SET updated_at='2000-01-01T00:00:00Z' WHERE id=$1",[row.id]);await deletion(f);
 const result=await reconcileUncertainObjectWrites(db.pool,store);expect(result.blocked).toBeGreaterThan(0);expect((await db.pool.query('SELECT state FROM private_object_writes WHERE id=$1',[row.id])).rows[0].state).toBe('WRITING');
 expect(await store.exists(f.key)).toBe(false);expect(await new MediaErasureService(db.pool,store,id('eraser')).eraseOne(signal())).toBe(false);
 await expect(writePrivateObject(db.pool,store,f.scope,f.key,bytes,'image/png')).rejects.toMatchObject({code:'PRIVATE_OBJECT_REVOKED'});
 await expect(db.pool.query('UPDATE private_object_writes SET publication_protocol=$2 WHERE id=$1',[row.id,PUBLICATION_PROTOCOL])).rejects.toThrow('immutable');
});
it('recovers v2 post-publication death and still observes old v1 without relabelling or repurchase',async()=>{
 const f=await fixture(),row=await crash(f,'PUBLISHED');expect(await store.exists(f.key)).toBe(true);expect((await reconcileUncertainObjectWrites(db.pool,store)).recovered).toBe(1);expect((await db.pool.query('SELECT state FROM private_object_writes WHERE id=$1',[row.id])).rows[0].state).toBe('STORED');
 const old=await fixture(),legacy=new LocalStorage({...db.cfg,runtimeRoot:root}),port:ObjectStorage={put:legacy.put.bind(legacy),get:legacy.get.bind(legacy),exists:legacy.exists.bind(legacy),delete:legacy.delete.bind(legacy),publicationProtocol:PUBLICATION_PROTOCOL,inspectPublication:legacy.inspectPublication.bind(legacy),putRecorded:async(...args)=>{await legacy.putRecorded(...args);throw new Error('synthetic old ACK lost');}};
 await expect(writePrivateObject(db.pool,port,old.scope,old.key,bytes,'image/png')).rejects.toThrow('old ACK lost');expect((await reconcileUncertainObjectWrites(db.pool,store)).recovered).toBe(1);
 expect((await db.pool.query('SELECT state,publication_protocol FROM private_object_writes WHERE object_key=$1',[old.key])).rows[0]).toEqual({state:'STORED',publication_protocol:PUBLICATION_PROTOCOL});
});
it('does not resurrect bytes when a live sealed writer resumes after maintenance publication and completed erasure',async()=>{
 const f=await fixture();let entered!:()=>void,release!:()=>void;const began=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);
 class Held extends SealedLocalStorage{protected override async writeCheckpoint(phase:SealedWriteCheckpoint){if(phase==='SEALED'){entered();await gate;}}}
 const live=new Held({...db.cfg,runtimeRoot:root}),pending=writePrivateObject(db.pool,live,f.scope,f.key,bytes,'image/png'),outcome=pending.catch(e=>e);await began;
 try{const results=await Promise.all([reconcileUncertainObjectWrites(db.pool,store),reconcileUncertainObjectWrites(db.pool,store)]);expect(results.reduce((n,r)=>n+r.recovered,0)).toBe(1);await deletion(f);
  expect(await new MediaErasureService(db.pool,store,id('eraser')).eraseOne(signal())).toBe(true);expect(await store.exists(f.key)).toBe(false);
 }finally{release();}
 expect(await outcome).toBeInstanceOf(Error);expect(await store.exists(f.key)).toBe(false);expect((await db.pool.query('SELECT state FROM private_object_writes WHERE object_key=$1',[f.key])).rows[0].state).toBe('DELETED');
});
it('rechecks original expiry/revocation before STORED and preserves unknown billing holds rather than declaring late receipts free',async()=>{
 const expired=await fixture(),expiredRow=await crash(expired,'SEALED');await db.pool.query("UPDATE private_object_writes SET expires_at=now()-interval '1 second' WHERE id=$1",[expiredRow.id]);
 expect((await reconcileUncertainObjectWrites(db.pool,store)).recovered).toBe(1);expect((await db.pool.query('SELECT state,delete_requested FROM private_object_writes WHERE id=$1',[expiredRow.id])).rows[0]).toEqual({state:'STORED',delete_requested:true});expect(await new MediaErasureService(db.pool,store,id('eraser')).eraseOne(signal())).toBe(true);
 const f=await fixture('RECEIPT'),order=await orderFixture(db,10000000,f.p);f.scope.orderId=order.orderId;
 const instance=id('instance'),run=id('run');await insert(db.pool,'agent_instances',{id:instance,tenant_id:f.p.tenantId,order_id:order.orderId,state:'ACTIVE',workspace_ref:'synthetic-private-workspace',lease_expires_at:addSeconds(600),data:{}});await insert(db.pool,'agent_runs',{id:run,tenant_id:f.p.tenantId,instance_id:instance,role:'CONTENT',state:'RUNNING',input_hash:'a'.repeat(64),role_workspace_ref:'synthetic-private-workspace',data:{}});f.scope.runId=run;
 const inference=id('inference');await insert(db.pool,'inference_requests',{id:inference,tenant_id:f.p.tenantId,run_id:run,intent_key:id('key'),request_hash:'b'.repeat(64),state:'UNKNOWN',reserved_micro:11,scope_type:'ORDER',scope_id:order.orderId,response_key:f.key,data:{}});
 const row=await crash(f,'SEALED');await deletion(f);expect((await reconcileUncertainObjectWrites(db.pool,store)).recovered).toBe(1);const eraser=new MediaErasureService(db.pool,store,id('eraser'));expect(await eraser.eraseOne(signal())).toBe(false);
 expect((await db.pool.query('SELECT state,actual_micro FROM inference_requests WHERE id=$1',[inference])).rows[0]).toEqual({state:'UNKNOWN',actual_micro:null});expect(await store.exists(f.key)).toBe(true);expect((await db.pool.query('SELECT state FROM private_object_writes WHERE id=$1',[row.id])).rows[0].state).toBe('STORED');
});
it('uses v2 only for new local factory writes while retaining the unmodified OSS protocol',()=>{
 expect(storage({...db.cfg,storage:{...db.cfg.storage,driver:'local'}}).publicationProtocol).toBe(SEALED_LOCAL_PROTOCOL);
 expect(storage({...db.cfg,storage:{driver:'oss',endpoint:'https://oss-example.invalid',bucket:'synthetic',region:'synthetic',keyId:'synthetic',secret:'synthetic'}}).publicationProtocol).toBe(PUBLICATION_PROTOCOL);
});

it('does not finish an original corrupted seal, a wrong adapter or a database row owned by erasure; exact original seal can later recover without a write',async()=>{
 const f=await fixture(),row=await crash(f,'SEALED'),path=join(root,'object-write-claims',sha256(f.key),'sealed/payload');
 await writeFile(path,'synthetic corrupted original');expect((await reconcileUncertainObjectWrites(db.pool,store)).blocked).toBeGreaterThan(0);expect(await store.exists(f.key)).toBe(false);
 expect((await db.pool.query('SELECT state FROM private_object_writes WHERE id=$1',[row.id])).rows[0].state).toBe('WRITING');
 await writeFile(path,bytes);const legacy=new LocalStorage({...db.cfg,runtimeRoot:root});expect((await reconcileUncertainObjectWrites(db.pool,legacy)).blocked).toBeGreaterThan(0);expect(await store.exists(f.key)).toBe(false);
 await db.pool.query("UPDATE private_object_writes SET erase_owner='synthetic-eraser',erase_generation=erase_generation+1 WHERE id=$1",[row.id]);
 expect((await reconcileUncertainObjectWrites(db.pool,store)).recovered).toBe(0);expect((await db.pool.query('SELECT state,erase_owner FROM private_object_writes WHERE id=$1',[row.id])).rows[0]).toEqual({state:'WRITING',erase_owner:'synthetic-eraser'});
 await db.pool.query('UPDATE private_object_writes SET erase_owner=NULL WHERE id=$1',[row.id]);expect((await reconcileUncertainObjectWrites(db.pool,store)).recovered).toBe(1);expect(await store.get(f.key)).toEqual(bytes);
});
it('marks an original whose deadline is shortened during publication for erasure at the live commit, without reopening its access',async()=>{
 const f=await fixture();let entered!:()=>void,release!:()=>void;const began=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);
 class Held extends SealedLocalStorage{protected override async writeCheckpoint(phase:SealedWriteCheckpoint){if(phase==='PUBLISHED'){entered();await gate;}}}
 const live=new Held({...db.cfg,runtimeRoot:root}),pending=writePrivateObject(db.pool,live,f.scope,f.key,bytes,'image/png'),outcome=pending.catch(e=>e);await began;
 try{await db.pool.query("UPDATE private_object_writes SET expires_at=now()-interval '1 second' WHERE object_key=$1",[f.key]);}finally{release();}
 expect(await outcome).toMatchObject({code:'PRIVATE_OBJECT_REVOKED'});expect((await db.pool.query('SELECT state,delete_requested FROM private_object_writes WHERE object_key=$1',[f.key])).rows[0]).toEqual({state:'STORED',delete_requested:true});
 expect(await new MediaErasureService(db.pool,store,id('eraser')).eraseOne(signal())).toBe(true);expect(await store.exists(f.key)).toBe(false);
});

it('writes and completes an actual normalized photo through the default v2 local factory without issuing a second recorded write',async()=>{
 const {buildApp}=await import('../../src/api/app');const {createUploadGrant,completeAsset}=await import('../../src/api/modules/assets');const sharp=(await import('sharp')).default;
 const f=await fixture(),cfg={...db.cfg,runtimeRoot:root},local=storage(cfg),app=await buildApp({cfg,pool:db.pool,storage:local,tls:false});
 const source=await sharp({create:{width:640,height:800,channels:3,background:'#5385a0'}}).jpeg().toBuffer();
 const grant=await createUploadGrant(db.pool,cfg,f.p,{product_id:f.product.product_id,purpose:'PRODUCT_PHOTO',file_name:'synthetic.jpg',mime_type:'image/jpeg',size_bytes:source.length,sha256:sha256(source)});
 const boundary='synthetic-sealed-upload',payload=Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="ignored.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'),source,Buffer.from('\r\n--'+boundary+'--\r\n')]);
 try{const response=await app.inject({method:'POST',url:new URL(grant.upload_url).pathname,headers:{'x-upload-token':grant.headers['x-upload-token']!,'content-type':'multipart/form-data; boundary='+boundary},payload});expect(response.statusCode,response.body).toBe(204);
  const asset=(await db.pool.query('SELECT object_key,raw_sha256 FROM assets WHERE id=$1',[grant.asset_id])).rows[0];expect(asset.raw_sha256).toBe(sha256(source));
  const row=(await db.pool.query('SELECT id,state,sha256,publication_protocol FROM private_object_writes WHERE object_key=$1',[asset.object_key])).rows[0];expect(row).toMatchObject({state:'STORED',publication_protocol:SEALED_LOCAL_PROTOCOL});
  expect((await sharp(await local.get(asset.object_key)).metadata()).format).toBe('png');expect(await local.inspectPublication!(asset.object_key,{write_id:row.id,sha256:row.sha256},10000000)).toMatchObject({protocol:SEALED_LOCAL_PROTOCOL});
  const completed=await completeAsset(db.pool,f.p,grant.asset_id,{sha256:sha256(source)});expect(completed.state).toBe('READY');
  const recorded=vi.spyOn(local,'putRecorded');try{await writePrivateObject(db.pool,local,{...f.scope,assetId:grant.asset_id},asset.object_key,await local.get(asset.object_key),'image/png');expect(recorded).not.toHaveBeenCalled();}finally{recorded.mockRestore();}
 }finally{await app.close();}
});
