import type pg from 'pg';
import {mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {inside} from '../../api/config.js';
import {inspectVideo,nativeCommand} from '../media/native.js';
import type {Config} from '../../api/config.js';
import {generatedOutputs,checkGeneratedSources,type GenerationSource} from '../generation/outputs.js';
import type {ReferenceApproval} from '../generation/reference-approval.js';
import {checkReceiptSlots,inspectImage} from '../media/photo-pipeline.js';
import {verifyPlusRenderSource} from '../../api/modules/plus-render-source.js';
import type {Db} from '../../api/db/pool.js';
import {transaction} from '../../api/db/pool.js';
import {hash,sha256,id} from '../../api/lib/crypto.js';
import {requireThat} from '../../api/lib/errors.js';
import type {ExecutionContext} from '../compiler/order-context.js';
import {receiptFromArtifacts,type MediaReceipt,type MediaOperation} from '../media/artifacts.js';
import {TechnicalMediaDefect} from '../media/technical-defect.js';
import {assertLease,type StageLease} from '../queue/leases.js';
import type {DTO} from '../../shared/contracts/types.js';
import type {ObjectStorage} from '../../api/storage/storage.js';
import {plusRenderBinding,PLUS_RENDER_PIXELS,type PlusRenderBinding} from '../../shared/domain/plus-render.js';
import {plusVideoBinding,plusVideoNeedsListening,type PlusVideoBinding} from '../../shared/domain/plus-video.js';
export interface EarlyQcGeneratedSource {production_stage_id:string;approval:ReferenceApproval;sources:GenerationSource[]}
export interface EarlyQcPlusImageSource {binding_hash:string;source_order_id:string;source_manifest_id:string;source_artifact_id:string;source_sha256:string;source_bytes:number;settings_hash:string}
function plusImageProof(b:PlusRenderBinding):EarlyQcPlusImageSource{return {binding_hash:hash(b),source_order_id:b.source_order_id,source_manifest_id:b.source_manifest_id,
 source_artifact_id:b.source_artifact_id,source_sha256:b.source_sha256,source_bytes:b.source_bytes,settings_hash:b.settings_hash};}
export interface EarlyQcPlusVideoSource extends EarlyQcPlusImageSource {source_frames:number;source_inspection_hash:string;trim_hash:string;captions_hash:string;audio_mode:'MUTE'|'PRESERVE';source_has_audio:boolean;requires_listening:false}
function plusVideoProof(b:PlusVideoBinding):EarlyQcPlusVideoSource{return {binding_hash:hash(b),source_order_id:b.source_order_id,source_manifest_id:b.source_manifest_id,
 source_artifact_id:b.source_artifact_id,source_sha256:b.source_sha256,source_bytes:b.source_bytes,settings_hash:b.settings_hash,source_frames:b.source_frames,source_inspection_hash:b.source_inspection_hash,
 trim_hash:hash(b.settings.trim),captions_hash:hash(b.settings.captions),audio_mode:b.settings.audio_mode,source_has_audio:b.source_has_audio,requires_listening:false};}
export function earlyQcNeedsSourceCheck(c:ExecutionContext):boolean{return c.snapshot.engine!=='PHOTO_LAYOUT'||!!plusRenderBinding(c.contract.source)||!!plusVideoBinding(c.contract.source);}
export interface EarlyQcProof {
 version:'YPCC-EARLY-QC-1'|'YPCC-EARLY-QC-2'|'YPCC-EARLY-QC-3'|'YPCC-EARLY-QC-4';kind:'TECHNICAL_QC';order_id:string;snapshot_hash:string;stage_id:string;fencing_token:string;
 production_id:string;production_hash:string;post_id:string;post_hash:string;
 phase:'PRODUCTION'|'POST';artifact_id:string;artifact_sha256:string;code:'MEDIA_CONTRACT_FAILED'|'MEDIA_COPY_MISMATCH'|'PLUS_VIDEO_SPEC_INVALID';
 target_slot_ids:string[];outputs:{phase:string;slot_id:string;artifact_id:string;sha256:string}[];
 findings:DTO<'ReviewReport'>['findings'];generated?:EarlyQcGeneratedSource;plus_image?:EarlyQcPlusImageSource;plus_video?:EarlyQcPlusVideoSource;
}
export function earlyQcRoute(context:ExecutionContext):boolean{return ['PHOTO_LAYOUT','PER_SHOT_AI','REFERENCE_FILM'].includes(context.snapshot.engine)&&context.snapshot.audio_policy.speech_mode==='NONE'
 &&!context.snapshot.audio_policy.music_license_ids.length&&!plusVideoNeedsListening(context.contract.source);}
export function earlyQcProof(context:ExecutionContext,lease:StageLease,production:MediaReceipt,post:MediaReceipt,error:TechnicalMediaDefect,generated?:EarlyQcGeneratedSource):EarlyQcProof {
 requireThat(earlyQcRoute(context)&&!context.repair&&lease.attempt===1&&lease.stage_name==='QC'&&lease.scope_type==='ORDER'
  &&lease.scope_id===context.orderId&&lease.tenant_id===context.tenantId&&lease.input_hash===context.snapshotHash
  &&production.phase==='PRODUCTION'&&post.phase==='POST'&&production.snapshot_hash===context.snapshotHash&&post.snapshot_hash===context.snapshotHash
  &&['PRODUCTION','POST'].includes(error.phase)
  &&(['MEDIA_CONTRACT_FAILED','MEDIA_COPY_MISMATCH'].includes(error.code)||error.code==='PLUS_VIDEO_SPEC_INVALID'&&!!plusVideoBinding(context.contract.source)),'EARLY_QC_NOT_REPAIRABLE','当前缺陷不属于原单可修复技术检查',409);
 requireThat(context.snapshot.engine==='PHOTO_LAYOUT'?!generated:!!generated?.production_stage_id&&generated.sources.length>0,
  'EARLY_QC_SOURCE_INVALID','生成式技术重建必须绑定原参考和全部已结算节点',409);
 const source=(error.phase==='PRODUCTION'?production:post).artifacts.find(a=>a.id===error.artifactId&&a.slot_id===error.slotId);
 requireThat(source&&source.spec.phase===error.phase&&context.snapshot.outputs.some(s=>s.slot_id===error.slotId)
  &&(error.code==='MEDIA_COPY_MISMATCH'?source.spec.kind==='copy':error.code==='PLUS_VIDEO_SPEC_INVALID'?source.spec.kind==='video':source.spec.kind!=='copy'),'EARLY_QC_SOURCE_INVALID','技术缺陷无法定位原素材',409);
 const plus=plusRenderBinding(context.contract.source),video=plusVideoBinding(context.contract.source);
 return {version:video?'YPCC-EARLY-QC-4':plus?'YPCC-EARLY-QC-3':generated?'YPCC-EARLY-QC-2':'YPCC-EARLY-QC-1',...(video?{plus_video:plusVideoProof(video)}:{}),...(plus?{plus_image:plusImageProof(plus)}:{}),...(generated?{generated}:{}),kind:'TECHNICAL_QC',order_id:context.orderId,snapshot_hash:context.snapshotHash,stage_id:lease.id,
  fencing_token:lease.fencing_token,production_id:production.operation_id,production_hash:hash(production),post_id:post.operation_id,post_hash:hash(post),
  phase:error.phase,artifact_id:source.id,artifact_sha256:source.sha256,code:error.code as EarlyQcProof['code'],target_slot_ids:[source.slot_id],
  outputs:[production,post].flatMap(r=>r.artifacts.map(a=>({phase:r.phase,slot_id:a.slot_id,artifact_id:a.id,sha256:a.sha256}))),
  findings:[{category:'SPEC',severity:'BLOCKER',evidence_ids:[source.id],time_ms:null,detail:`原${error.phase}素材${source.slot_id}技术检查失败：${error.code}。仅限重建该槽位的技术文件，不授予新商品、规格、预算或交付权限。`}]};
}
/** Frozen in the already privacy-governed stage private payload, never public findings or a review PASS. */
export async function recordEarlyQcDefect(pool:pg.Pool,cfg:Config,store:ObjectStorage,context:ExecutionContext,lease:StageLease,production:MediaReceipt,post:MediaReceipt,error:TechnicalMediaDefect):Promise<void>{
 await transaction(pool,async db=>{await assertLease(db,lease);
  const material=await originalQcMaterial(db,context,production.operation_id,post.operation_id,lease.id);
  requireThat(hash(production)===hash(material.production.receipt)&&hash(post)===hash(material.post.receipt),
   'EARLY_QC_SOURCE_CHANGED','技术缺陷必须来自原已完成制作后期检查点',409);
  const generated=context.snapshot.engine==='PHOTO_LAYOUT'?undefined:await generatedQcSource(db,cfg,store,material);
  const proof=earlyQcProof(context,lease,production,post,error,generated);
  await verifyEarlyQcBytes(db,store,context,proof,cfg);
  const row=(await db.query<{private:{early_qc_defect?:{hash:string;proof:EarlyQcProof}}}>('SELECT private FROM stage_runs WHERE tenant_id=$1 AND id=$2',[lease.tenant_id,lease.id])).rows[0]!;
  if(row.private.early_qc_defect){const old=row.private.early_qc_defect;
    requireThat(/^[0-9]{1,20}$/.test(old.proof.fencing_token)&&BigInt(old.proof.fencing_token)<=BigInt(lease.fencing_token)
      &&old.hash===hash({...proof,fencing_token:old.proof.fencing_token}),'EARLY_QC_SOURCE_CHANGED','原技术失败证据不可改写',409);return;}
  await db.query(`UPDATE stage_runs SET private=private||jsonb_build_object('early_qc_defect',$3::jsonb) WHERE tenant_id=$1 AND id=$2`,[lease.tenant_id,lease.id,JSON.stringify({hash:hash(proof),proof})]);
 });
}
export async function verifyEarlyQcBytes(db:Db,store:ObjectStorage,context:ExecutionContext,proof:EarlyQcProof,cfg?:Config):Promise<void>{
 const material=await readProofMaterial(db,context,proof),plus=plusRenderBinding(context.contract.source),video=plusVideoBinding(context.contract.source);
 if(video){
  requireThat(cfg&&earlyQcRoute(context)&&proof.version==='YPCC-EARLY-QC-4'&&!proof.generated&&!proof.plus_image&&hash(proof.plus_video)===hash(plusVideoProof(video)),
   'EARLY_QC_PLUS_SOURCE_CHANGED','无声视频技术重建不能改变原选段、字幕、声音选择或来源',409);
  await verifyPlusRenderSource(db,context.tenantId,context.ownerId,video);
  const bytes=await store.get(video.source_object_key,512_000_000);
  requireThat(bytes.length===video.source_bytes&&sha256(bytes)===video.source_sha256,'PLUS_SOURCE_BYTES_CHANGED','原视频字节与技术证明不一致',503);
  await verifyPlusVideoBytes(cfg,context,bytes,video);
 }
 if(plus){
  requireThat(proof.version==='YPCC-EARLY-QC-3'&&!proof.generated&&!proof.plus_video&&hash(proof.plus_image)===hash(plusImageProof(plus)),
   'EARLY_QC_PLUS_SOURCE_CHANGED','进阶技术重建不能改变原素材或已付编辑设置',409);
  await verifyPlusRenderSource(db,context.tenantId,context.ownerId,plus);
  const source=await store.get(plus.source_object_key,30_000_000);
  requireThat(source.length===plus.source_bytes&&sha256(source)===plus.source_sha256,'PLUS_SOURCE_BYTES_CHANGED','进阶技术重建的原素材字节已变化',503);
  const actual=await inspectImage(source,PLUS_RENDER_PIXELS);
  requireThat(actual.width===plus.source_width&&actual.height===plus.source_height,'PLUS_SOURCE_BYTES_CHANGED','进阶技术重建原素材实际尺寸不一致',503);
 }
 if(context.snapshot.engine!=='PHOTO_LAYOUT'){
  requireThat(cfg&&proof.version==='YPCC-EARLY-QC-2'&&proof.generated,'EARLY_QC_SOURCE_INVALID','生成式技术重建缺少原来源证明或核验配置',409);
  requireThat(hash(proof.generated)===hash(await generatedQcSource(db,cfg,store,material)),
   'EARLY_QC_SOURCE_CHANGED','原生成节点、参考核验或费用已变化',409);
 }
 const rows=(await db.query<{object_key:string;sha256:string;spec_json:{kind:string}}>(`SELECT object_key,sha256,spec_json FROM artifacts
  WHERE tenant_id=$1 AND order_id=$2 AND media_operation_id=ANY($3)`,[context.tenantId,context.orderId,[proof.production_id,proof.post_id]])).rows;
 requireThat(rows.length===proof.outputs.length,'EARLY_QC_SOURCE_CHANGED','原技术素材清单已变化',409);
 for(const row of rows){const bytes=await store.get(row.object_key,row.spec_json.kind==='video'?512_000_000:30_000_000);
  requireThat(sha256(bytes)===row.sha256,'EARLY_QC_SOURCE_CHANGED','原技术素材已变化，不能用修复掩盖',503);
  if(video&&row.spec_json.kind==='video')await verifyPlusVideoBytes(cfg!,context,bytes);
 }
}
async function originalQcMaterial(db:Db,context:ExecutionContext,productionId:string,postId:string,stageId:string){
 const {repair:_repair,...base}=context;const original={...base,contract:{...base.contract,creative:context.repair?.original_plan??base.contract.creative}};
 const load=async(id:string,phase:'PRODUCTION'|'POST')=>{
  const rows=(await db.query<MediaOperation>(`SELECT m.* FROM media_operations m JOIN stage_runs s ON s.tenant_id=m.tenant_id AND s.id=m.stage_run_id
   WHERE m.tenant_id=$1 AND m.order_id=$2 AND m.id=$3 AND m.phase=$4 AND m.state='READY' AND s.stage_name=$4 AND s.attempt=1
    AND s.state='SUCCEEDED' AND s.scope_type='ORDER' AND s.scope_id=$2 AND s.input_hash=$5
    AND s.job_id=(SELECT job_id FROM stage_runs WHERE tenant_id=$1 AND id=$6 AND scope_type='ORDER' AND scope_id=$2 AND input_hash=$5)`,[original.tenantId,original.orderId,id,phase,original.snapshotHash,stageId])).rows;
  requireThat(rows.length===1,'EARLY_QC_SOURCE_CHANGED','原技术失败检查点不属于首轮已完成阶段',409);
  return {operation:rows[0]!,receipt:await receiptFromArtifacts(db,original,rows[0]!)};
 };
 const production=await load(productionId,'PRODUCTION'),post=await load(postId,'POST');
 checkReceiptSlots(original,production.receipt);checkReceiptSlots(original,post.receipt);return {original,production,post};
}
async function readProofMaterial(db:Db,context:ExecutionContext,proof:EarlyQcProof){
 const material=await originalQcMaterial(db,context,proof.production_id,proof.post_id,proof.stage_id),{production,post}=material;
 requireThat(proof.production_id===production.operation.id&&proof.production_hash===hash(production.receipt)&&proof.post_id===post.operation.id&&proof.post_hash===hash(post.receipt)
  &&hash(proof.outputs)===hash([production.receipt,post.receipt].flatMap(r=>r.artifacts.map(a=>({phase:r.phase,slot_id:a.slot_id,artifact_id:a.id,sha256:a.sha256})))),
  'EARLY_QC_SOURCE_CHANGED','原制作后期检查点已变化',409);
 const artifact=(proof.phase==='PRODUCTION'?production.receipt:post.receipt).artifacts.find(a=>a.id===proof.artifact_id&&proof.target_slot_ids.includes(a.slot_id));
 requireThat(artifact?.sha256===proof.artifact_sha256,'EARLY_QC_SOURCE_CHANGED','原技术失败素材已变化',409);return {...material,artifact};
}
export async function readEarlyQcSource(db:Db,context:ExecutionContext,stageId:string,hashExpected?:string):Promise<EarlyQcProof>{
 requireThat(earlyQcRoute(context),'EARLY_QC_NOT_REPAIRABLE','当前路线不允许技术早期修复',409);
 const rows=(await db.query<{id:string;input_hash:string;fencing_token:string;private:{early_qc_defect?:{hash:string;proof:EarlyQcProof}}}>(`SELECT id,input_hash,fencing_token,private FROM stage_runs WHERE tenant_id=$1 AND id=$2
  AND scope_type='ORDER' AND scope_id=$3 AND input_hash=$4 AND stage_name='QC' AND attempt=1 AND state='FAILED'`,[context.tenantId,stageId,context.orderId,context.snapshotHash])).rows;
 const row=rows[0],record=row?.private.early_qc_defect,proof=record?.proof;
 requireThat(rows.length===1&&proof&&record?.hash===hash(proof)&&(!hashExpected||record.hash===hashExpected)
  &&(plusVideoBinding(context.contract.source)?proof.version==='YPCC-EARLY-QC-4'&&!!proof.plus_video&&!proof.plus_image&&!proof.generated
    :plusRenderBinding(context.contract.source)?proof.version==='YPCC-EARLY-QC-3'&&!!proof.plus_image&&!proof.generated&&!proof.plus_video
    :context.snapshot.engine==='PHOTO_LAYOUT'?proof.version==='YPCC-EARLY-QC-1'&&!proof.generated&&!proof.plus_image&&!proof.plus_video
    :proof.version==='YPCC-EARLY-QC-2'&&!!proof.generated&&!proof.plus_image&&!proof.plus_video)
  &&proof.kind==='TECHNICAL_QC'&&proof.order_id===context.orderId&&proof.snapshot_hash===context.snapshotHash&&proof.stage_id===stageId&&/^[0-9]{1,20}$/.test(proof.fencing_token)&&BigInt(proof.fencing_token)<=BigInt(row!.fencing_token)
  &&proof.target_slot_ids.length===1&&proof.findings.length===1&&(['MEDIA_CONTRACT_FAILED','MEDIA_COPY_MISMATCH'].includes(proof.code)
    ||proof.code==='PLUS_VIDEO_SPEC_INVALID'&&proof.version==='YPCC-EARLY-QC-4'&&!!plusVideoBinding(context.contract.source)),
  'EARLY_QC_SOURCE_INVALID','技术早期修复缺少原失败阶段的冻结证明',409);
 await readProofMaterial(db,context,proof);return proof;
}

/** Full original generated material must stay settled, readable and exact.
 * No generation node is granted: local technical reconstruction only. */
async function generatedQcSource(db:Db,cfg:Config,store:ObjectStorage,material:Awaited<ReturnType<typeof originalQcMaterial>>):Promise<EarlyQcGeneratedSource>{
 const {original,production,post}=material;
 const generated=await generatedOutputs(db,cfg,store,original,production.operation.stage_run_id);
 checkGeneratedSources(production.receipt,generated);checkGeneratedSources(post.receipt,generated);
 const sources=[...generated.outputs.values()].map(o=>o.source).sort((a,b)=>a.operation_key.localeCompare(b.operation_key));
 requireThat(sources.length>0&&(await db.query(`SELECT p.id FROM provider_submissions p JOIN budget_reservations b ON b.tenant_id=p.tenant_id
  AND b.order_id=p.order_id AND b.id=p.reservation_id AND b.submission_id=p.id AND b.intent_key=p.intent_key
  WHERE p.tenant_id=$1 AND p.order_id=$2 AND p.stage_run_id=$3 AND p.id=ANY($4) AND b.purpose='FIRST_PASS' AND b.state='SETTLED'`,
  [original.tenantId,original.orderId,production.operation.stage_run_id,sources.map(s=>s.submission_id)])).rowCount===sources.length,
  'EARLY_QC_GENERATION_UNSETTLED','技术重建必须复用全部原首轮已结算生成节点',409);
 return {production_stage_id:production.operation.stage_run_id,approval:generated.approval,sources};
}

/** A decodable original is required; unreadable files are not a reconstruction permit. */
async function verifyPlusVideoBytes(cfg:Config,c:ExecutionContext,bytes:Buffer,source?:PlusVideoBinding):Promise<void>{
 const remaining=Date.parse(c.snapshot.deadline_at)-Date.now();
 requireThat(remaining>0,'ORDER_DEADLINE_EXCEEDED','原单制作期限已结束',409);
 const signal=AbortSignal.timeout(Math.max(1,Math.min(150000,remaining)));
 const directory=inside(cfg.runtimeRoot,'early-video-proof/'+id('check'));await mkdir(directory,{recursive:true});
 try{const path=join(directory,'original.mp4');await writeFile(path,bytes,{flag:'wx'});
  const actual=await inspectVideo(cfg,path,signal);
  if(source)requireThat(hash(actual)===source.source_inspection_hash,'PLUS_VIDEO_SOURCE_CHANGED','原视频实际检测与已付选段证明不一致',503);
  const timeout=Math.max(1,Math.min(120000,Date.parse(c.snapshot.deadline_at)-Date.now()));
  requireThat(Date.parse(c.snapshot.deadline_at)>Date.now(),'ORDER_DEADLINE_EXCEEDED','原单制作期限已结束',409);
  await nativeCommand(cfg,process.env.FFMPEG_PATH?.trim()||'ffmpeg',['-hide_banner','-loglevel','error','-xerror','-nostdin','-threads','2','-protocol_whitelist','file,pipe','-i',path,
   '-map','0:v:0','-map','0:a:0?','-f','null','-'],{cwd:directory,timeoutMs:timeout,signal});
  requireThat(!signal.aborted&&Date.parse(c.snapshot.deadline_at)>Date.now(),'ORDER_DEADLINE_EXCEEDED','原单制作期限已结束',409);
 }finally{await rm(directory,{recursive:true,force:true});}
}
