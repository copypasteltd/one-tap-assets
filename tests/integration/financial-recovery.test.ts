import {it,expect,afterEach,vi} from 'vitest';
import {mkdir,rm,readFile,writeFile,unlink} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import type {Config} from '../../src/api/config';
import {testDatabase,orderFixture,account,type TestDatabase} from '../helpers/database';
import {financialSigners} from '../helpers/financial-recovery';
import {id,hash,sha256} from '../../src/api/lib/crypto';
import {insert,outbox} from '../../src/api/db/store';
import {DeletionJournal} from '../../src/api/privacy/journal';
import {bootstrapDeletionJournal,replayDeletionJournal,finishPrivacyRestore} from '../../src/worker/lifecycle/privacy-restore';
import {beginFinancialRecovery,inspectFinancialRecovery,completeFinancialRecovery} from '../../src/worker/lifecycle/financial-restore';
const fixtures:{db:TestDatabase;root:string}[]=[];
afterEach(async()=>{vi.restoreAllMocks();for(const f of fixtures.splice(0)){await f.db.close();await rm(f.root,{recursive:true,force:true});}});
async function fixture(){
 const db=await testDatabase(),root=join(db.cfg.runtimeRoot,'tests/financial-recovery',id('case'));await mkdir(root,{recursive:true});fixtures.push({db,root});
 const base={...db.cfg,runtimeRoot:root,paymentsEnabled:false,generationEnabled:false,publishingEnabled:false,codex:{...db.cfg.codex,enabled:false},plusRender:{...db.cfg.plusRender,enabled:false},plusVideoRender:{...db.cfg.plusVideoRender,enabled:false},
  privacyJournal:{enabled:true,directory:'independent-journal',sourceId:id('financial_source'),keyId:'synthetic-key-v1',hmacKey:'synthetic-financial-journal-signing-key-not-real'}};
 const signers=await financialSigners(base,root),cfg=signers.cfg,journal=new DeletionJournal(cfg);await bootstrapDeletionJournal(db.pool,cfg);const head=(await journal.readHead()).sha256;
 const begin=()=>beginFinancialRecovery(db.pool,cfg,head,id('recovery'),hash('synthetic-backup-bytes'),new Date(Date.now()-60000).toISOString());
 const replay=async()=>{await replayDeletionJournal(db.pool,cfg,head);await finishPrivacyRestore(db.pool,cfg,head);};
 const inspect=()=>inspectFinancialRecovery(db.pool,cfg,head),paid=()=>new DeletionJournal({...cfg,generationEnabled:true}).assertReady(db.pool);
 return {db,root,cfg,journal,head,signers,begin,replay,inspect,paid};
}
it('requires privacy replay and independent dual signatures before immutable completion, then rejects a new restore using old evidence',async()=>{
 const f=await fixture(),first=await f.begin();await expect(f.inspect()).rejects.toMatchObject({code:'PRIVACY_RESTORE_PENDING'});await expect(f.paid()).rejects.toMatchObject({code:'PRIVACY_RESTORE_PENDING'});
 await f.replay();await expect(f.paid()).rejects.toMatchObject({code:'FINANCIAL_RESTORE_PENDING'});
 await expect(f.db.pool.query('UPDATE privacy_journal_state SET financial_recovery_required=false WHERE source_id=$1',[f.journal.sourceId])).rejects.toThrow('immutable completion');
 const inspected=await f.inspect();expect(inspected.audit.blockers).toEqual([]);const proof=await f.signers.evidence(inspected);
 const missing={...proof.certificate,signatures:proof.certificate.signatures.slice(0,1)};await writeFile(proof.certificatePath,JSON.stringify(missing));
 await expect(completeFinancialRecovery(f.db.pool,f.cfg,f.head,proof.certificatePath,proof.externalPath)).rejects.toMatchObject({code:'FINANCIAL_SIGNATURES_REQUIRED'});
 await writeFile(proof.certificatePath,JSON.stringify(proof.certificate));
 const completed=await completeFinancialRecovery(f.db.pool,f.cfg,f.head,proof.certificatePath,proof.externalPath);expect(completed.financial_recovery_required).toBe(false);await expect(f.paid()).resolves.toBeUndefined();
 await expect(completeFinancialRecovery(f.db.pool,f.cfg,f.head,proof.certificatePath,proof.externalPath)).resolves.toEqual(completed);
 await expect(f.db.pool.query('DELETE FROM financial_recovery_completions')).rejects.toThrow('immutable');
 await expect(f.begin()).resolves.toMatchObject({financial_recovery_required:true});await f.replay();await expect(f.paid()).rejects.toMatchObject({code:'FINANCIAL_RESTORE_PENDING'});
 await expect(completeFinancialRecovery(f.db.pool,f.cfg,f.head,proof.certificatePath,proof.externalPath)).rejects.toMatchObject({code:'FINANCIAL_CERTIFICATE_MISMATCH'});
 await expect(beginFinancialRecovery(f.db.pool,f.cfg,f.head,first.anchor.recovery_id,first.anchor.backup_sha256,first.anchor.backup_at)).rejects.toMatchObject({code:'FINANCIAL_RECOVERY_REUSED'});
});
it('keeps admission blocked after the DB commit if the independent final marker fails, and recovers only the same proof',async()=>{
 const f=await fixture();await f.begin();await f.replay();const proof=await f.signers.evidence(await f.inspect());
 const failure=vi.spyOn(DeletionJournal.prototype,'completeFinancialRestore').mockRejectedValueOnce(new Error('synthetic final marker unavailable'));
 await expect(completeFinancialRecovery(f.db.pool,f.cfg,f.head,proof.certificatePath,proof.externalPath)).rejects.toThrow('final marker unavailable');failure.mockRestore();
 expect((await f.db.pool.query('SELECT count(*)::int AS n FROM financial_recovery_completions')).rows[0].n).toBe(1);await expect(f.paid()).rejects.toMatchObject({code:'FINANCIAL_RESTORE_PENDING'});
 await completeFinancialRecovery(f.db.pool,f.cfg,f.head,proof.certificatePath,proof.externalPath);await expect(f.paid()).resolves.toBeUndefined();
});
it.each(['UNKNOWN','BALANCE','MISSING_PAYMENT','OUTBOX'] as const)('reports and refuses unresolved financial rows without rewriting them: %s',async mode=>{
 const f=await fixture();await f.begin();await f.replay();const proof=await f.signers.evidence(await f.inspect());
 if(mode==='OUTBOX'){const {principal}=await account(f.db);await outbox(f.db.pool,principal.tenantId,'PaymentRequested','synthetic',id('intent'),{});}
 else{const original=await orderFixture(f.db);await f.db.pool.query("UPDATE orders SET payment_state='CANCELLED',fulfillment_state='CANCELLED' WHERE id=$1",[original.orderId]);
  if(mode!=='MISSING_PAYMENT')await insert(f.db.pool,'payments',{id:id('payment'),tenant_id:original.principal.tenantId,order_id:original.orderId,provider:'alipay',merchant_id:'synthetic',state:'CANCELLED',amount_fen:100,intent_key:'payment:'+original.orderId,data:{}});
  if(mode==='UNKNOWN')await insert(f.db.pool,'budget_reservations',{id:id('reserve'),tenant_id:original.principal.tenantId,order_id:original.orderId,intent_key:id('unknown'),amount_micro:1,currency:'CNY',rate_snapshot:{},state:'UNKNOWN'});
  if(mode==='BALANCE')await f.db.pool.query('UPDATE orders SET spent_micro=1 WHERE id=$1',[original.orderId]);
 }
 const inspected=await f.inspect();expect(inspected.audit.ready_for_external_verification).toBe(false);expect(inspected.audit.blockers.length).toBeGreaterThan(0);
 await expect(completeFinancialRecovery(f.db.pool,f.cfg,f.head,proof.certificatePath,proof.externalPath)).rejects.toMatchObject({code:'FINANCIAL_AUDIT_BLOCKED'});
 expect((await f.db.pool.query('SELECT count(*)::int AS n FROM financial_recovery_completions')).rows[0].n).toBe(0);await expect(f.paid()).rejects.toMatchObject({code:'FINANCIAL_RESTORE_PENDING'});
 if(mode==='UNKNOWN')expect((await f.db.pool.query("SELECT state FROM budget_reservations WHERE state='UNKNOWN'")).rows).toHaveLength(1);
});

