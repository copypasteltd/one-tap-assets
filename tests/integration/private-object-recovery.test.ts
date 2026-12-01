import { beforeAll, afterAll, it, expect } from 'vitest';
import { mkdir, rm } from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {build} from 'esbuild';
import {PUBLICATION_PROTOCOL} from '../../src/api/storage/publication.js';
import { testDatabase, account, type TestDatabase } from '../helpers/database.js';
import { createProduct } from '../../src/api/modules/products.js';
import { requestDeletion } from '../../src/api/modules/support.js';
import { transaction } from '../../src/api/db/pool.js';
import { inside } from '../../src/api/config.js';
import { id } from '../../src/api/lib/crypto.js';
import { LocalStorage, type ObjectStorage } from '../../src/api/storage/storage.js';
import { writePrivateObject, reconcileUncertainObjectWrites } from '../../src/api/storage/private-objects.js';
import { MediaErasureService } from '../../src/worker/lifecycle/media-erasure.js';

let db: TestDatabase; let store: LocalStorage; let root: string;let crashBinary:string;
beforeAll(async () => {
  db = await testDatabase(); root = inside(db.cfg.runtimeRoot, `tests/write-recovery/${id('case')}`);
  await mkdir(root, { recursive: true }); store = new LocalStorage({ ...db.cfg, runtimeRoot: root });
  crashBinary=inside(root,'object-write-crash.mjs');
  await build({entryPoints:['tests/fixtures/object-write-crash.mjs'],outfile:crashBinary,bundle:true,platform:'node',target:'node24',format:'esm',packages:'external'});
});
afterAll(async () => { await db?.close(); if (root) await rm(inside(db.cfg.runtimeRoot, root), { recursive: true, force: true }); });
async function fixture() {
  const { principal: p } = await account(db); const product = await createProduct(db.pool, p);
  return { p, product, key: `${p.tenantId}/input/${id('photo')}.png`, scope: { tenantId: p.tenantId, ownerId: p.userId, productId: product.product_id, kind: 'INPUT' as const } };
}
const port = (put: ObjectStorage['put']): ObjectStorage => ({ put, get: store.get.bind(store), exists: store.exists.bind(store), delete: store.delete.bind(store) });
it('treats a durable identical write as idempotent and never issues a second potentially late PUT', async () => {
  const f = await fixture(); let puts = 0;
  const adapter = port(async (...args) => { puts++; await store.put(...args); });
  await writePrivateObject(db.pool, adapter, f.scope, f.key, Buffer.from('synthetic'), 'image/png');
  await writePrivateObject(db.pool, adapter, f.scope, f.key, Buffer.from('synthetic'), 'image/png');
  expect(puts).toBe(1);
  await expect(writePrivateObject(db.pool, adapter, f.scope, f.key, Buffer.from('changed'), 'image/png')).rejects.toMatchObject({ code: 'PRIVATE_OBJECT_CHANGED' });
});
it('recovers a verified original UNKNOWN publication after revocation, then permanently erases it without another PUT', async () => {
  const f = await fixture(); let puts = 0;
  const adapter = port(async (...args) => { puts++; await store.put(...args); throw new Error('synthetic crash after original publication'); });
  await expect(writePrivateObject(db.pool, adapter, f.scope, f.key, Buffer.from('original'), 'image/png')).rejects.toThrow('original publication');
  await transaction(db.pool, c => requestDeletion(c, f.p, { scope: 'PRODUCT', product_id: f.product.product_id, acknowledge_inflight_contract: true }));
  expect(await reconcileUncertainObjectWrites(db.pool, store)).toEqual({ recovered: 1, blocked: 0 });
  const service = new MediaErasureService(db.pool, store, id('eraser'));
  expect(await service.eraseOne(new AbortController().signal)).toBe(true); expect(await store.exists(f.key)).toBe(false);
  expect(puts).toBe(1);
  expect((await db.pool.query('SELECT state,delete_requested FROM private_object_writes WHERE object_key=$1', [f.key])).rows[0]).toEqual({ state: 'DELETED', delete_requested: true });
});
it('retains unknown missing or mismatched writes and never races a live WRITING call', async () => {
  const missing = await fixture(); const corrupt = await fixture(); const live = await fixture();
  for (const f of [missing, corrupt]) await expect(writePrivateObject(db.pool, port(async () => { throw new Error('synthetic uncertain write'); }), f.scope, f.key, Buffer.from('original'), 'image/png')).rejects.toThrow();
  await store.put(corrupt.key, Buffer.from('corrupt'), 'image/png');
  let entered!: () => void; let release!: () => void; const began = new Promise<void>(r => { entered = r; }); const gate = new Promise<void>(r => { release = r; });
  const writing = writePrivateObject(db.pool, port(async (...args) => { entered(); await gate; await store.put(...args); }), live.scope, live.key, Buffer.from('original'), 'image/png');
  await began;
  try {
    expect(await reconcileUncertainObjectWrites(db.pool, store)).toEqual({ recovered: 0, blocked: 2 });
    expect((await db.pool.query('SELECT state FROM private_object_writes WHERE object_key=$1', [live.key])).rows[0].state).toBe('WRITING');
    for (const f of [missing, corrupt]) expect((await db.pool.query('SELECT state FROM private_object_writes WHERE object_key=$1', [f.key])).rows[0].state).toBe('UNKNOWN');
  } finally { release(); await writing; }
});
async function crashOriginal(f:Awaited<ReturnType<typeof fixture>>,mode:'BEFORE'|'AFTER'):Promise<void>{
  const schema=String((await db.pool.query('SHOW search_path')).rows[0].search_path);
  expect(schema).toMatch(/^ypcc_test_[a-f0-9]{32}$/);
  const child=spawn(process.execPath,[crashBinary],{cwd:process.cwd(),shell:false,windowsHide:true,stdio:['ignore','ignore','pipe'],
    env:{...process.env,APP_ENV:'test',YPCC_TEST_DATABASE_URL:db.cfg.databaseUrl,YPCC_TEST_WRITE_CONTEXT:JSON.stringify({schema,root,scope:f.scope,key:f.key,mode})}});
  let timedOut=false,diagnostic='';child.stderr.on('data',part=>{if(diagnostic.length<2000)diagnostic+=String(part).slice(0,2000-diagnostic.length);});
  const code=await new Promise<number|null>((done,fail)=>{const timer=setTimeout(()=>{timedOut=true;child.kill();},15000);
    child.once('error',e=>{clearTimeout(timer);fail(e);});child.once('close',value=>{clearTimeout(timer);done(value);});});
  if(timedOut)throw new Error('Synthetic write crash fixture timed out');
  if(code!==47)throw new Error('Synthetic write crash fixture failed: '+diagnostic);
  expect(code).toBe(47);
}
it('recovers an actual process death after atomic publication but before the database STORED checkpoint',async()=>{
  const f=await fixture();await crashOriginal(f,'AFTER');
  expect((await db.pool.query('SELECT state,publication_protocol FROM private_object_writes WHERE object_key=$1',[f.key])).rows[0]).toEqual({state:'WRITING',publication_protocol:PUBLICATION_PROTOCOL});
  await transaction(db.pool,c=>requestDeletion(c,f.p,{scope:'PRODUCT',product_id:f.product.product_id,acknowledge_inflight_contract:true}));
  const result=await reconcileUncertainObjectWrites(db.pool,store);expect(result.recovered).toBe(1);
  const service=new MediaErasureService(db.pool,store,id('eraser'));expect(await service.eraseOne(new AbortController().signal)).toBe(true);
  expect(await store.exists(f.key)).toBe(false);
  expect((await db.pool.query('SELECT state,delete_requested,evidence FROM private_object_writes WHERE object_key=$1',[f.key])).rows[0]).toMatchObject({state:'DELETED',delete_requested:true,evidence:{write_recovered:true}});
});
it('does not infer publication from a dead process, missing object, equal legacy bytes or an upgraded row',async()=>{
  const missing=await fixture();await crashOriginal(missing,'BEFORE');
  const legacy=await fixture();await expect(writePrivateObject(db.pool,port(async()=>{throw new Error('synthetic legacy uncertain');}),legacy.scope,legacy.key,Buffer.from('legacy'),'image/png')).rejects.toThrow();
  await db.pool.query("UPDATE private_object_writes SET state='WRITING' WHERE object_key=$1",[legacy.key]);await store.put(legacy.key,Buffer.from('legacy'),'image/png');
  await expect(db.pool.query('UPDATE private_object_writes SET publication_protocol=$2 WHERE object_key=$1',[legacy.key,PUBLICATION_PROTOCOL])).rejects.toThrow('immutable');
  await reconcileUncertainObjectWrites(db.pool,store);
  for(const f of [missing,legacy])expect((await db.pool.query('SELECT state FROM private_object_writes WHERE object_key=$1',[f.key])).rows[0].state).toBe('WRITING');
});
it('can recover an atomically published live call without a late writer resurrecting an erased object',async()=>{
  const f=await fixture();let entered!:()=>void,release!:()=>void;const began=new Promise<void>(r=>{entered=r;}),gate=new Promise<void>(r=>{release=r;});
  const adapter:ObjectStorage={...port(store.put.bind(store)),publicationProtocol:PUBLICATION_PROTOCOL,inspectPublication:store.inspectPublication.bind(store),
    putRecorded:async(...args)=>{await store.putRecorded(...args);entered();await gate;}};
  const task=writePrivateObject(db.pool,adapter,f.scope,f.key,Buffer.from('after-publication'),'image/png');const observed=task.catch(e=>e);await began;
  try{await reconcileUncertainObjectWrites(db.pool,store);expect((await db.pool.query('SELECT state FROM private_object_writes WHERE object_key=$1',[f.key])).rows[0].state).toBe('STORED');
    await transaction(db.pool,c=>requestDeletion(c,f.p,{scope:'PRODUCT',product_id:f.product.product_id,acknowledge_inflight_contract:true}));
    expect(await new MediaErasureService(db.pool,store,id('eraser')).eraseOne(new AbortController().signal)).toBe(true);
  }finally{release();}
  expect(await observed).toMatchObject({code:expect.stringMatching(/PRIVATE_OBJECT_REVOKED|PRIVATE_OBJECT_WRITE_FENCED/)});expect(await store.exists(f.key)).toBe(false);
});
