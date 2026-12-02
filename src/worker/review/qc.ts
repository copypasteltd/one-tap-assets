import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type pg from 'pg';
import { writePrivateObject } from '../../api/storage/private-objects.js';
import { inside, type Config } from '../../api/config.js';
import type { Db } from '../../api/db/pool.js';
import { insert } from '../../api/db/store.js';
import { hash, id, sha256 } from '../../api/lib/crypto.js';
import { requireThat } from '../../api/lib/errors.js';
import {lockMediaOwner} from '../../api/modules/media-access.js';
import type { ObjectStorage } from '../../api/storage/storage.js';
import type { DTO } from '../../shared/contracts/types.js';
import { executionContext, type ExecutionContext } from '../compiler/order-context.js';
import { operationArtifacts, type MediaOperation, type MediaReceipt } from '../media/artifacts.js';
import { loadProductionFont, verifyResourceLicenses } from '../media/font.js';
import { PhotoMediaPipeline, assertMediaAlive, inspectImage } from '../media/photo-pipeline.js';
import {GeneratedMediaPipeline} from '../media/generated-pipeline.js';
import {NativeOrderMediaPipeline} from '../media/native-order-pipeline.js';
import {GENERATED_QC_POLICY,NATIVE_AUDIO_QC_POLICY,validateGenerationExecution} from '../generation/contracts.js';
import {originalNativeTranscript} from '../audio/order-proof.js';
import { assertLease, PendingExternal, type StageLease } from '../queue/leases.js';
import type { StageCommit } from '../runtime.js';
import { validateMediaStageResult } from '../tool-gateway/production-tools.js';
import { extractEvidenceFrames, FRAME_SAMPLING_POLICY } from './evidence.js';
import {extractChangeAwareFrames} from './change-evidence.js';
import {frozenReviewSampling,CHANGE_FRAME_POLICY} from './sampling-policy.js';
import {verifySamplingEvidence,assertSamplingVisualBudget,type SamplingEvidence} from './sampling-evidence.js';
import {checkReviewImage} from '../codex/review-images.js';
import { assertSealedPacket, packetHash, reviewHash, REVIEW_HASH_ALGORITHM } from './packet.js';
import {nativeAudioQc,nativeQcWrites,nativeQcResources,verifyNativeAudioEvidence,type NativeQcBundle} from './native-audio.js';
import {plusRenderBinding} from '../../shared/domain/plus-render.js';
import {plusVideoBinding,PLUS_VIDEO_QC} from '../../shared/domain/plus-video.js';
import {PlusVideoMediaPipeline} from '../media/plus-video.js';
import {plusVideoQc,verifyPlusVideoEvidence} from './plus-video.js';

import {TechnicalMediaDefect} from '../media/technical-defect.js';
import {earlyQcRoute,recordEarlyQcDefect,readEarlyQcSource,verifyEarlyQcBytes,earlyQcNeedsSourceCheck} from '../repair/early-qc.js';
import {readEarlyReferenceSource,verifyEarlyReferenceSource} from '../repair/early-reference.js';
import {referenceMaterial} from '../generation/reference-material.js';

