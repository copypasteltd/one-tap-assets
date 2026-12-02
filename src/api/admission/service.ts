import type {Db} from '../db/pool.js';
import type {Config} from '../config.js';
import {hash,id,sha256} from '../lib/crypto.js';
import {audit} from '../db/store.js';
import {admissionRequire,exactAdmission,readAdmissionJson,readAdmissionBytes} from './files.js';
import {verifyAdmissionSignatures} from './signatures.js';
import {summarizeEvaluation,externalReportHashes,type AdmissionCertificate} from './certificate.js';
import {admissionInventory,assertInventoryEligible} from './inventory.js';
import {admissionBinding} from './binding.js';
export interface AdmissionPackage{certificate:AdmissionCertificate;reports:{sha256:string;path:string}[]}
function actor(value:string){admissionRequire(typeof value==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(value),'ADMISSION_OPERATOR_INVALID');}
function summary(cert:AdmissionCertificate,original:Awaited<ReturnType<typeof admissionInventory>>){assertInventoryEligible(original.summary);return{...original.summary,...summarizeEvaluation(cert.body.results,original.row.data.speech_mode==='NATIVE_ZH'),signed_verified:true};}
async function verifyPackageFiles(cfg:Config,bundle:AdmissionPackage){
 const expected=[...new Set([bundle.certificate.body.dataset_sha256,...externalReportHashes(bundle.certificate.body.results)])].sort();
 admissionRequire(Array.isArray(bundle.reports)&&bundle.reports.length===expected.length&&new Set(bundle.reports.map(r=>r.sha256)).size===expected.length,'ADMISSION_REPORTS_INCOMPLETE');
 const bodies=new Map<string,Buffer>();let total=0;for(const report of bundle.reports){exactAdmission(report,['sha256','path']);admissionRequire(typeof report.path==='string'&&report.path.length<=1024&&expected.includes(report.sha256),'ADMISSION_REPORTS_INCOMPLETE');
  const bytes=await readAdmissionBytes(cfg,report.path,2097152);total+=bytes.length;admissionRequire(total<=32000000&&sha256(bytes)===report.sha256,'ADMISSION_REPORT_CHANGED');bodies.set(report.sha256,bytes);
 }
 const b=bundle.certificate.body,dataset=JSON.parse(bodies.get(b.dataset_sha256)!.toString('utf8'));
 exactAdmission(dataset,['version','variant_version_id','source_sha256','binding_sha256','window_start','window_end','split','case_hashes']);
 const cases=[...b.results.recognition,...b.results.negatives,...b.results.positives,...b.results.devices,...b.results.faults];
 admissionRequire(dataset.version==='YPCC-ADMISSION-DATASET-1'&&dataset.variant_version_id===b.variant_version_id&&dataset.source_sha256===b.source_sha256&&dataset.binding_sha256===b.binding_sha256&&dataset.window_start===b.window_start&&dataset.window_end===b.window_end&&dataset.split==='INDEPENDENT_HELD_OUT'&&hash(dataset.case_hashes)===hash(cases.map(c=>c.case_sha256).sort()),'ADMISSION_DATASET_MISMATCH');
 for(const entry of cases){const report=JSON.parse(bodies.get(entry.report_sha256)!.toString('utf8'));const{report_sha256,case_sha256,...observation}=entry;
  exactAdmission(report,['version','case_sha256','source_sha256','binding_sha256','observation']);
  admissionRequire(report.version==='YPCC-ADMISSION-OBSERVATION-1'&&report.case_sha256===case_sha256&&report.source_sha256===b.source_sha256&&report.binding_sha256===b.binding_sha256&&hash(report.observation)===hash(observation),'ADMISSION_OBSERVATION_MISMATCH');
 }
 if(b.results.audio){const{report_sha256,thresholds_sha256,...observation}=b.results.audio;
  const report=JSON.parse(bodies.get(report_sha256)!.toString('utf8')),thresholds=JSON.parse(bodies.get(thresholds_sha256)!.toString('utf8'));
  exactAdmission(report,['version','source_sha256','binding_sha256','thresholds_sha256','observation']);
  admissionRequire(report.version==='YPCC-ADMISSION-AUDIO-1'&&report.source_sha256===b.source_sha256&&report.binding_sha256===b.binding_sha256&&report.thresholds_sha256===thresholds_sha256&&hash(report.observation)===hash(observation),'ADMISSION_AUDIO_REPORT_MISMATCH');
  exactAdmission(thresholds,['version','language','source_sha256','binding_sha256','calibration_dataset_sha256','noncritical_error_percent_max','key_fact_errors_max','lip_sync_failures_max','masked_or_broken_speech_max']);
  admissionRequire(thresholds.version==='YPCC-ADMISSION-AUDIO-THRESHOLDS-1'&&thresholds.language==='zh-CN'&&thresholds.source_sha256===b.source_sha256&&thresholds.binding_sha256===b.binding_sha256&&typeof thresholds.calibration_dataset_sha256==='string'&&/^[a-f0-9]{64}$/.test(thresholds.calibration_dataset_sha256)&&thresholds.noncritical_error_percent_max===5&&thresholds.key_fact_errors_max===0&&thresholds.lip_sync_failures_max===0&&thresholds.masked_or_broken_speech_max===0,'ADMISSION_AUDIO_THRESHOLDS_INVALID');
 }
}

