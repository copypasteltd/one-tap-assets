import type pg from 'pg';
import type {Db} from '../../api/db/pool.js';
import {transaction} from '../../api/db/pool.js';
import {hash} from '../../api/lib/crypto.js';
import {requireThat} from '../../api/lib/errors.js';
import type {Config} from '../../api/config.js';
import type {ObjectStorage} from '../../api/storage/storage.js';
import type {ExecutionContext} from '../compiler/order-context.js';
import {assertLease,type StageLease} from '../queue/leases.js';
import {referenceMaterial,type ReferencePacket} from '../generation/reference-material.js';
import {validateReferenceReport,type ReferenceReport} from '../generation/reference-report.js';
import type {RepairGenerationNode} from './cost-authorization.js';
import type {DTO} from '../../shared/contracts/types.js';
export interface EarlyReferenceProof {
 version:'YPCC-EARLY-REFERENCE-1';kind:'REFERENCE_IDENTITY';order_id:string;snapshot_hash:string;stage_id:string;fencing_token:string;
 packet:ReferencePacket;report:ReferenceReport;target_reference_keys:string[];target_slot_ids:string[];
 generation_nodes:RepairGenerationNode[];findings:DTO<'ReviewReport'>['findings'];
}
export function earlyReferenceRoute(c:ExecutionContext):boolean{return ['PER_SHOT_AI','REFERENCE_FILM'].includes(c.snapshot.engine)
 &&c.snapshot.audio_policy.speech_mode==='NONE'&&!c.snapshot.audio_policy.music_license_ids.length;}
