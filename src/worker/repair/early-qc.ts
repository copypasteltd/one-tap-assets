import type pg from 'pg';
import type {Db} from '../../api/db/pool.js';
import {transaction} from '../../api/db/pool.js';
import {hash,sha256} from '../../api/lib/crypto.js';
import {requireThat} from '../../api/lib/errors.js';
import type {ExecutionContext} from '../compiler/order-context.js';
import {receiptFromArtifacts,type MediaReceipt,type MediaOperation} from '../media/artifacts.js';
import {TechnicalMediaDefect} from '../media/technical-defect.js';
import {assertLease,type StageLease} from '../queue/leases.js';
import type {DTO} from '../../shared/contracts/types.js';
import type {ObjectStorage} from '../../api/storage/storage.js';
import {plusRenderBinding} from '../../shared/domain/plus-render.js';
import {plusVideoBinding} from '../../shared/domain/plus-video.js';
export interface EarlyQcProof {
 version:'YPCC-EARLY-QC-1';kind:'TECHNICAL_QC';order_id:string;snapshot_hash:string;stage_id:string;fencing_token:string;
 production_id:string;production_hash:string;post_id:string;post_hash:string;
 phase:'PRODUCTION'|'POST';artifact_id:string;artifact_sha256:string;code:'MEDIA_CONTRACT_FAILED'|'MEDIA_COPY_MISMATCH';
 target_slot_ids:string[];outputs:{phase:string;slot_id:string;artifact_id:string;sha256:string}[];
 findings:DTO<'ReviewReport'>['findings'];
}
export function earlyQcRoute(context:ExecutionContext):boolean{return context.snapshot.engine==='PHOTO_LAYOUT'&&context.snapshot.audio_policy.speech_mode==='NONE'
 &&!context.snapshot.audio_policy.music_license_ids.length&&!plusRenderBinding(context.contract.source)&&!plusVideoBinding(context.contract.source);}
