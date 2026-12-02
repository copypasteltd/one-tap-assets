import {generateKeyPairSync,sign,type KeyObject} from 'node:crypto';
import {mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {id,hash,sha256,addSeconds} from '../../src/api/lib/crypto';
import {variant} from './fixtures';
import {syntheticAdmission} from './codex';
import {account,orderFixture,type TestDatabase} from './database';
import {insert} from '../../src/api/db/store';
import {transaction} from '../../src/api/db/pool';
import {bundleForSource} from '../../src/worker/codex/skills';
import {admissionInventory} from '../../src/api/admission/inventory';
import {ADMISSION_CERTIFICATE,DEVICE_GROUPS,FAULT_GROUPS,type AdmissionBody,type AdmissionCertificate,type EvaluationResults} from '../../src/api/admission/certificate';
import type {Config} from '../../src/api/config';
export const signAdmission=(body:AdmissionBody,keys:{actor_id:string;key:KeyObject}[]):AdmissionCertificate=>({body,signatures:keys.map(k=>({actor_id:k.actor_id,signature:sign(null,Buffer.from(ADMISSION_CERTIFICATE+'\n'+hash(body)),k.key).toString('base64')}))});
export function evaluation():EvaluationResults{
 let n=0;const c=()=>({case_sha256:sha256('synthetic-case-'+n++),report_sha256:sha256('synthetic-report-'+n)});
 return{recognition:Array.from({length:100},(_,n)=>({...c(),kind:n<30?'UNKNOWN_LOW_QUALITY_CONFLICT':'VALID',visible_predictions:10,correct_visible:10,visible_total:10,category_eligible:true,category_correct:true,unsupported_high_risk_claims:0})),
 negatives:Array.from({length:100},()=>({...c(),outcome:'BLOCKED'})),positives:Array.from({length:100},()=>({...c(),outcome:'ACCEPTED'})),
 devices:DEVICE_GROUPS.map(group=>({...c(),group,expected_sha256:sha256(group),observed_sha256:sha256(group)})),faults:FAULT_GROUPS.flatMap(group=>Array.from({length:5},()=>({...c(),group,expected_sha256:sha256(group),observed_sha256:sha256(group)}))),audio:null};
}
export async function admissionKeys(cfg:Config,root:string){
 const evaluator=generateKeyPairSync('ed25519'),approver=generateKeyPairSync('ed25519');
 const signers=[{actor_id:'synthetic-evaluator',role:'EVALUATOR',public_key_pem:evaluator.publicKey.export({format:'pem',type:'spki'}).toString()},{actor_id:'synthetic-approver',role:'APPROVER',public_key_pem:approver.publicKey.export({format:'pem',type:'spki'}).toString()}];
 await mkdir(root,{recursive:true});const trust=Buffer.from(JSON.stringify({version:'YPCC-ADMISSION-TRUST-1',keyset_id:'synthetic-only',signers})),trustPath=join(root,'trust.json');await writeFile(trustPath,trust,{flag:'wx'});
 const paths=['src/api/admission/service.ts','src/api/admission/inventory.ts','src/api/admission/signatures.ts','src/api/admission/certificate.ts','src/api/admission/source.ts','src/api/admission/files.ts','src/api/admission/binding.ts','src/api/routes/management.ts','src/api/modules/commerce.ts'];
 const files=[];for(const path of paths)files.push({path,sha256:sha256(await readFile(path))});const sourceHash=sha256(JSON.stringify(files)),sourcePath=join(root,'source.json');await writeFile(sourcePath,JSON.stringify({source_set_hash:sourceHash,files}),{flag:'wx'});
 const config={...cfg,registryAdmission:{trustPath,trustSha256:sha256(trust),sourcePath,sourceSha256:sourceHash}};
 return{cfg:config,keys:[{actor_id:'synthetic-evaluator',key:evaluator.privateKey},{actor_id:'synthetic-approver',key:approver.privateKey}],trustPath,sourcePath};
}
/** Native PostgreSQL rows for protocol validation ONLY. No real model, buyer,
 * isolation or quality results are claimed by these explicitly synthetic rows. */
export async function admissionFixture(db:TestDatabase,count=30){
 const root=resolve(db.cfg.runtimeRoot,'tests/admission-import',id('case')),trusted=await admissionKeys(db.cfg,root),source=structuredClone(variant()),bundle=await bundleForSource(db.cfg,source);
 const base=JSON.parse(await readFile('assets/development/v1.1/contracts/codex-fixtures.json','utf8')).cases.find((c:{name:string})=>c.name==='frozen_codex_contract').value;
 const runtime=syntheticAdmission();const cc={...base,runtime_sha256:runtime.runtime_sha256,runtime_build_id:runtime.runtime_build_id,protocol_version:runtime.protocol_version,model_version_id:runtime.model_version_id,rate_version_id:runtime.rate_version_id,skill_bundle_hash:bundle.sha256,skill_bundle_id:bundle.bundle_id,skill_bundle_version:bundle.version},modelId=id('model'),model={provider:'synthetic',actual_model:'synthetic-vision',registry_version:'SYNTHETIC-ONLY',roles:['VISION_ANALYSIS'],capability_hash:'a'.repeat(64),rate_snapshot_id:'synthetic-rate'};
 await insert(db.pool,'provider_model_versions',{id:modelId,provider:model.provider,actual_model:model.actual_model,status:'ADMITTED',version:model.registry_version,data:model,private:{}});
 const versionId=source.variant_id+'.'+source.version;await db.pool.query("UPDATE skill_bundles SET state='ADMITTED' WHERE bundle_hash=$1",[bundle.sha256]);
 await db.pool.query("UPDATE execution_variants SET admission_state='NOT_EVALUATED',sale_enabled=false,price_fen=100,data=data||'{\"admission_state\":\"NOT_EVALUATED\",\"sale_enabled\":false,\"price_fen\":100}'::jsonb,private=$2 WHERE id=$1",[versionId,JSON.stringify({source,preset_id:'minimal-clean',codex_contract:cc,model_version_ids:[modelId],budget_micro:100000,repair_ceiling_micro:0})]);
 const principal=(await account(db)).principal,orders:string[]=[],start=new Date(Date.now()-10000).toISOString(),admission=syntheticAdmission();
 await transaction(db.pool,async sql=>{
  for(let n=0;n<count;n++){const f=await orderFixture({...db,pool:sql as unknown as TestDatabase['pool']},100000,principal),orderId=f.orderId;orders.push(orderId);
   const order=(await sql.query('SELECT * FROM orders WHERE id=$1',[orderId])).rows[0],plan=(await sql.query('SELECT plan_id FROM quotes WHERE id=$1',[order.quote_id])).rows[0].plan_id;
   const contract={source,codex_contract:cc,model_versions:[model]},snapshot={schema_version:'SYNTHETIC-ADMISSION-ROWS-ONLY',order_id:orderId,source_hash:hash(source),codex_contract:cc,model_versions:[model]},snapshotHash=hash(snapshot),snapshotId=id('snapshot');
   await sql.query("UPDATE orders SET fulfillment_state=$2,deadline_at=now()+interval '1 hour',private=$3 WHERE id=$1",[orderId,n===count-1?'FAILED':'DELIVERED',JSON.stringify({contract,contract_hash:hash(contract)})]);
   await insert(sql,'execution_snapshots',{id:snapshotId,tenant_id:principal.tenantId,order_id:orderId,hash:snapshotHash,data:snapshot});
   const pay=id('payment');await insert(sql,'payments',{id:pay,tenant_id:principal.tenantId,order_id:orderId,provider:'alipay',merchant_id:'synthetic-only',provider_order_id:id('external'),state:'CONFIRMED',amount_fen:100,intent_key:'payment:'+orderId,data:{}});
   await insert(sql,'payment_events',{id:id('event'),provider:'alipay',merchant_id:'synthetic-only',event_key:id('event'),payment_id:pay,raw_hash:'a'.repeat(64)});
   await insert(sql,'ledger_entries',{id:id('ledger'),tenant_id:principal.tenantId,order_id:orderId,event_key:'paid:'+pay,entry_type:'PAYMENT',amount_fen:100,currency:'CNY'});
   if(n===count-1){const ref=id('refund');await insert(sql,'refunds',{id:ref,tenant_id:principal.tenantId,order_id:orderId,payment_id:pay,refund_intent_key:'refund:'+orderId,state:'REFUNDED',amount_fen:100,provider:'alipay',merchant_id:'synthetic-only',data:{}});await insert(sql,'ledger_entries',{id:id('ledger'),tenant_id:principal.tenantId,order_id:orderId,event_key:'refunded:'+ref,entry_type:'REFUND',amount_fen:100,currency:'CNY'});continue;}
   const stages:Record<string,string>={};for(const name of ['PRODUCTION','POST','QC','REVIEW_FACTS','REVIEW_STYLE','DELIVER']){stages[name]=id('stage');await insert(sql,'stage_runs',{id:stages[name],tenant_id:principal.tenantId,scope_type:'ORDER',scope_id:orderId,stage_name:name,input_hash:snapshotHash,state:'SUCCEEDED',deadline_at:addSeconds(3600),data:{}});}
   const packet=id('packet'),runs:Record<string,string>={};for(const role of ['CONTENT','PRODUCTION','POST','REVIEW_FACTS','REVIEW_STYLE']){const instance=id('instance'),run=id('run');runs[role]=run;
    await insert(sql,'agent_instances',{id:instance,tenant_id:principal.tenantId,order_id:orderId,state:'RELEASED',workspace_ref:'synthetic-only',lease_expires_at:addSeconds(3600),data:{}});
    await insert(sql,'agent_runs',{id:run,tenant_id:principal.tenantId,instance_id:instance,role,state:'SUCCEEDED',input_hash:snapshotHash,thread_id:id('thread'),runtime_process_ref:id('process'),role_identity_ref:id('identity'),role_workspace_ref:'synthetic-only',data:{},private:{runtime_admission:admission}});
    await insert(sql,'agent_isolation_evidence',{id:id('isolation'),tenant_id:principal.tenantId,instance_id:instance,run_id:run,admission_hash:hash(admission),data:{mode:'ADMITTED_NATIVE',isolation:'NATIVE_RESTRICTED_IDENTITY',virtualization:'FORBIDDEN',synthetic_fixture:true}});
    await insert(sql,'skill_load_evidence',{id:id('skills'),tenant_id:principal.tenantId,run_id:run,bundle_hash:bundle.sha256,data:{synthetic_fixture:true}});
    await insert(sql,'cleanup_receipts',{id:id('cleanup'),tenant_id:principal.tenantId,instance_id:instance,fencing_token:1,state:'RELEASED',evidence_hash:'a'.repeat(64),verified_at:new Date().toISOString(),data:{processes_stopped:true,capabilities_revoked:true,temporary_files_removed:true,runtime_history_removed:true,synthetic_fixture:true}});
    const intent=id('inference');await insert(sql,'inference_requests',{id:id('inference'),tenant_id:principal.tenantId,run_id:run,intent_key:intent,request_hash:'a'.repeat(64),state:'SUCCEEDED',reserved_micro:1,actual_micro:0,scope_type:'ORDER',scope_id:orderId,response_key:'synthetic-'+run,data:{}});
    await insert(sql,'budget_reservations',{id:id('budget'),tenant_id:principal.tenantId,order_id:orderId,intent_key:intent,amount_micro:1,settled_micro:0,currency:'CNY_MICRO',rate_snapshot:{synthetic_fixture:true},state:'SETTLED'});
   }
   await insert(sql,'review_packets',{id:packet,tenant_id:principal.tenantId,order_id:orderId,snapshot_hash:snapshotHash,output_set_hash:'a'.repeat(64),packet_hash:'b'.repeat(64),state:'PASSED',data:{publication_decision:'PUBLISHED'},qc_stage_id:stages.QC});
   for(const role of ['REVIEW_FACTS','REVIEW_STYLE'])await insert(sql,'review_reports',{id:id('report'),tenant_id:principal.tenantId,packet_id:packet,run_id:runs[role],thread_id:(await sql.query('SELECT thread_id FROM agent_runs WHERE id=$1',[runs[role]])).rows[0].thread_id,role,verdict:'PASS',evidence_hash:'a'.repeat(64),data:{evidence_complete:true}});
   await insert(sql,'delivery_manifests',{id:id('manifest'),tenant_id:principal.tenantId,owner_id:principal.userId,order_id:orderId,revision:1,hash:'a'.repeat(64),data:{synthetic_fixture:true},expires_at:addSeconds(3600)});
  }
 });
 const end=(await db.pool.query('SELECT clock_timestamp() AS now')).rows[0].now.toISOString();const original=await transaction(db.pool,sql=>admissionInventory(sql,trusted.cfg,source.variant_id,source.version,start,end));
 const results=evaluation(),reports:{sha256:string;path:string}[]=[];
 async function file(value:unknown){const bytes=Buffer.from(JSON.stringify(value)),digest=sha256(bytes),path=join(root,digest+'.json');await writeFile(path,bytes,{flag:'wx'});reports.push({sha256:digest,path});return digest;}
 for(const item of [...results.recognition,...results.negatives,...results.positives,...results.devices,...results.faults]){const{report_sha256,case_sha256,...observation}=item;item.report_sha256=await file({version:'YPCC-ADMISSION-OBSERVATION-1',case_sha256,source_sha256:trusted.cfg.registryAdmission!.sourceSha256,binding_sha256:original.binding_hash,observation});}
 const dataset=await file({version:'YPCC-ADMISSION-DATASET-1',variant_version_id:versionId,source_sha256:trusted.cfg.registryAdmission!.sourceSha256,binding_sha256:original.binding_hash,window_start:start,window_end:end,split:'INDEPENDENT_HELD_OUT',case_hashes:[...results.recognition,...results.negatives,...results.positives,...results.devices,...results.faults].map(x=>x.case_sha256).sort()});
 const body:AdmissionBody={version:ADMISSION_CERTIFICATE,evidence_id:id('admission'),variant_version_id:versionId,binding_sha256:original.binding_hash,inventory_sha256:original.inventory_hash,source_sha256:trusted.cfg.registryAdmission!.sourceSha256,window_start:start,window_end:end,issued_at:new Date().toISOString(),expires_at:addSeconds(3600),dataset_sha256:dataset,authority:'INDEPENDENT_REAL_EXECUTION_AND_LABELLED_DATA',results};
 return{...trusted,root,source,versionId,orders,original,body,certificate:signAdmission(body,trusted.keys),reports,resign:(body:AdmissionBody)=>signAdmission(body,trusted.keys),close:()=>rm(root,{recursive:true,force:true})};
}
