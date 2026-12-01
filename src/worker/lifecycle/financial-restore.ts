import type pg from 'pg';
import type {Config} from '../../api/config.js';
import type {Db} from '../../api/db/pool.js';
import {transaction} from '../../api/db/pool.js';
import {DeletionJournal,financialFlagsOff,type FinancialRestoreMarker} from '../../api/privacy/journal.js';
import {readFinancialJson,verifyFinancialCertificate,exactFinancial} from '../../api/privacy/financial-proof.js';
import {hash,id} from '../../api/lib/crypto.js';
import {requireThat} from '../../api/lib/errors.js';
import {financialAudit,type FinancialAudit} from './financial-audit.js';
function stopped(cfg:Config){requireThat(financialFlagsOff(cfg),'FINANCIAL_RECOVERY_FLAGS_ON','恢复核验期间必须关闭全部购买、发布和制作开关',503);}
async function originalState(db:Db,journal:DeletionJournal,head:string,marker:FinancialRestoreMarker){
 await journal.assertPrivacyReady(db);
 const state=(await db.query<{initialized:boolean;head_sha256:string;sequence:string;financial_recovery_required:boolean;financial_recovery_id:string|null;financial_completion_id:string|null}>(
  'SELECT * FROM privacy_journal_state WHERE source_id=$1 FOR UPDATE',[journal.sourceId])).rows[0];
 const snapshot=await journal.snapshot(head);
 requireThat(state?.initialized&&state.head_sha256===snapshot.sha256&&Number(state.sequence)===snapshot.head.sequence
  &&marker.anchor.privacy_head_sha256===head&&state.financial_recovery_id===marker.anchor.recovery_id,
  'FINANCIAL_PRIVACY_REPLAY_PENDING','必须先完成本恢复批次的删除日志重放和媒体清理',503);
 for(const entry of snapshot.entries){const receipt=(await db.query<{entry_sha256:string;replay_request_id:string|null}>(
  'SELECT entry_sha256,replay_request_id FROM privacy_replay_receipts WHERE source_id=$1 AND sequence=$2',[journal.sourceId,entry.sequence])).rows[0];
  requireThat(receipt?.entry_sha256===hash(entry),'FINANCIAL_PRIVACY_REPLAY_PENDING','原删除重放回执不完整',503);
  if(receipt.replay_request_id){const deletion=(await db.query<{private:{controlled_media?:{database?:{state:string;remaining_rows:number};object_states?:Record<string,number>}}}>(
   'SELECT private FROM privacy_deletions WHERE id=$1',[receipt.replay_request_id])).rows[0]?.private.controlled_media;
   requireThat(deletion?.database?.state==='REDACTED'&&deletion.database.remaining_rows===0&&deletion.object_states
    &&Object.entries(deletion.object_states).every(([s,n])=>s==='DELETED'||n===0),'FINANCIAL_PRIVACY_REPLAY_PENDING','恢复后私有资料未完成精确回收',503);}
 }
 return state;
}
async function locks(db:Db,source:string){await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['privacy-journal:'+source]);}
export async function beginFinancialRecovery(pool:pg.Pool,cfg:Config,head:string,recoveryId:string,backupSha256:string,backupAt:string){
 stopped(cfg);const journal=new DeletionJournal(cfg);
 // File first: an interruption before the DB update remains admission-blocking.
 const marker=await journal.beginFinancialRestore(head,recoveryId,backupSha256,backupAt);
 await journal.blockRestore(head);
 await transaction(pool,async db=>{await locks(db,journal.sourceId);
  requireThat((await db.query('SELECT source_id FROM privacy_journal_state WHERE source_id=$1 FOR UPDATE',[journal.sourceId])).rowCount===1,
   'FINANCIAL_STATE_MISSING','必须保留原日志来源状态',503);
  requireThat((await db.query('SELECT id FROM financial_recovery_completions WHERE source_id=$1 AND recovery_id=$2',[journal.sourceId,recoveryId])).rowCount===0,
   'FINANCIAL_RECOVERY_REUSED','恢复编号已有完成记录，不得复用',409);
  await db.query('UPDATE privacy_journal_state SET initialized=false,financial_recovery_required=true,financial_recovery_id=$2,financial_completion_id=NULL,updated_at=now() WHERE source_id=$1',[journal.sourceId,recoveryId]);
 });
 return {anchor:marker.anchor,anchor_sha256:marker.anchor_sha256,financial_recovery_required:true};
}
export interface FinancialRecoveryInspection {anchor:FinancialRestoreMarker['anchor'];anchor_sha256:string;audit:FinancialAudit;requires_external_reconciliation:true;requires_independent_approval:true}
export async function inspectFinancialRecovery(pool:pg.Pool,cfg:Config,head:string):Promise<FinancialRecoveryInspection>{
 stopped(cfg);const journal=new DeletionJournal(cfg),marker=await journal.financialRestore();
 requireThat(marker&&!marker.completion_id,'FINANCIAL_ANCHOR_REQUIRED','先建立当前独立财务恢复批次',503);
 return transaction(pool,async db=>{await locks(db,journal.sourceId);await originalState(db,journal,head,marker);const audit=await financialAudit(db);
  requireThat((await journal.financialRestore())?.anchor_sha256===marker.anchor_sha256,'FINANCIAL_ANCHOR_CHANGED','检查期间恢复批次已变化',503);
  return {anchor:marker.anchor,anchor_sha256:marker.anchor_sha256,audit,requires_external_reconciliation:true,requires_independent_approval:true};
 });
}
function externalManifest(raw:unknown,marker:FinancialRestoreMarker,inventory:string,accounts:FinancialAudit['local_account_counts'],body:{cutoff_at:string;external_manifest_sha256:string}){
 exactFinancial(raw,['version','source_id','recovery_id','backup_sha256','backup_at','inventory_sha256','from_at','cutoff_at','account_scopes','unresolved_count','missing_count','delta_count']);
 requireThat(raw.version==='YPCC-FINANCIAL-EXTERNAL-1'&&raw.source_id===marker.anchor.source_id&&raw.recovery_id===marker.anchor.recovery_id
  &&raw.backup_sha256===marker.anchor.backup_sha256&&raw.backup_at===marker.anchor.backup_at&&raw.inventory_sha256===inventory
  &&raw.from_at===marker.anchor.backup_at&&raw.cutoff_at===body.cutoff_at&&raw.unresolved_count===0&&raw.missing_count===0&&raw.delta_count===0
  &&Array.isArray(raw.account_scopes)&&raw.account_scopes.length===3,'FINANCIAL_EXTERNAL_COVERAGE_INVALID','独立原请求核验范围或差异未收口',503);
 const kinds=new Set<string>();for(const scope of raw.account_scopes){exactFinancial(scope,['kind','account_count','accounts_sha256','original_requests_sha256','statements_sha256']);
  requireThat(typeof scope.kind==='string'&&['PAYMENT','REFUND','MODEL'].includes(scope.kind)&&!kinds.has(scope.kind)
   &&Number.isSafeInteger(scope.account_count)&&Number(scope.account_count)>=0&&Number(scope.account_count)<=100000&&Number(scope.account_count)>=accounts[scope.kind as keyof typeof accounts]
   &&['accounts_sha256','original_requests_sha256','statements_sha256'].every(k=>typeof scope[k]==='string'&&/^[a-f0-9]{64}$/.test(scope[k] as string)&&scope[k]!=='0'.repeat(64)),
   'FINANCIAL_EXTERNAL_COVERAGE_INVALID','需完整支付、退款与模型账户原请求及账单核验摘要',503);kinds.add(scope.kind);}
}
export async function completeFinancialRecovery(pool:pg.Pool,cfg:Config,head:string,certificatePath:string,externalManifestPath:string):Promise<{completion_id:string;recovery_id:string;inventory_sha256:string;financial_recovery_required:false}>{
 stopped(cfg);const journal=new DeletionJournal(cfg),marker=await journal.financialRestore();requireThat(marker,'FINANCIAL_ANCHOR_REQUIRED','缺少独立恢复批次',503);
 const input=await readFinancialJson(cfg,certificatePath),external=await readFinancialJson(cfg,externalManifestPath,262144);
 const completed=await transaction(pool,async db=>{await locks(db,journal.sourceId);const state=await originalState(db,journal,head,marker);
  const prior=(await db.query<{id:string;anchor_sha256:string;inventory_sha256:string;certificate_sha256:string;trust_sha256:string;certificate:unknown;completed_at:Date}>(
   'SELECT * FROM financial_recovery_completions WHERE source_id=$1 AND recovery_id=$2',[journal.sourceId,marker.anchor.recovery_id])).rows[0];
  const audit=await financialAudit(db),inventory=audit.inventory_sha256;
  requireThat(audit.ready_for_external_verification,'FINANCIAL_AUDIT_BLOCKED','当前账本或原任务仍未核对，不能解除财务冻结',503);
  if(prior)requireThat(prior.inventory_sha256===inventory,'FINANCIAL_INVENTORY_CHANGED','完成记录提交后账本已变化，不能用旧证明补写解锁标记',503);
  const verified=await verifyFinancialCertificate(cfg,input.value,{source_id:journal.sourceId,recovery_id:marker.anchor.recovery_id,anchor_sha256:marker.anchor_sha256,
   backup_sha256:marker.anchor.backup_sha256,privacy_head_sha256:head,inventory_sha256:inventory,opened_at:marker.anchor.opened_at},prior?.completed_at.getTime());
  requireThat(verified.certificate.body.external_manifest_sha256===external.sha256,'FINANCIAL_EXTERNAL_CHANGED','独立账户核验文件与签名摘要不符',503);
  externalManifest(external.value,marker,inventory,audit.local_account_counts,verified.certificate.body);
  let completionId=prior?.id;
  if(prior){requireThat(prior.anchor_sha256===marker.anchor_sha256&&prior.certificate_sha256===verified.certificate_sha256&&prior.trust_sha256===verified.trust_sha256
    &&state.financial_completion_id===prior.id&&!state.financial_recovery_required,'FINANCIAL_COMPLETION_CONFLICT','旧完成证明不可更换或用于新一次恢复',503);}
  else{requireThat(state.financial_recovery_required&&!state.financial_completion_id,'FINANCIAL_RECOVERY_NOT_PENDING','当前没有待核验恢复批次',409);
   completionId=id('financial_completion');await db.query(`INSERT INTO financial_recovery_completions(id,source_id,recovery_id,anchor_sha256,inventory_sha256,certificate_sha256,trust_sha256,certificate,report)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[completionId,journal.sourceId,marker.anchor.recovery_id,marker.anchor_sha256,inventory,verified.certificate_sha256,
      verified.trust_sha256,verified.certificate,{...audit,external_manifest_sha256:external.sha256}]);
   await db.query('UPDATE privacy_journal_state SET financial_recovery_required=false,financial_completion_id=$2,updated_at=now() WHERE source_id=$1',[journal.sourceId,completionId]);}
  const latest=await journal.financialRestore();requireThat(latest?.anchor_sha256===marker.anchor_sha256,'FINANCIAL_ANCHOR_CHANGED','提交时独立恢复批次已变化',503);
  await journal.snapshot(head);return {completion_id:completionId!,recovery_id:marker.anchor.recovery_id,inventory_sha256:inventory,certificate_sha256:verified.certificate_sha256};
 });
 // DB commits first. If this independent durable write fails, readiness stays
 // blocked and retry verifies only this exact immutable completion/certificate.
 await transaction(pool,async db=>{await locks(db,journal.sourceId);const state=await originalState(db,journal,head,marker);
  const final=await financialAudit(db);
  requireThat(final.ready_for_external_verification&&final.inventory_sha256===completed.inventory_sha256
    &&state.financial_completion_id===completed.completion_id&&!state.financial_recovery_required,
    'FINANCIAL_INVENTORY_CHANGED','独立完成标记写入前原账本或批次已变化',503);
  // Keep row/table locks until the durable external marker has completed.
  await journal.completeFinancialRestore(marker.anchor_sha256,completed.completion_id,completed.certificate_sha256);
 });
 return {completion_id:completed.completion_id,recovery_id:completed.recovery_id,inventory_sha256:completed.inventory_sha256,financial_recovery_required:false};
}