/** Caller owns transaction and independent OS/operator authorization. No signing
 * port, mutation of original runs, model admission, sale or payment activation. */
export async function importAdmissionEvidence(db:Db,cfg:Config,raw:unknown,operator:string,trace=id('trace')){
 actor(operator);exactAdmission(raw,['certificate','reports']);const bundle=raw as unknown as AdmissionPackage;
 const verified=await verifyAdmissionSignatures(cfg,bundle.certificate,operator),b=verified.certificate.body;
 const target=(await db.query<{variant_id:string;version:string}>('SELECT variant_id,version FROM execution_variants WHERE id=$1',[b.variant_version_id])).rows[0];admissionRequire(target,'ADMISSION_VARIANT_MISMATCH');
 const original=await admissionInventory(db,cfg,target.variant_id,target.version,b.window_start,b.window_end);
 admissionRequire(original.binding_hash===b.binding_sha256&&original.inventory_hash===b.inventory_sha256,'ADMISSION_ORIGINALS_CHANGED');
 const evaluated=summary(verified.certificate,original);await verifyPackageFiles(cfg,bundle);
 const prior=(await db.query<{evidence_hash:string}>('SELECT evidence_hash FROM admission_evidence_imports WHERE id=$1',[b.evidence_id])).rows[0];
 if(prior){admissionRequire(prior.evidence_hash===verified.evidence_hash,'ADMISSION_IMPORT_CONFLICT');await verifyImportedAdmission(db,cfg,b.evidence_id,b.variant_version_id,false);return{evidence_id:b.evidence_id,evidence_sha256:verified.evidence_hash,imported:false,sale_enabled:false};}
 admissionRequire(!(await db.query('SELECT id FROM admission_evidence WHERE id=$1',[b.evidence_id])).rowCount,'ADMISSION_IMPORT_CONFLICT');
 await db.query('INSERT INTO admission_evidence(id,variant_version_id,kind,evidence_hash,passed,data) VALUES($1,$2,$3,$4,true,$5)',[b.evidence_id,b.variant_version_id,'FULL_ADMISSION_SET',verified.evidence_hash,JSON.stringify(evaluated)]);
 await db.query('INSERT INTO admission_evidence_imports(id,variant_version_id,evidence_hash,binding_hash,inventory_hash,trust_hash,certificate,inventory,summary,report_manifest,imported_by,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
  [b.evidence_id,b.variant_version_id,verified.evidence_hash,original.binding_hash,original.inventory_hash,verified.trust_hash,JSON.stringify(verified.certificate),JSON.stringify(original.inventory),JSON.stringify(evaluated),JSON.stringify(bundle.reports),operator,b.expires_at]);
 await audit(db,null,operator,'ADMISSION_EVIDENCE_IMPORT',b.evidence_id,{evidence_sha256:verified.evidence_hash,binding_sha256:b.binding_sha256,inventory_sha256:b.inventory_sha256,sale_enabled:false},trace);
 return{evidence_id:b.evidence_id,evidence_sha256:verified.evidence_hash,imported:true,sale_enabled:false};
}
export async function verifyImportedAdmission(db:Db,cfg:Config,evidenceId:unknown,variantVersionId:string,recheckOriginals=true){
 admissionRequire(typeof evidenceId==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(evidenceId),'ADMISSION_AUTHENTICATED_EVIDENCE_REQUIRED');
 await db.query("SET LOCAL lock_timeout='5s'");
 await db.query('SELECT id FROM execution_variants WHERE id=$1 FOR UPDATE',[variantVersionId]);
 const imported=(await db.query<{variant_version_id:string;evidence_hash:string;binding_hash:string;inventory_hash:string;trust_hash:string;certificate:AdmissionCertificate;inventory:Awaited<ReturnType<typeof admissionInventory>>['inventory'];summary:unknown;report_manifest:AdmissionPackage['reports'];imported_by:string;expires_at:Date}>(
  'SELECT * FROM admission_evidence_imports WHERE id=$1 FOR SHARE',[evidenceId])).rows[0];
 admissionRequire(imported&&imported.variant_version_id===variantVersionId&&!(await db.query('SELECT evidence_id FROM admission_evidence_revocations WHERE evidence_id=$1',[evidenceId])).rowCount,'ADMISSION_AUTHENTICATED_EVIDENCE_REQUIRED');
 const proof=await verifyAdmissionSignatures(cfg,imported.certificate,imported.imported_by),b=proof.certificate.body;
 admissionRequire(proof.evidence_hash===imported.evidence_hash&&proof.trust_hash===imported.trust_hash&&b.evidence_id===evidenceId&&b.variant_version_id===variantVersionId&&imported.expires_at.getTime()>Date.now(),'ADMISSION_IMPORT_CHANGED');
 await verifyPackageFiles(cfg,{certificate:proof.certificate,reports:imported.report_manifest});
 const target=(await db.query<{variant_id:string;version:string}>('SELECT variant_id,version FROM execution_variants WHERE id=$1',[variantVersionId])).rows[0];admissionRequire(target,'ADMISSION_VARIANT_MISMATCH');
 admissionRequire(hash(imported.inventory)===b.inventory_sha256&&imported.inventory.binding_sha256===b.binding_sha256&&imported.inventory.variant_version_id===variantVersionId&&imported.inventory.window_start===b.window_start&&imported.inventory.window_end===b.window_end,'ADMISSION_IMPORT_CHANGED');
 assertInventoryEligible(imported.inventory.summary);
 let expected:unknown;
 if(recheckOriginals){const current=await admissionInventory(db,cfg,target.variant_id,target.version,b.window_start,b.window_end);admissionRequire(current.binding_hash===b.binding_sha256&&current.inventory_hash===b.inventory_sha256,'ADMISSION_ORIGINALS_CHANGED');expected=summary(proof.certificate,current);}
 else{const current=await admissionBinding(db,cfg,target.variant_id,target.version);admissionRequire(current.binding_hash===b.binding_sha256,'ADMISSION_CONFIGURATION_CHANGED');expected={...imported.inventory.summary,...summarizeEvaluation(b.results,current.row.data.speech_mode==='NATIVE_ZH'),signed_verified:true};}
 admissionRequire(imported.binding_hash===b.binding_sha256&&imported.inventory_hash===b.inventory_sha256&&hash(expected)===hash(imported.summary),'ADMISSION_IMPORT_CHANGED');
 const row=(await db.query<{variant_version_id:string;kind:string;evidence_hash:string;passed:boolean;data:unknown}>('SELECT * FROM admission_evidence WHERE id=$1 FOR SHARE',[evidenceId])).rows[0];
 admissionRequire(row?.variant_version_id===variantVersionId&&row.kind==='FULL_ADMISSION_SET'&&row.evidence_hash===proof.evidence_hash&&row.passed&&hash(row.data)===hash(expected),'ADMISSION_IMPORT_CHANGED');return imported;
}
export async function revokeAdmissionEvidence(db:Db,evidenceId:string,operator:string,reason:string,trace=id('trace')){
 actor(operator);admissionRequire(typeof reason==='string'&&reason.trim().length>=4&&reason.length<=1000,'ADMISSION_REVOCATION_INVALID');
 const observed=(await db.query<{variant_version_id:string}>('SELECT variant_version_id FROM admission_evidence_imports WHERE id=$1',[evidenceId])).rows[0];admissionRequire(observed,'ADMISSION_IMPORT_NOT_FOUND');
 await db.query('SELECT id FROM execution_variants WHERE id=$1 FOR UPDATE',[observed.variant_version_id]);
 const result=await db.query('INSERT INTO admission_evidence_revocations(evidence_id,actor,reason_hash) VALUES($1,$2,$3) ON CONFLICT(evidence_id) DO NOTHING',[evidenceId,operator,hash(reason)]);
 await db.query("UPDATE execution_variants SET sale_enabled=false,data=jsonb_set(data,'{sale_enabled}','false'),revision=revision+1 WHERE id=$1 AND private->>'evidence_set_id'=$2 AND sale_enabled",[observed.variant_version_id,evidenceId]);
 if(result.rowCount)await audit(db,null,operator,'ADMISSION_EVIDENCE_REVOKE',evidenceId,{reason_sha256:hash(reason),sale_enabled:false},trace);return{evidence_id:evidenceId,revoked:true,sale_enabled:false};
}
export async function readAdmissionPackage(cfg:Config,path:string){return(await readAdmissionJson(cfg,path,2097152)).value;}
