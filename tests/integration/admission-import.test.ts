import {beforeAll,afterAll,it,expect} from 'vitest';
import {readFile,writeFile} from 'node:fs/promises';
import {testDatabase,orderFixture,type TestDatabase} from '../helpers/database';
import {admissionFixture} from '../helpers/admission-import';
import {transaction} from '../../src/api/db/pool';
import {admissionInventory,assertInventoryEligible} from '../../src/api/admission/inventory';
import {importAdmissionEvidence,verifyImportedAdmission,revokeAdmissionEvidence} from '../../src/api/admission/service';
import {buildApp} from '../../src/api/app';
import {sha256,hash,id} from '../../src/api/lib/crypto';
let db:TestDatabase,f:Awaited<ReturnType<typeof admissionFixture>>;let app:Awaited<ReturnType<typeof buildApp>>;
const token='synthetic-management-only',key=id('management'),operator='synthetic-importer';
beforeAll(async()=>{db=await testDatabase();f=await admissionFixture(db);f.cfg.managementTokens=JSON.stringify([{actor:'synthetic-registry-manager',token_hash:sha256(token),permissions:['registry:admit','registry:availability']}]);app=await buildApp({cfg:f.cfg,pool:db.pool,tls:false});},120000);
afterAll(async()=>{await app?.close();await f?.close();await db?.close();});
const bundle=()=>({certificate:f.certificate,reports:f.reports});
const admission=()=>app.inject({method:'POST',url:'/v1/internal/p01/variants/'+f.source.variant_id+'/versions/'+f.source.version+'/admission-decisions',headers:{authorization:'Bearer '+token,'idempotency-key':key},payload:{expected_revision:0,action:'ADMIT',evidence_set_id:f.body.evidence_id,reason:'synthetic protocol only'}});
it('aggregates all original window rows including one failed order and binds every original record without changing money or attempts',async()=>{
 expect(f.original.summary).toMatchObject({full_pack_runs:30,successful_pack_runs:29,failed_pack_runs:1,includes_failures:true,blockers:[]});expect(()=>assertInventoryEligible(f.original.summary)).not.toThrow();
 const before=(await db.pool.query('SELECT id,spent_micro,reserved_micro,deadline_at,private FROM orders ORDER BY id')).rows;
 const again=await transaction(db.pool,c=>admissionInventory(c,f.cfg,f.source.variant_id,f.source.version,f.body.window_start,f.body.window_end));expect(again.inventory_hash).toBe(f.original.inventory_hash);
 expect((await db.pool.query('SELECT id,spent_micro,reserved_micro,deadline_at,private FROM orders ORDER BY id')).rows).toEqual(before);
});
it('rejects a forged passed/signed_verified legacy row and retains its exact historical contents',async()=>{
 await db.pool.query('INSERT INTO admission_evidence(id,variant_version_id,kind,evidence_hash,passed,data) VALUES($1,$2,$3,$4,true,$5)',['synthetic-forged',f.versionId,'FULL_ADMISSION_SET','a'.repeat(64),JSON.stringify({signed_verified:true,full_pack_runs:1000,includes_failures:true,critical_negative_misses:0,device_groups_passed:4,codex_fault_cases:100})]);
 await expect(transaction(db.pool,c=>verifyImportedAdmission(c,f.cfg,'synthetic-forged',f.versionId))).rejects.toMatchObject({code:'ADMISSION_AUTHENTICATED_EVIDENCE_REQUIRED'});
 expect((await db.pool.query('SELECT passed FROM admission_evidence WHERE id=$1',['synthetic-forged'])).rows[0].passed).toBe(true);
});
it('imports the exact independently signed report set idempotently but never admits the variant or enables selling',async()=>{
 expect(await transaction(db.pool,c=>importAdmissionEvidence(c,f.cfg,bundle(),operator))).toMatchObject({imported:true,sale_enabled:false});
 expect(await transaction(db.pool,c=>importAdmissionEvidence(c,f.cfg,bundle(),operator))).toMatchObject({imported:false,sale_enabled:false});
 const variant=(await db.pool.query('SELECT admission_state,sale_enabled FROM execution_variants WHERE id=$1',[f.versionId])).rows[0];expect(variant).toEqual({admission_state:'NOT_EVALUATED',sale_enabled:false});
 expect((await db.pool.query('SELECT summary FROM admission_evidence_imports WHERE id=$1',[f.body.evidence_id])).rows[0].summary).toMatchObject({full_pack_runs:30,signed_verified:true});
 for(const sql of ['UPDATE admission_evidence_imports SET trust_hash=repeat($2,64) WHERE id=$1','UPDATE admission_evidence SET passed=false WHERE id=$1'])await expect(db.pool.query(sql,sql.includes('$2')?[f.body.evidence_id,'e']:[f.body.evidence_id])).rejects.toThrow('immutable');
 await expect(db.pool.query('DELETE FROM admission_evidence_imports WHERE id=$1',[f.body.evidence_id])).rejects.toThrow('immutable');
});
it('rejects unsigned report-byte tampering and late original changes before management admission without changing the original certificate',async()=>{
 const report=f.reports[0]!,before=await readFile(report.path);try{await writeFile(report.path,'synthetic wrong report');await expect(transaction(db.pool,c=>verifyImportedAdmission(c,f.cfg,f.body.evidence_id,f.versionId))).rejects.toMatchObject({code:'ADMISSION_REPORT_CHANGED'});}finally{await writeFile(report.path,before);}
 const original=(await db.pool.query("SELECT to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US')||'+00' AS updated_at FROM orders WHERE id=$1",[f.orders[0]])).rows[0];await db.pool.query("UPDATE orders SET updated_at=updated_at+interval '1 second' WHERE id=$1",[f.orders[0]]);
 try{await expect(transaction(db.pool,c=>verifyImportedAdmission(c,f.cfg,f.body.evidence_id,f.versionId))).rejects.toMatchObject({code:'ADMISSION_ORIGINALS_CHANGED'});}finally{await db.pool.query('UPDATE orders SET updated_at=$2::timestamptz WHERE id=$1',[f.orders[0],original.updated_at]);}
 const restored=await transaction(db.pool,c=>admissionInventory(c,f.cfg,f.source.variant_id,f.source.version,f.body.window_start,f.body.window_end));expect(restored.inventory_hash).toBe(f.original.inventory_hash);
});