it('validates nonempty payment/refund/inference ledgers and does not accept missing external account coverage',async()=>{
 const f=await fixture(),o=await orderFixture(f.db),tenant=o.principal.tenantId,payment=id('payment'),refund=id('refund'),instance=id('instance'),run=id('run'),intent=id('inference');
 await f.db.pool.query("UPDATE orders SET fulfillment_state='CANCELLED',spent_micro=3 WHERE id=$1",[o.orderId]);
 await insert(f.db.pool,'payments',{id:payment,tenant_id:tenant,order_id:o.orderId,provider:'alipay',merchant_id:'synthetic-merchant',provider_order_id:id('trade'),state:'CONFIRMED',amount_fen:100,intent_key:'payment:'+o.orderId,data:{}});
 await insert(f.db.pool,'payment_events',{id:id('event'),provider:'alipay',merchant_id:'synthetic-merchant',event_key:id('verified'),payment_id:payment,raw_hash:hash('synthetic-provider-payment')});
 await insert(f.db.pool,'refunds',{id:refund,tenant_id:tenant,order_id:o.orderId,payment_id:payment,provider:'alipay',merchant_id:'synthetic-merchant',state:'REFUNDED',amount_fen:100,refund_intent_key:'refund:'+o.orderId,data:{}});
 for(const [type,key]of [['PAYMENT','paid:'+payment],['REFUND','refunded:'+refund]])await insert(f.db.pool,'ledger_entries',{id:id('ledger'),tenant_id:tenant,order_id:o.orderId,event_key:key,entry_type:type,amount_fen:100,currency:'CNY'});
 await insert(f.db.pool,'agent_instances',{id:instance,tenant_id:tenant,order_id:o.orderId,state:'RELEASED',workspace_ref:'SYNTHETIC-NO-LIVE-WORKSPACE',lease_expires_at:new Date().toISOString(),data:{}});
 await insert(f.db.pool,'agent_runs',{id:run,tenant_id:tenant,instance_id:instance,role:'CONTENT',state:'SUCCEEDED',role_workspace_ref:'SYNTHETIC-NO-LIVE-WORKSPACE',input_hash:hash('synthetic-input'),spent_micro:3,data:{}});
 const reservation=id('reserve');await insert(f.db.pool,'budget_reservations',{id:reservation,tenant_id:tenant,order_id:o.orderId,intent_key:intent,amount_micro:10,settled_micro:3,currency:'CNY',rate_snapshot:{model:'synthetic-only'},state:'SETTLED'});
 await insert(f.db.pool,'inference_requests',{id:id('infer'),tenant_id:tenant,run_id:run,intent_key:intent,request_hash:hash('synthetic-request'),state:'SUCCEEDED',reserved_micro:10,actual_micro:3,scope_type:'ORDER',scope_id:o.orderId,data:{},private:{reservation_id:reservation,admission:{model_version_id:'synthetic-model'}}});
 await f.begin();await f.replay();const inspection=await f.inspect();expect(inspection.audit.blockers).toEqual([]);expect(inspection.audit.local_account_counts).toEqual({PAYMENT:1,REFUND:1,MODEL:1});
 const proof=await f.signers.evidence(inspection),external={...proof.external,account_scopes:proof.external.account_scopes.map(s=>({...s,account_count:0}))};
 const bytes=Buffer.from(JSON.stringify(external));await writeFile(proof.externalPath,bytes);await writeFile(proof.certificatePath,JSON.stringify(f.signers.signing({...proof.certificate.body,external_manifest_sha256:sha256(bytes)})));
 await expect(completeFinancialRecovery(f.db.pool,f.cfg,f.head,proof.certificatePath,proof.externalPath)).rejects.toMatchObject({code:'FINANCIAL_EXTERNAL_COVERAGE_INVALID'});
 await writeFile(proof.externalPath,JSON.stringify(proof.external));await writeFile(proof.certificatePath,JSON.stringify(proof.certificate));
 await completeFinancialRecovery(f.db.pool,f.cfg,f.head,proof.certificatePath,proof.externalPath);await expect(f.paid()).resolves.toBeUndefined();
 expect((await f.db.pool.query('SELECT spent_micro,reserved_micro FROM orders WHERE id=$1',[o.orderId])).rows[0]).toEqual({spent_micro:'3',reserved_micro:'0'});
});
it('rejects old completion after restoring an actual native PostgreSQL backup and admits only a newly signed recovery epoch',async()=>{
 const f=await fixture(),schema=(await f.db.pool.query('SELECT current_schema() AS name')).rows[0].name as string;expect(schema).toMatch(/^ypcc_test_[a-f0-9]{32}$/);
 const url=new URL(f.cfg.databaseUrl),database=decodeURIComponent(url.pathname.slice(1)),dump=join(f.root,'pre-completion.dump');
 const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TEMP:f.root,TMP:f.root,PGHOST:url.hostname,PGPORT:url.port||'5432',PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGDATABASE:database,PGSSLMODE:'disable'};
 const saved=spawnSync(join(f.cfg.projectRoot,'runtime/tools/pgsql/bin/pg_dump.exe'),['--format=custom','--no-owner','--no-privileges','--schema',schema,'--file',dump],{env,windowsHide:true,encoding:'utf8',timeout:30000});expect(saved.status).toBe(0);
 const backup=sha256(await readFile(dump)),backupAt=new Date().toISOString();await beginFinancialRecovery(f.db.pool,f.cfg,f.head,id('recovery'),backup,backupAt);await f.replay();
 const proof=await f.signers.evidence(await f.inspect());await completeFinancialRecovery(f.db.pool,f.cfg,f.head,proof.certificatePath,proof.externalPath);await expect(f.paid()).resolves.toBeUndefined();
 const oldMarker=await readFile(join(f.root,f.cfg.privacyJournal.directory,'financial-restore.json'));
 const second=await beginFinancialRecovery(f.db.pool,f.cfg,f.head,id('recovery'),backup,backupAt);
 // Replace only this newly-created, regex-checked isolated schema; independent journal is not restored.
 await f.db.pool.query('DROP SCHEMA '+schema+' CASCADE');
 const restored=spawnSync(join(f.cfg.projectRoot,'runtime/tools/pgsql/bin/pg_restore.exe'),['--exit-on-error','--no-owner','--no-privileges','--dbname',database,dump],{env,windowsHide:true,encoding:'utf8',timeout:30000});expect(restored.status).toBe(0);
 await expect(f.paid()).rejects.toMatchObject({code:'PRIVACY_RESTORE_PENDING'});await f.replay();await expect(f.paid()).rejects.toMatchObject({code:'FINANCIAL_RESTORE_PENDING'});
 await expect(completeFinancialRecovery(f.db.pool,f.cfg,f.head,proof.certificatePath,proof.externalPath)).rejects.toMatchObject({code:'FINANCIAL_CERTIFICATE_MISMATCH'});
 const currentPath=join(f.root,f.cfg.privacyJournal.directory,'financial-restore.json'),current=await readFile(currentPath);
 await writeFile(currentPath,oldMarker);await expect(f.paid()).rejects.toMatchObject({code:'FINANCIAL_HISTORY_CHANGED'});
 await unlink(currentPath);await expect(f.paid()).rejects.toMatchObject({code:'FINANCIAL_ANCHOR_MISSING'});
 await writeFile(currentPath,current);const fresh=await f.signers.evidence(await f.inspect(),'second');
 expect(fresh.certificate.body.recovery_id).toBe(second.anchor.recovery_id);await completeFinancialRecovery(f.db.pool,f.cfg,f.head,fresh.certificatePath,fresh.externalPath);await expect(f.paid()).resolves.toBeUndefined();
},60000);
it.each(['DUPLICATE_SIGNER','BAD_SIGNATURE','EXPIRED','WRONG_BACKUP','MISSING_TRUST','EXTERNAL_TAMPER','CHANGED_INVENTORY','FLAGS_ON'] as const)('keeps the recovery frozen for invalid evidence: %s',async mode=>{
 const f=await fixture();await f.begin();await f.replay();const proof=await f.signers.evidence(await f.inspect());let cfg:Config=f.cfg;
 if(mode==='DUPLICATE_SIGNER')proof.certificate.signatures[1]=proof.certificate.signatures[0]!;
 if(mode==='BAD_SIGNATURE')proof.certificate.signatures[0]!.signature=Buffer.alloc(64).toString('base64');
 if(mode==='EXPIRED'){proof.certificate.body.expires_at=new Date(Date.now()-1).toISOString();Object.assign(proof.certificate,f.signers.signing(proof.certificate.body));}
 if(mode==='WRONG_BACKUP'){proof.certificate.body.backup_sha256=hash('different-backup');Object.assign(proof.certificate,f.signers.signing(proof.certificate.body));}
 if(mode==='MISSING_TRUST'){const {financialRecovery:_trust,...missing}=cfg;cfg=missing;}
 if(mode==='EXTERNAL_TAMPER')await writeFile(proof.externalPath,JSON.stringify({...proof.external,missing_count:1}));
 if(mode==='CHANGED_INVENTORY')await f.db.pool.query('UPDATE resource_licenses SET data=data||$1::jsonb',[JSON.stringify({synthetic_change:true})]);
 if(mode==='FLAGS_ON')cfg={...cfg,generationEnabled:true};
 await writeFile(proof.certificatePath,JSON.stringify(proof.certificate));
 const codes={DUPLICATE_SIGNER:'FINANCIAL_SIGNATURE_INVALID',BAD_SIGNATURE:'FINANCIAL_SIGNATURE_INVALID',EXPIRED:'FINANCIAL_CERTIFICATE_MISMATCH',WRONG_BACKUP:'FINANCIAL_CERTIFICATE_MISMATCH',MISSING_TRUST:'FINANCIAL_TRUST_NOT_CONFIGURED',EXTERNAL_TAMPER:'FINANCIAL_EXTERNAL_CHANGED',CHANGED_INVENTORY:'FINANCIAL_CERTIFICATE_MISMATCH',FLAGS_ON:'FINANCIAL_RECOVERY_FLAGS_ON'};
 await expect(completeFinancialRecovery(f.db.pool,cfg,f.head,proof.certificatePath,proof.externalPath)).rejects.toMatchObject({code:codes[mode]});
 await expect(f.paid()).rejects.toMatchObject({code:'FINANCIAL_RESTORE_PENDING'});expect((await f.db.pool.query('SELECT count(*)::int AS n FROM financial_recovery_completions')).rows[0].n).toBe(0);
});

it('does not finalize an interrupted external marker with a changed inventory after the immutable DB receipt',async()=>{
 const f=await fixture();await f.begin();await f.replay();const proof=await f.signers.evidence(await f.inspect());
 const fault=vi.spyOn(DeletionJournal.prototype,'completeFinancialRestore').mockRejectedValueOnce(new Error('synthetic final marker fault'));
 await expect(completeFinancialRecovery(f.db.pool,f.cfg,f.head,proof.certificatePath,proof.externalPath)).rejects.toThrow('final marker fault');fault.mockRestore();
 await f.db.pool.query('UPDATE resource_licenses SET data=data||$1::jsonb',[JSON.stringify({synthetic_new_inventory:true})]);
 await expect(completeFinancialRecovery(f.db.pool,f.cfg,f.head,proof.certificatePath,proof.externalPath)).rejects.toMatchObject({code:'FINANCIAL_INVENTORY_CHANGED'});
 await expect(f.paid()).rejects.toMatchObject({code:'FINANCIAL_RESTORE_PENDING'});expect((await f.journal.financialRestore())!.completion_id).toBeNull();
 expect((await f.db.pool.query('SELECT count(*)::int AS n FROM financial_recovery_completions')).rows[0].n).toBe(1);
});