export function earlyQcProof(context:ExecutionContext,lease:StageLease,production:MediaReceipt,post:MediaReceipt,error:TechnicalMediaDefect):EarlyQcProof {
 requireThat(earlyQcRoute(context)&&!context.repair&&lease.attempt===1&&lease.stage_name==='QC'&&lease.scope_type==='ORDER'
  &&lease.scope_id===context.orderId&&lease.tenant_id===context.tenantId&&lease.input_hash===context.snapshotHash
  &&production.phase==='PRODUCTION'&&post.phase==='POST'&&production.snapshot_hash===context.snapshotHash&&post.snapshot_hash===context.snapshotHash
  &&['PRODUCTION','POST'].includes(error.phase)
  &&['MEDIA_CONTRACT_FAILED','MEDIA_COPY_MISMATCH'].includes(error.code),'EARLY_QC_NOT_REPAIRABLE','当前缺陷不属于原单可修复技术检查',409);
 const source=(error.phase==='PRODUCTION'?production:post).artifacts.find(a=>a.id===error.artifactId&&a.slot_id===error.slotId);
 requireThat(source&&source.spec.phase===error.phase&&context.snapshot.outputs.some(s=>s.slot_id===error.slotId)
  &&(error.code==='MEDIA_COPY_MISMATCH'?source.spec.kind==='copy':source.spec.kind!=='copy'),'EARLY_QC_SOURCE_INVALID','技术缺陷无法定位原素材',409);
 return {version:'YPCC-EARLY-QC-1',kind:'TECHNICAL_QC',order_id:context.orderId,snapshot_hash:context.snapshotHash,stage_id:lease.id,
  fencing_token:lease.fencing_token,production_id:production.operation_id,production_hash:hash(production),post_id:post.operation_id,post_hash:hash(post),
  phase:error.phase,artifact_id:source.id,artifact_sha256:source.sha256,code:error.code as EarlyQcProof['code'],target_slot_ids:[source.slot_id],
  outputs:[production,post].flatMap(r=>r.artifacts.map(a=>({phase:r.phase,slot_id:a.slot_id,artifact_id:a.id,sha256:a.sha256}))),
  findings:[{category:'SPEC',severity:'BLOCKER',evidence_ids:[source.id],time_ms:null,detail:`原${error.phase}素材${source.slot_id}技术检查失败：${error.code}。仅限重建该槽位的技术文件，不授予新商品、规格、预算或交付权限。`}]};
}
/** Frozen in the already privacy-governed stage private payload, never public findings or a review PASS. */
export async function recordEarlyQcDefect(pool:pg.Pool,store:ObjectStorage,context:ExecutionContext,lease:StageLease,production:MediaReceipt,post:MediaReceipt,error:TechnicalMediaDefect):Promise<void>{
 const proof=earlyQcProof(context,lease,production,post,error);
 await transaction(pool,async db=>{await assertLease(db,lease);
  const source=await readProofMaterial(db,context,proof);const bytes=await store.get(source.object_key,source.spec.kind==='video'?512_000_000:30_000_000);
  requireThat(sha256(bytes)===proof.artifact_sha256,'EARLY_QC_SOURCE_CHANGED','技术缺陷原字节已变化，不能重制掩盖',503);
  const row=(await db.query<{private:{early_qc_defect?:{hash:string;proof:EarlyQcProof}}}>('SELECT private FROM stage_runs WHERE tenant_id=$1 AND id=$2',[lease.tenant_id,lease.id])).rows[0]!;
  if(row.private.early_qc_defect){const old=row.private.early_qc_defect;
    requireThat(/^[0-9]{1,20}$/.test(old.proof.fencing_token)&&BigInt(old.proof.fencing_token)<=BigInt(lease.fencing_token)
      &&old.hash===hash({...proof,fencing_token:old.proof.fencing_token}),'EARLY_QC_SOURCE_CHANGED','原技术失败证据不可改写',409);return;}
  await db.query(`UPDATE stage_runs SET private=private||jsonb_build_object('early_qc_defect',$3::jsonb) WHERE tenant_id=$1 AND id=$2`,[lease.tenant_id,lease.id,JSON.stringify({hash:hash(proof),proof})]);
 });
}
export async function verifyEarlyQcBytes(db:Db,store:ObjectStorage,context:ExecutionContext,proof:EarlyQcProof):Promise<void>{
 await readProofMaterial(db,context,proof);
 const rows=(await db.query<{object_key:string;sha256:string;spec_json:{kind:string}}>(`SELECT object_key,sha256,spec_json FROM artifacts
  WHERE tenant_id=$1 AND order_id=$2 AND media_operation_id=ANY($3)`,[context.tenantId,context.orderId,[proof.production_id,proof.post_id]])).rows;
 requireThat(rows.length===proof.outputs.length,'EARLY_QC_SOURCE_CHANGED','原技术素材清单已变化',409);
 for(const row of rows){const bytes=await store.get(row.object_key,row.spec_json.kind==='video'?512_000_000:30_000_000);
  requireThat(sha256(bytes)===row.sha256,'EARLY_QC_SOURCE_CHANGED','原技术素材已变化，不能用修复掩盖',503);}
}
async function readProofMaterial(db:Db,context:ExecutionContext,proof:EarlyQcProof){
 const {repair:_repair,...base}=context;const original={...base,contract:{...base.contract,creative:context.repair?.original_plan??base.contract.creative}};
 const load=async(id:string,phase:'PRODUCTION'|'POST')=>{
  const rows=(await db.query<MediaOperation>(`SELECT m.* FROM media_operations m JOIN stage_runs s ON s.tenant_id=m.tenant_id AND s.id=m.stage_run_id
   WHERE m.tenant_id=$1 AND m.order_id=$2 AND m.id=$3 AND m.phase=$4 AND m.state='READY' AND s.stage_name=$4 AND s.attempt=1
    AND s.state='SUCCEEDED' AND s.scope_type='ORDER' AND s.scope_id=$2 AND s.input_hash=$5
    AND s.job_id=(SELECT job_id FROM stage_runs WHERE tenant_id=$1 AND id=$6 AND scope_type='ORDER' AND scope_id=$2 AND input_hash=$5)`,[original.tenantId,original.orderId,id,phase,original.snapshotHash,proof.stage_id])).rows;
  requireThat(rows.length===1,'EARLY_QC_SOURCE_CHANGED','原技术失败检查点不属于首轮已完成阶段',409);
  return {operation:rows[0]!,receipt:await receiptFromArtifacts(db,original,rows[0]!)};
 };
 const production=await load(proof.production_id,'PRODUCTION'),post=await load(proof.post_id,'POST');
 requireThat(proof.production_id===production.operation.id&&proof.production_hash===hash(production.receipt)&&proof.post_id===post.operation.id&&proof.post_hash===hash(post.receipt)
  &&hash(proof.outputs)===hash([production.receipt,post.receipt].flatMap(r=>r.artifacts.map(a=>({phase:r.phase,slot_id:a.slot_id,artifact_id:a.id,sha256:a.sha256})))),
  'EARLY_QC_SOURCE_CHANGED','原制作后期检查点已变化',409);
 const artifact=(proof.phase==='PRODUCTION'?production.receipt:post.receipt).artifacts.find(a=>a.id===proof.artifact_id&&proof.target_slot_ids.includes(a.slot_id));
 requireThat(artifact?.sha256===proof.artifact_sha256,'EARLY_QC_SOURCE_CHANGED','原技术失败素材已变化',409);return artifact;
}
export async function readEarlyQcSource(db:Db,context:ExecutionContext,stageId:string,hashExpected?:string):Promise<EarlyQcProof>{
 requireThat(earlyQcRoute(context),'EARLY_QC_NOT_REPAIRABLE','当前路线不允许技术早期修复',409);
 const rows=(await db.query<{id:string;input_hash:string;fencing_token:string;private:{early_qc_defect?:{hash:string;proof:EarlyQcProof}}}>(`SELECT id,input_hash,fencing_token,private FROM stage_runs WHERE tenant_id=$1 AND id=$2
  AND scope_type='ORDER' AND scope_id=$3 AND input_hash=$4 AND stage_name='QC' AND attempt=1 AND state='FAILED'`,[context.tenantId,stageId,context.orderId,context.snapshotHash])).rows;
 const row=rows[0],record=row?.private.early_qc_defect,proof=record?.proof;
 requireThat(rows.length===1&&proof&&record?.hash===hash(proof)&&(!hashExpected||record.hash===hashExpected)
  &&proof.version==='YPCC-EARLY-QC-1'&&proof.kind==='TECHNICAL_QC'&&proof.order_id===context.orderId&&proof.snapshot_hash===context.snapshotHash&&proof.stage_id===stageId&&/^[0-9]{1,20}$/.test(proof.fencing_token)&&BigInt(proof.fencing_token)<=BigInt(row!.fencing_token)
  &&proof.target_slot_ids.length===1&&proof.findings.length===1&&['MEDIA_CONTRACT_FAILED','MEDIA_COPY_MISMATCH'].includes(proof.code),
  'EARLY_QC_SOURCE_INVALID','技术早期修复缺少原失败阶段的冻结证明',409);
 await readProofMaterial(db,context,proof);return proof;
}