it('rejects missing reports, altered signature, wrong version and under-30 signed windows without allocating import rows',async()=>{
 const count=async()=>Number((await db.pool.query('SELECT count(*) AS n FROM admission_evidence_imports')).rows[0].n),before=await count();
 const cert=structuredClone(f.certificate);cert.body.evidence_id=id('invalid');
 await expect(transaction(db.pool,c=>importAdmissionEvidence(c,f.cfg,{...bundle(),certificate:cert},operator))).rejects.toMatchObject({code:'ADMISSION_SIGNATURE_INVALID'});
 await expect(transaction(db.pool,c=>importAdmissionEvidence(c,f.cfg,{...bundle(),reports:f.reports.slice(1)},operator))).rejects.toMatchObject({code:'ADMISSION_REPORTS_INCOMPLETE'});
 const wrong=f.resign({...f.body,evidence_id:id('wrong'),variant_version_id:'missing.variant.1'});await expect(transaction(db.pool,c=>importAdmissionEvidence(c,f.cfg,{...bundle(),certificate:wrong},operator))).rejects.toMatchObject({code:'ADMISSION_VARIANT_MISMATCH'});
 const client=await db.pool.connect();try{await client.query('BEGIN');await client.query("UPDATE orders SET created_at=$2::timestamptz+interval '1 second' WHERE id=$1",[f.orders[0],f.body.window_end]);
  const narrowed=await admissionInventory(client,f.cfg,f.source.variant_id,f.source.version,f.body.window_start,f.body.window_end);
  expect(narrowed.summary.full_pack_runs).toBe(29);expect(()=>assertInventoryEligible(narrowed.summary)).toThrowError(expect.objectContaining({code:'ADMISSION_ORIGINAL_RUNS_INSUFFICIENT'}));
 }finally{await client.query('ROLLBACK');client.release();}
 expect(await count()).toBe(before);
});
it('derives an original UNKNOWN billing blocker and leaves reservations and raw records unchanged after rejection',async()=>{
 const client=await db.pool.connect();try{await client.query('BEGIN');const inference=(await client.query('SELECT id FROM inference_requests LIMIT 1')).rows[0];
  await client.query("UPDATE inference_requests SET state='UNKNOWN',actual_micro=NULL WHERE id=$1",[inference.id]);
  const report=await admissionInventory(client,f.cfg,f.source.variant_id,f.source.version,f.body.window_start,f.body.window_end);
  expect(report.summary.blockers.some(b=>b.code==='INFERENCE_COST_UNRESOLVED')).toBe(true);expect(()=>assertInventoryEligible(report.summary)).toThrow();
  await expect(importAdmissionEvidence(client,f.cfg,bundle(),operator)).rejects.toMatchObject({code:'ADMISSION_ORIGINALS_CHANGED'});
  expect((await client.query('SELECT state,actual_micro FROM inference_requests WHERE id=$1',[inference.id])).rows[0]).toEqual({state:'UNKNOWN',actual_micro:null});
 }finally{await client.query('ROLLBACK');client.release();}
});
it('refuses changed model rate/source binding and a correctly signed expired certificate, without enabling payments or sale',async()=>{
 const client=await db.pool.connect();try{await client.query('BEGIN');await client.query("UPDATE provider_model_versions SET data=jsonb_set(data,'{rate_snapshot_id}','\"changed-rate\"')");
  await expect(verifyImportedAdmission(client,f.cfg,f.body.evidence_id,f.versionId,false)).rejects.toThrow();
 }finally{await client.query('ROLLBACK');client.release();}
 const expired=f.resign({...f.body,evidence_id:id('expired'),expires_at:new Date(Date.now()-1).toISOString()});
 await expect(transaction(db.pool,c=>importAdmissionEvidence(c,f.cfg,{...bundle(),certificate:expired},operator))).rejects.toMatchObject({code:'ADMISSION_CERTIFICATE_TIME'});
 expect(f.cfg.paymentsEnabled).toBe(false);expect((await db.pool.query('SELECT sale_enabled FROM execution_variants WHERE id=$1',[f.versionId])).rows[0].sale_enabled).toBe(false);
});

it('allows authenticated management admission without enabling sales then refuses the exact same idempotent action after revocation',async()=>{
 const response=await admission();expect(response.statusCode,response.body).toBe(200);expect((await db.pool.query('SELECT admission_state,sale_enabled FROM execution_variants WHERE id=$1',[f.versionId])).rows[0]).toEqual({admission_state:'ADMITTED',sale_enabled:false});
 await transaction(db.pool,c=>revokeAdmissionEvidence(c,f.body.evidence_id,'synthetic-revoker','synthetic withdrawal control'));expect((await admission()).statusCode).toBe(422);
 await expect(transaction(db.pool,c=>importAdmissionEvidence(c,f.cfg,bundle(),operator))).rejects.toMatchObject({code:'ADMISSION_AUTHENTICATED_EVIDENCE_REQUIRED'});
 await expect(db.pool.query('DELETE FROM admission_evidence_revocations WHERE evidence_id=$1',[f.body.evidence_id])).rejects.toThrow('immutable');
});