export const PHOTO_QC_POLICY = 'YPCC-QC-PHOTO-1.0.0';
export function mediaQcPolicy(context:ExecutionContext):string{
  if(plusVideoBinding(context.contract.source)){
    requireThat(context.snapshot.codex_contract.qc_policy_version===PLUS_VIDEO_QC,'QC_POLICY_UNAVAILABLE','视频编辑缺少冻结验收规则',503);return PLUS_VIDEO_QC;
  }
  if(context.snapshot.audio_policy.speech_mode==='NATIVE_ZH'){
    validateGenerationExecution(context.contract,true);return NATIVE_AUDIO_QC_POLICY;
  }
  const policy=context.snapshot.engine==='PHOTO_LAYOUT'?PHOTO_QC_POLICY:GENERATED_QC_POLICY;
  requireThat(context.snapshot.audio_policy.speech_mode==='NONE'&&!context.snapshot.audio_policy.music_license_ids.length
    &&context.snapshot.codex_contract.qc_policy_version===policy,'QC_POLICY_UNAVAILABLE','原订单没有冻结对应路线的无声验收规则',503);
  return policy;
}
export interface ReviewEvidence {
  id: string; kind: 'CANDIDATE_IMAGE' | 'VIDEO_FRAME' | 'CONTRACT' | 'COPY' | 'NATIVE_AUDIO' | 'FINAL_AUDIO' | 'TRANSCRIPT' | 'CAPTION_SCRIPT' | 'AUDIO_QC'; artifact_id: string | null;
  object_key: string; sha256: string; mime_type: string; frame_index: number | null; time_ms: number | null; data: Record<string, unknown>;
}
interface ProductionIdentity { run_id: string; thread_id: string; process_ref: string }
async function productionIdentity(db: Db, context: ExecutionContext, operation: MediaOperation): Promise<ProductionIdentity> {
  const r = (await db.query<{ id: string; thread_id: string; output_hash: string; data: { runtime_process_ref: string }; private: { stage_result: unknown } }>(
    `SELECT r.id,r.thread_id,r.output_hash,r.data,r.private FROM stage_runs s JOIN agent_runs r ON r.tenant_id=s.tenant_id
     AND r.id=s.private->>'role_run_id' WHERE s.tenant_id=$1 AND s.id=$2 AND s.state='SUCCEEDED' AND r.state='SUCCEEDED'`,
  [context.tenantId, operation.stage_run_id])).rows[0];
  requireThat(r && r.thread_id && r.data.runtime_process_ref && r.output_hash === hash(r.private.stage_result),
    'REVIEW_PROVENANCE_MISSING', '缺少制作阶段的实际运行身份与持久结果', 503);
  await validateMediaStageResult(db, context, operation.stage_run_id, r.id, operation.phase, r.private.stage_result);
  return { run_id: r.id, thread_id: r.thread_id, process_ref: r.data.runtime_process_ref };
}
export async function unsettledOrderCalls(db: Db, context: ExecutionContext): Promise<number> {
  const r = (await db.query<{ n: string }>(`SELECT (
    (SELECT count(*) FROM budget_reservations WHERE tenant_id=$1 AND order_id=$2 AND state IN ('RESERVED','UNKNOWN')) +
    (SELECT count(*) FROM inference_requests q WHERE q.tenant_id=$1 AND q.scope_type='ORDER' AND q.scope_id=$2
     AND q.state NOT IN ('SUCCEEDED','FAILED','CANCELLED')) +
    (SELECT count(*) FROM provider_submissions p JOIN stage_runs s ON s.tenant_id=p.tenant_id AND s.id=p.stage_run_id
     WHERE p.tenant_id=$1 AND s.scope_type='ORDER' AND s.scope_id=$2 AND p.state IN ('SUBMITTING','UNKNOWN'))
    )::text AS n`, [context.tenantId, context.orderId])).rows[0]!;
  return Number(r.n);
}
export async function verifySealedEvidence(db: Db, store: ObjectStorage, packet: DTO<'ReviewPacket'>): Promise<ReviewEvidence[]> {
  assertSealedPacket(packet);
  const rows = (await db.query<ReviewEvidence>('SELECT * FROM review_evidence WHERE tenant_id=$1 AND packet_id=$2 ORDER BY id',
    [packet.tenant_id, packet.packet_id])).rows;
  requireThat(rows.length === packet.evidence_assets.length && rows.every(row => packet.evidence_assets.some(e => e.asset_id === row.id && e.sha256 === row.sha256)
    && row.object_key.startsWith(`${packet.tenant_id}/review/${packet.order_id}/${packet.packet_id}/`)),
  'REVIEW_EVIDENCE_INCOMPLETE', '持久审查证据与封存清单不一致', 503);
  const nativeBytes=new Map<string,Buffer>();
  for (const row of rows){
    const bytes=await store.get(row.object_key,30_000_000);
    requireThat(sha256(bytes)===row.sha256,'REVIEW_EVIDENCE_CHANGED','封存审查证据字节已变化',503);
    if([NATIVE_AUDIO_QC_POLICY,PLUS_VIDEO_QC].includes(packet.qc_policy_version)||row.kind==='CONTRACT')nativeBytes.set(row.id,bytes);
  }
  const contracts=rows.filter(r=>r.kind==='CONTRACT');requireThat(contracts.length===1&&nativeBytes.has(contracts[0]!.id),'REVIEW_CONTRACT_MISSING','封存合同缺失或重复',503);
  verifySamplingEvidence(packet,rows,nativeBytes.get(contracts[0]!.id)!);
  if(packet.qc_policy_version===NATIVE_AUDIO_QC_POLICY)verifyNativeAudioEvidence(packet,rows,nativeBytes);
  if(packet.qc_policy_version===PLUS_VIDEO_QC)verifyPlusVideoEvidence(packet,rows,nativeBytes);
  return rows;
}
export class QualityControlService {
  constructor(private pool: pg.Pool, private cfg: Config, private store: ObjectStorage) {}
  async handle(lease: StageLease, signal: AbortSignal): Promise<StageCommit> {
    requireThat(lease.stage_name === 'QC' && lease.scope_type === 'ORDER', 'QC_STAGE_INVALID', '文件验收阶段无效', 500);
    await assertLease(this.pool, lease, false);
    const context = await executionContext(this.pool, lease.tenant_id, lease.scope_id, lease.input_hash,lease.id);
    const policy=mediaQcPolicy(context);
    await loadProductionFont(this.cfg.projectRoot); await verifyResourceLicenses(this.pool, context.snapshot.resource_versions);
    if (await unsettledOrderCalls(this.pool, context)) throw new PendingExternal(5, 'QC_PAID_CALL_UNRESOLVED');
    const production = await operationArtifacts(this.pool, context, 'PRODUCTION');
    const post = await operationArtifacts(this.pool, context, 'POST');
    const identities = await Promise.all([productionIdentity(this.pool, context, production.operation), productionIdentity(this.pool, context, post.operation)]);
    requireThat(['run_id', 'thread_id', 'process_ref'].every(key => new Set(identities.map(i => i[key as keyof ProductionIdentity])).size === 2),
      'REVIEW_PROVENANCE_REUSED', '制作与后期缺少不同的运行身份', 503);
    if(context.repair?.source_kind==='REFERENCE_IDENTITY'){
      const source=await readEarlyReferenceSource(this.pool,context,context.repair.source_stage_id!,context.repair.source_packet_hash);
      await verifyEarlyReferenceSource(this.pool,this.cfg,this.store,context,source);
      const current=await referenceMaterial(this.pool,this.store,context,production.operation.stage_run_id);
      requireThat(source.target_reference_keys.every(key=>{const old=source.packet.frames.find(f=>f.operation_key===key),next=current.packet.frames.find(f=>f.operation_key===key);
        return old&&next&&old.asset_id!==next.asset_id&&old.sha256!==next.sha256;}),
        'REPAIR_REFERENCE_UNCHANGED','问题参考需要原节点的新实际字节和新独立核验',422);
    }else if(context.repair){
      const early=context.repair.source_stage_id?await readEarlyQcSource(this.pool,context,context.repair.source_stage_id,context.repair.source_packet_hash):null;
      if(early)await verifyEarlyQcBytes(this.pool,this.store,context,early,this.cfg);
      const source=early?null:(await this.pool.query<{data:DTO<'ReviewPacket'>}>(
        "SELECT data FROM review_packets WHERE tenant_id=$1 AND id=$2 AND state='FAILED'",
        [context.tenantId,context.repair.source_packet_id])).rows[0]?.data;
      const oldOutputs=early?early.outputs.filter(o=>o.phase===early.phase):source?.outputs;
      const candidate=early?.phase==='PRODUCTION'?production.receipt:post.receipt;
      requireThat((early||source?.packet_hash===context.repair.source_packet_hash)&&candidate.artifacts.some(a=>
        context.repair!.target_slot_ids.includes(a.slot_id)&&oldOutputs?.some(o=>o.slot_id===a.slot_id&&o.sha256!==a.sha256)),
        'REPAIR_CANDIDATE_UNCHANGED','修复必须生成至少一份问题素材实际字节已改变的新候选',422);
    }
    const packetId = `review_${hash({ stage: lease.id, production: production.operation.manifest_hash, post: post.operation.manifest_hash, policy }).slice(0, 40)}`;
    const directory = inside(this.cfg.runtimeRoot, `review-work/${packetId}/${id('attempt')}`); await mkdir(directory, { recursive: true });
    try {
      const native=policy===NATIVE_AUDIO_QC_POLICY;
      const videoEdit=plusVideoBinding(context.contract.source);
      const pipeline = videoEdit?new PlusVideoMediaPipeline(this.pool,this.cfg,this.store):context.snapshot.engine==='PHOTO_LAYOUT'?new PhotoMediaPipeline(this.pool,this.cfg,this.store)
        :native?new NativeOrderMediaPipeline(this.pool,this.cfg,this.store):new GeneratedMediaPipeline(this.pool,this.cfg,this.store);
      const photos = await pipeline.photos(context);
      this.checkSources(context, production.receipt, post.receipt);
      for (const [phase, receipt] of [['production', production.receipt], ['post', post.receipt]] as const) {
        const verify = join(directory, phase); await mkdir(verify); await pipeline.verify(context, receipt, verify, signal);
      }
      const audio:NativeQcBundle|undefined=native?await nativeAudioQc(this.pool,this.cfg,this.store,context,production.receipt,post.receipt,join(directory,'audio'),signal):undefined;
      const videoBundle=videoEdit?await plusVideoQc(this.cfg,this.store,context,post.receipt,join(directory,'plus-video'),signal):undefined;
      const evidence: ReviewEvidence[] = [];
      const sampling=frozenReviewSampling(context.contract),samplingEvidence:SamplingEvidence[]=[];
      if(sampling&&videoBundle?.source_sampling)samplingEvidence.push(videoBundle.source_sampling);
      let visualCount=0,visualBytes=0;
      const visual=async(bytes:Buffer,asset_id:string)=>{if(!sampling)return;const inspection=await inspectImage(bytes,30_000_000);
        await checkReviewImage({asset_id,bytes,sha256:sha256(bytes),width:inspection.width!,height:inspection.height!},context.contract.runtime_binding!.admission);
        assertSamplingVisualBudget(context.contract,++visualCount,visualBytes+=bytes.length);};
      const plusSource=plusRenderBinding(context.contract.source);for(const[asset_id,bytes]of photos)if(!plusSource||asset_id!==plusSource.source_artifact_id)await visual(bytes,asset_id);
      const nativeBytes=native||videoEdit||sampling?new Map<string,Buffer>():null;
      const save = async (kind: ReviewEvidence['kind'], bytes: Buffer, artifactId: string | null, data: Record<string, unknown>, frame: number | null = null,mimeType?:string): Promise<void> => {
        assertMediaAlive(context, signal);
        requireThat(evidence.length < 1000, 'REVIEW_EVIDENCE_LIMIT', '完整审查材料超过容量', 422);
        const digest = sha256(bytes); const evidenceId = `evidence_${hash({ packetId, kind, artifactId, frame, digest }).slice(0, 40)}`;
        const mime = mimeType??(kind === 'CONTRACT' ? 'application/json' : kind === 'COPY' ? 'text/plain; charset=utf-8' : 'image/png');
        const key = `${context.tenantId}/review/${context.orderId}/${packetId}/${evidenceId}`;
        if(kind==='VIDEO_FRAME'||kind==='CANDIDATE_IMAGE')await visual(bytes,evidenceId);
        if (await this.store.exists(key)) requireThat(sha256(await this.store.get(key, 30_000_000)) === digest,
          'REVIEW_EVIDENCE_CHANGED', '已有封存证据不能覆盖重建', 503);
        else await writePrivateObject(this.pool, this.store, { tenantId: context.tenantId, ownerId: context.ownerId,
          productId: context.snapshot.product_id, orderId: context.orderId, kind: 'QC' }, key, bytes, mime);
        evidence.push({ id: evidenceId, kind, artifact_id: artifactId, object_key: key, sha256: digest, mime_type: mime,
          frame_index: frame, time_ms: frame === null ? null : Math.round(frame * 1000 / 30), data });
        nativeBytes?.set(evidenceId,bytes);
      };
      const plus=plusRenderBinding(context.contract.source);if(plus){const bytes=await this.store.get(plus.source_object_key,30_000_000);
        requireThat(sha256(bytes)===plus.source_sha256,'PLUS_SOURCE_BYTES_CHANGED','进阶原图与冻结来源不一致',503);
        await save('CANDIDATE_IMAGE',bytes,null,{purpose:'PLUS_SOURCE_REFERENCE',source_artifact_id:plus.source_artifact_id,source_sha256:plus.source_sha256});}
      if(videoEdit&&videoBundle)for(const frame of videoBundle.source_frames)await save('CANDIDATE_IMAGE',frame.bytes,null,
        {purpose:'PLUS_VIDEO_SOURCE_REFERENCE',source_artifact_id:videoEdit.source_artifact_id,source_sha256:videoEdit.source_sha256},frame.index);
      for (const artifact of post.receipt.artifacts) {
        const bytes = await this.store.get(artifact.object_key, artifact.spec.kind === 'video' ? 512_000_000 : 30_000_000);
        requireThat(sha256(bytes) === artifact.sha256, 'ARTIFACT_HASH_MISMATCH', '审查前候选文件已变化', 503);
        if (artifact.spec.kind === 'video') {
          const path = join(directory, `${artifact.id}.mp4`); await writeFile(path, bytes, { flag: 'wx' });
          const inspection = artifact.spec.inspection;
          requireThat('frames' in inspection && inspection.frames, 'REVIEW_VIDEO_INVALID', '缺少实际视频帧数', 503);
          const boundaries = [...context.snapshot.timeline.shots.flatMap(s => [s.start_frame, s.end_frame - 1]),...(audio?.caption_frames??[]),...(videoBundle?.caption_frames??[])];
          const changed=sampling?await extractChangeAwareFrames(this.cfg,path,join(directory,artifact.id),inspection.frames,boundaries,context.snapshot.deadline_at,signal,sampling):null;
          const frames=changed?.frames??await extractEvidenceFrames(this.cfg,path,join(directory,artifact.id),inspection.frames,boundaries,context.snapshot.deadline_at,signal);
          if(changed)samplingEvidence.push({purpose:'OUTPUT_VIDEO',artifact_id:artifact.id,boundaries,proof:changed.proof});
          for (const frame of frames) {
            await inspectImage(frame.bytes);
            await save('VIDEO_FRAME', frame.bytes, artifact.id, { sampling_policy: sampling?CHANGE_FRAME_POLICY:FRAME_SAMPLING_POLICY, actual_frames: inspection.frames }, frame.index);
          }
        } else await save(artifact.spec.kind === 'image' ? 'CANDIDATE_IMAGE' : 'COPY', bytes, artifact.id, { slot_id: artifact.slot_id });
      }
      if(audio)for(const item of audio.files)await save(item.kind,item.bytes,item.artifact_id,
        {audio_contract_hash:audio.audio_contract_hash,asr_submission_id:audio.asr_submission_id},null,item.mime_type);
      if(videoBundle)for(const item of videoBundle.files)await save(item.kind,item.bytes,item.artifact_id,
        {plus_video_binding_hash:hash(videoEdit)},null,item.mime_type);
      await save('CONTRACT', Buffer.from(JSON.stringify({ version: policy, snapshot: context.snapshot, profile: context.contract.profile,
        creative_plan: context.contract.creative, resources: context.snapshot.resource_versions, sampling_policy: sampling?CHANGE_FRAME_POLICY:FRAME_SAMPLING_POLICY,
        ...(sampling?{review_sampling:sampling,sampling_evidence:samplingEvidence}:{}),
        ...(plus?{plus_render:{binding:plus,user_input_status:'USER_PROVIDED_UNVERIFIED',review_instruction:'核对所选原图、裁切、完整文字与规格。用户品牌/事实仅是补充，必须由原商品证据支持，不能提升为观察事实；源图的AI属性须保留。'}}:{}),
        ...(videoEdit?{plus_video:{binding:videoEdit,user_input_status:'USER_PROVIDED_UNVERIFIED',review_instruction:'逐项核对原片选段、裁切、真实封面和定时字幕；SUBTITLE必须与实际声音一致，ON_SCREEN_COPY须符合商品证据。保留声音时两位复核者须消费已结算的独立听音。'}}:{}),
        ...(context.repair?{repair_binding:{authorization_id:context.repair.authorization_id,source_packet_id:context.repair.source_packet_id,
          source_packet_hash:context.repair.source_packet_hash,source_stage_id:context.repair.source_stage_id,planning_stage_id:context.repair.planning_stage_id,
          plan_hash:context.repair.plan_hash,target_slot_ids:context.repair.target_slot_ids}}:{}),
        ...(context.contract.ai_disclosure_contract?{ai_disclosure_contract:context.contract.ai_disclosure_contract}:{}),
        outputs: post.receipt.artifacts.map(a => ({ artifact_id: a.id, slot_id: a.slot_id, sha256: a.sha256, spec: a.spec })) })), null, { snapshot_hash: context.snapshotHash });
      const outputs = post.receipt.artifacts.map(a => ({ slot_id: a.slot_id, asset_id: a.id, sha256: a.sha256 }));
      const packet: DTO<'ReviewPacket'> = { packet_id: packetId, tenant_id: context.tenantId, order_id: context.orderId,
        state: 'SEALED', packet_hash: '', snapshot_hash: context.snapshotHash, identity_lock_hash: context.snapshot.identity_lock_hash,
        skill_bundle_hash: context.snapshot.codex_contract.skill_bundle_hash, qc_policy_version: policy,
        original_assets: [...photos].filter(([asset_id])=>!plus||asset_id!==plus.source_artifact_id).map(([asset_id, bytes]) => ({ asset_id, sha256: sha256(bytes) })),
        evidence_assets: evidence.map(e => ({ asset_id: e.id, sha256: e.sha256 })), required_slot_ids: context.snapshot.outputs.map(s => s.slot_id),
        outputs, output_set_hash: reviewHash(outputs), production_run_ids: identities.map(i => i.run_id),
        production_thread_ids: identities.map(i => i.thread_id), production_process_refs: identities.map(i => i.process_ref),
        reports: [], deterministic_pass: true, evidence_complete: true, unknown_paid_calls: 0, publication_decision: 'PENDING' };
      packet.packet_hash = packetHash(packet); assertSealedPacket(packet); assertMediaAlive(context, signal);
      if(sampling&&nativeBytes){const contract=evidence.find(e=>e.kind==='CONTRACT')!;verifySamplingEvidence(packet,evidence,nativeBytes.get(contract.id)!);}
      if(native&&nativeBytes)verifyNativeAudioEvidence(packet,evidence,nativeBytes);
      if(videoEdit&&nativeBytes)verifyPlusVideoEvidence(packet,evidence,nativeBytes);
      return async db => {
        await lockMediaOwner(db,context.tenantId,context.ownerId);
        await executionContext(db, context.tenantId, context.orderId, context.snapshotHash,lease.id);
        await verifyResourceLicenses(db, context.snapshot.resource_versions);
        if(context.repair?.source_kind==='TECHNICAL_QC'&&earlyQcNeedsSourceCheck(context)){
          const original=await readEarlyQcSource(db,context,context.repair.source_stage_id!,context.repair.source_packet_hash);
          await verifyEarlyQcBytes(db,this.store,context,original,this.cfg);
        }
        if(audio){
          await nativeQcResources(db,this.store,context);
          await nativeQcWrites(db,context,[...production.receipt.artifacts,...post.receipt.artifacts,...evidence,
            {object_key:audio.transcript_object_key,sha256:audio.transcript_sha256}]);
          const transcript=await originalNativeTranscript(db,this.store,context,audio.asr_submission_id,audio.source_write_id);
          requireThat(transcript.file_sha256===audio.transcript_sha256,'REVIEW_AUDIO_SOURCE_REVOKED','提交时原转写已变化',410);
          for(const item of [...production.receipt.artifacts,...post.receipt.artifacts,...evidence])
            requireThat(sha256(await this.store.get(item.object_key,512_000_000))===item.sha256,
            'REVIEW_EVIDENCE_CHANGED','声音审查文件在封存前已变化',503);
        }
        if(videoBundle){
          await nativeQcWrites(db,context,[...production.receipt.artifacts,...post.receipt.artifacts,...evidence]);
          for(const item of [...production.receipt.artifacts,...post.receipt.artifacts,...evidence])
            requireThat(sha256(await this.store.get(item.object_key,512000000))===item.sha256,'REVIEW_EVIDENCE_CHANGED','视频编辑候选或封存文件已变化',503);
        }
        if(sampling){
          await nativeQcWrites(db,context,[...production.receipt.artifacts,...post.receipt.artifacts,...evidence]);
          for(const item of [...production.receipt.artifacts,...post.receipt.artifacts,...evidence])
            requireThat(sha256(await this.store.get(item.object_key,512000000))===item.sha256,'REVIEW_EVIDENCE_CHANGED','变化取帧候选或封存文件在提交前已变化',503);
          const contract=evidence.find(e=>e.kind==='CONTRACT')!;verifySamplingEvidence(packet,evidence,await this.store.get(contract.object_key,30000000));
        }
        requireThat(await unsettledOrderCalls(db, context) === 0, 'QC_PAID_CALL_UNRESOLVED', '提交时仍有未决付费调用', 409);
        for (const old of [production, post]) {
          const current = await operationArtifacts(db, context, old.operation.phase);
          requireThat(current.operation.id === old.operation.id && current.operation.manifest_hash === old.operation.manifest_hash,
            'REVIEW_OUTPUTS_CHANGED', '候选媒体阶段已更新，需重新封存审查包', 409);
          await productionIdentity(db, context, current.operation);
        }
        const existing = (await db.query<{ data: DTO<'ReviewPacket'> }>('SELECT data FROM review_packets WHERE tenant_id=$1 AND qc_stage_id=$2', [context.tenantId, lease.id])).rows[0];
        if (existing) requireThat(existing.data.packet_hash === packet.packet_hash, 'REVIEW_PACKET_CHANGED', '当前阶段已有不同封存包', 503);
        else {
          await insert(db, 'review_packets', { id: packetId, tenant_id: context.tenantId, order_id: context.orderId, qc_stage_id: lease.id,
            snapshot_hash: context.snapshotHash, output_set_hash: packet.output_set_hash, packet_hash: packet.packet_hash,
            state: 'SEALED', data: packet, private: { hash_algorithm: REVIEW_HASH_ALGORITHM, production_operation_id: production.operation.id, post_operation_id: post.operation.id } });
          for (const row of evidence) await insert(db, 'review_evidence', { ...row, tenant_id: context.tenantId, packet_id: packetId, order_id: context.orderId });
          for (const artifact of post.receipt.artifacts) await insert(db, 'qc_decisions', { id: id('qc'), tenant_id: context.tenantId,
            order_id: context.orderId, artifact_id: artifact.id, ruleset_version: policy, decision: 'PASS',
            data: { packet_id: packetId, packet_hash: packet.packet_hash, sha256: artifact.sha256, inspection: artifact.spec.inspection,
              checked: ['FULL_DECODE', 'EXACT_SLOTS', 'SPEC', 'SOLD_PROVENANCE', 'RESOURCE_LICENSE', 'FULL_TIMELINE_EVIDENCE',
                ...(sampling?['FROZEN_RGB_TILE_SCAN','ALL_DETECTED_CHANGE_NEIGHBORS','ORIGINAL_VISUAL_CAPACITY']:[]),
                ...(audio?['FULL_NATIVE_TRACK','ORIGINAL_SETTLED_ASR','RECONSTRUCTED_NATIVE_MIX','CAPTION_TIMECODE_FRAMES']:[]),
                ...(videoEdit?['ORIGINAL_VIDEO_SELECTION','CAPTION_TIMELINE','AUDIO_MODE','ACTUAL_FIRST_FRAME_COVER']:[])],
              semantic_review: 'PENDING',...(audio||videoBundle?.files.some(f=>f.kind==='NATIVE_AUDIO')?{independent_listening:'REQUIRED'}:{}) } });
        }
        await db.query(`UPDATE stage_runs SET private=private||jsonb_build_object('review_packet_id',$3::text,'packet_hash',$4::text)
          WHERE tenant_id=$1 AND id=$2`, [context.tenantId, lease.id, packetId, packet.packet_hash]);
      };
    } catch(error){
      if(error instanceof TechnicalMediaDefect&&earlyQcRoute(context)&&!context.repair&&lease.attempt===1)
        await recordEarlyQcDefect(this.pool,this.cfg,this.store,context,lease,production.receipt,post.receipt,error);
      throw error;
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
  private checkSources(context: ExecutionContext, production: MediaReceipt, post: MediaReceipt): void {
    const creative = context.contract.creative;
    for (const p of production.artifacts) {
      const expected = p.spec.kind === 'image' ? [creative.image_slots.find(s => s.slot_id === p.slot_id)!.asset_id]
        : [...new Set(creative.shots.map(s => s.asset_id))].sort();
      requireThat(hash(p.spec.source_asset_ids) === hash(expected) && p.spec.source_artifact_ids.length === 0,
        'REVIEW_PROVENANCE_MISSING', '制作产物未绑定原订单商品照片', 503);
    }
    for (const p of post.artifacts) {
      const original = production.artifacts.find(s => s.slot_id === p.slot_id);
      requireThat(p.spec.kind === 'copy' ? p.spec.source_asset_ids.length === 0 && p.spec.source_artifact_ids.length === 0
        : original && hash(p.spec.source_asset_ids) === hash(original.spec.source_asset_ids) && hash(p.spec.source_artifact_ids) === hash([original.id]),
      'REVIEW_PROVENANCE_MISSING', '后期产物来源不属于完整原制作检查点', 503);
    }
  }
}