/** Only complete determinate identity mismatches authorize regeneration. Unknown/unreadable is never a retry permit. */
export function referenceRepairPlan(c:ExecutionContext,packet:ReferencePacket,report:ReferenceReport){
 requireThat(earlyReferenceRoute(c)&&report.verdict==='FAIL'&&report.evidence_complete&&report.packet_hash===packet.packet_hash
  &&packet.order_id===c.orderId&&packet.tenant_id===c.tenantId&&packet.snapshot_hash===c.snapshotHash&&!packet.sample_id
  &&report.frames.length===packet.frames.length&&new Set(report.frames.map(f=>f.asset_id)).size===packet.frames.length
  &&report.findings.every(f=>f.code==='IDENTITY_MISMATCH'&&packet.frames.some(p=>p.asset_id===f.asset_id)),
  'EARLY_REFERENCE_NOT_REPAIRABLE','参考失败不是完整可定位的确定身份缺陷',409);
 const failed=packet.frames.filter(frame=>{
  const check=report.frames.find(f=>f.asset_id===frame.asset_id);
  requireThat(check&&check.sha256===frame.sha256&&check.anchors.length===packet.anchors.length
   &&new Set(check.anchors.map(a=>a.anchor_id)).size===packet.anchors.length
   &&check.verdict!=='UNCERTAIN'&&check.anchors.every(a=>a.verdict!=='UNCERTAIN'&&packet.anchors.some(p=>p.anchor_id===a.anchor_id)),
   'EARLY_REFERENCE_NOT_REPAIRABLE','未知、遮挡或缺锚点不能取得重制权限',409);
  const negative=check.anchors.some(a=>a.verdict==='FAIL')||report.findings.some(f=>f.asset_id===frame.asset_id);
  requireThat((check.verdict==='FAIL')===negative,'EARLY_REFERENCE_NOT_REPAIRABLE','帧和身份锚点结论矛盾',409);return negative;
 });
 requireThat(failed.length>0,'EARLY_REFERENCE_NOT_REPAIRABLE','没有已定位参考缺陷',409);
 const nodes:RepairGenerationNode[]=[...failed.map(f=>({kind:'IMAGE' as const,operation_key:f.operation_key,original_submission_id:f.asset_id})),
  ...c.snapshot.outputs.filter(o=>o.kind==='image').map(o=>({kind:'IMAGE' as const,operation_key:'image:'+o.slot_id,original_submission_id:null})),
  ...(c.snapshot.engine==='REFERENCE_FILM'?[{kind:'VIDEO' as const,operation_key:'film:original',original_submission_id:null}]
    :c.contract.creative.shots.map(s=>({kind:'VIDEO' as const,operation_key:'video:'+s.shot_id,original_submission_id:null})))];
 const targets=c.snapshot.outputs.filter(o=>o.kind==='video').map(o=>o.slot_id).sort();
 requireThat(targets.length>0&&new Set(nodes.map(n=>n.kind+':'+n.operation_key)).size===nodes.length,
  'EARLY_REFERENCE_SOURCE_INVALID','参考修复节点与原清单不一致',409);
 return {target_reference_keys:failed.map(f=>f.operation_key).sort(),target_slot_ids:targets,
  generation_nodes:nodes.sort((a,b)=>(a.kind+':'+a.operation_key).localeCompare(b.kind+':'+b.operation_key)),
  findings:failed.map(f=>({category:'PRODUCT' as const,severity:'BLOCKER' as const,evidence_ids:[f.asset_id],time_ms:null,
   detail:'原参考节点'+f.operation_key+'存在已独立定位的商品身份不一致。保留原商品和完整计划，仅依据原图修正参考；本证据不授权视频或最终交付通过。'}))};
}
function original(c:ExecutionContext):ExecutionContext {const {repair,...base}=c;return repair?{...base,contract:{...base.contract,creative:repair.original_plan}}:base;}
export async function readEarlyReferenceSource(db:Db,c:ExecutionContext,stageId:string,expectedHash?:string):Promise<EarlyReferenceProof>{
 const rows=(await db.query<{fencing_token:string;private:{early_reference_defect?:{hash:string;proof:EarlyReferenceProof}}}>(  `SELECT fencing_token,private FROM stage_runs WHERE tenant_id=$1 AND id=$2 AND scope_type='ORDER' AND scope_id=$3
   AND input_hash=$4 AND stage_name='PRODUCTION' AND attempt=1 AND state='FAILED'`,[c.tenantId,stageId,c.orderId,c.snapshotHash])).rows;
 const row=rows[0],record=row?.private.early_reference_defect,p=record?.proof;
 requireThat(rows.length===1&&p&&record.hash===hash(p)&&(!expectedHash||record.hash===expectedHash)
  &&p.version==='YPCC-EARLY-REFERENCE-1'&&p.kind==='REFERENCE_IDENTITY'&&p.order_id===c.orderId&&p.snapshot_hash===c.snapshotHash
  &&p.stage_id===stageId&&/^[0-9]{1,20}$/.test(p.fencing_token)&&BigInt(p.fencing_token)<=BigInt(row!.fencing_token)
  &&p.packet.stage_run_id===stageId,'EARLY_REFERENCE_SOURCE_INVALID','缺少原制作阶段的独立参考失败证明',409);
 const plan=referenceRepairPlan(original(c),p.packet,p.report);
 requireThat(Object.entries(plan).every(([k,v])=>hash(v)===hash(p[k as keyof EarlyReferenceProof])),
  'EARLY_REFERENCE_SOURCE_CHANGED','原参考失败问题或节点集合已变化',409);
 await referenceSourceRows(db,original(c),p);return p;
}
async function referenceSourceRows(db:Db,c:ExecutionContext,p:EarlyReferenceProof){
 const rows=(await db.query<{id:string;operation_key:string;state:string;private:{output?:{sha256:string}}}>(`SELECT s.id,s.operation_key,s.state,s.private FROM provider_submissions s
  JOIN budget_reservations b ON b.tenant_id=s.tenant_id AND b.order_id=s.order_id AND b.id=s.reservation_id AND b.submission_id=s.id
  WHERE s.tenant_id=$1 AND s.order_id=$2 AND s.stage_run_id=$3 AND s.generation_kind='IMAGE' AND s.state='SUCCEEDED'
   AND s.private->>'billing_valid'='true' AND s.private->>'provider_terminal'='true' AND b.state='SETTLED' AND b.purpose='FIRST_PASS'`,
  [c.tenantId,c.orderId,p.stage_id])).rows;
 requireThat(rows.length===p.packet.frames.length&&p.packet.frames.every(f=>rows.some(r=>r.id===f.asset_id&&r.operation_key===f.operation_key&&r.private.output?.sha256===f.sha256)),
  'EARLY_REFERENCE_SOURCE_CHANGED','原参考来源未完整结算或已变化',409);
 requireThat((await db.query(`SELECT id FROM provider_submissions WHERE tenant_id=$1 AND order_id=$2 AND stage_run_id=$3
   AND NOT(generation_kind='IMAGE' AND operation_key=ANY($4)) LIMIT 1`,[c.tenantId,c.orderId,p.stage_id,p.packet.frames.map(f=>f.operation_key)])).rowCount===0
  &&(await db.query('SELECT id FROM media_operations WHERE tenant_id=$1 AND order_id=$2 AND stage_run_id=$3 LIMIT 1',[c.tenantId,c.orderId,p.stage_id])).rowCount===0,
  'EARLY_REFERENCE_PURCHASE_ALREADY_STARTED','早期参考修复不能隐藏已有下游购买或候选媒体',409);
 const run=(await db.query<{state:string;output_hash:string;instance_state:string;private:{stage_result:unknown}}>(`SELECT r.state,r.output_hash,r.private,i.state AS instance_state FROM agent_runs r
  JOIN agent_instances i ON i.tenant_id=r.tenant_id AND i.id=r.instance_id WHERE r.tenant_id=$1 AND r.id=$2 AND r.private->>'stage_run_id'=$3
   AND r.role='REVIEW_FACTS' AND i.order_id=$4`,[c.tenantId,p.report.run_id,p.stage_id,c.orderId])).rows[0];
 requireThat(run?.state==='SUCCEEDED'&&run.instance_state==='RELEASED'&&run.output_hash===hash(p.report)&&hash(run.private.stage_result)===hash(p.report),
  'EARLY_REFERENCE_REPORT_CHANGED','原参考失败报告未完成释放或已变化',409);
}
export async function verifyEarlyReferenceSource(db:Db,cfg:Config,store:ObjectStorage,c:ExecutionContext,p:EarlyReferenceProof):Promise<void>{
 const base=original(c);await referenceSourceRows(db,base,p);const material=await referenceMaterial(db,store,base,p.stage_id);
 requireThat(hash(material.packet)===hash(p.packet),'EARLY_REFERENCE_SOURCE_CHANGED','原参考实际材料已变化',409);
 const report=await validateReferenceReport(db,cfg,base,material,p.report.run_id,p.report);
 requireThat(hash(referenceRepairPlan(base,material.packet,report))===hash(referenceRepairPlan(base,p.packet,p.report)),
  'EARLY_REFERENCE_SOURCE_CHANGED','原参考失败权限已变化',409);
}
export async function recordEarlyReferenceDefect(pool:pg.Pool,cfg:Config,store:ObjectStorage,c:ExecutionContext,lease:StageLease,packet:ReferencePacket,report:ReferenceReport):Promise<void>{
 const plan=referenceRepairPlan(c,packet,report);
 requireThat(!c.repair&&lease.attempt===1&&lease.stage_name==='PRODUCTION'&&lease.scope_type==='ORDER'&&lease.scope_id===c.orderId&&lease.input_hash===c.snapshotHash,
  'EARLY_REFERENCE_SOURCE_INVALID','参考修复只能记录原制作阶段失败',409);
 const proof:EarlyReferenceProof={version:'YPCC-EARLY-REFERENCE-1',kind:'REFERENCE_IDENTITY',order_id:c.orderId,snapshot_hash:c.snapshotHash,
  stage_id:lease.id,fencing_token:lease.fencing_token,packet,report,...plan};
 await transaction(pool,async db=>{await assertLease(db,lease);await verifyEarlyReferenceSource(db,cfg,store,c,proof);
  const row=(await db.query<{private:{early_reference_defect?:{hash:string;proof:EarlyReferenceProof}}}>('SELECT private FROM stage_runs WHERE tenant_id=$1 AND id=$2',[c.tenantId,lease.id])).rows[0]!;
  if(row.private.early_reference_defect){const old=row.private.early_reference_defect;
   requireThat(/^[0-9]{1,20}$/.test(old.proof.fencing_token)&&BigInt(old.proof.fencing_token)<=BigInt(lease.fencing_token)
    &&old.hash===hash({...proof,fencing_token:old.proof.fencing_token}),'EARLY_REFERENCE_SOURCE_CHANGED','原参考失败证明不可改写',409);return;}
  await db.query(`UPDATE stage_runs SET private=private||jsonb_build_object('early_reference_defect',$3::jsonb) WHERE tenant_id=$1 AND id=$2`,
   [c.tenantId,lease.id,JSON.stringify({hash:hash(proof),proof})]);
 });
}
