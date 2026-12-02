import {hash} from '../../api/lib/crypto.js';
import {requireThat} from '../../api/lib/errors.js';
import type {FrozenContract,Snapshot} from '../compiler/snapshot.js';
import type {DTO} from '../../shared/contracts/types.js';
import type {ReviewEvidence} from './qc.js';
import {checkedSampling} from './sampling-policy.js';
import {verifyChangeSamplingProof,type ChangeSamplingProof} from './change-evidence.js';
import {validatePlusVideoSettings,type PlusVideoBinding} from '../../shared/domain/plus-video.js';
export interface SamplingEvidence{purpose:'OUTPUT_VIDEO'|'PLUS_VIDEO_SOURCE_REFERENCE';artifact_id:string|null;boundaries:number[];proof:ChangeSamplingProof}
/** A sealed producer closure, not an independent rerun of scene/subject semantics. */
export function verifySamplingEvidence(packet:DTO<'ReviewPacket'>,rows:ReviewEvidence[],contractBytes:Buffer):void{
 const c=JSON.parse(contractBytes.toString('utf8')) as {snapshot:Snapshot;review_sampling?:FrozenContract['review_sampling'];sampling_evidence?:SamplingEvidence[];outputs:{artifact_id:string;slot_id:string;sha256:string;spec:{kind:string;inspection:{frames?:number}}}[];plus_video?:{binding:unknown}};
 requireThat(c.snapshot&&hash(c.snapshot)===packet.snapshot_hash,'REVIEW_CHANGE_PROOF_INVALID','封存合同不能移除或更换原快照采样规则',503);
 const digest=c.snapshot.review_sampling_hash;if(!digest){requireThat(!c.review_sampling&&!c.sampling_evidence,'REVIEW_CHANGE_PROOF_INVALID','历史审查包不能补写新采样证明',503);return;}
 const policy=checkedSampling(c.review_sampling,c.snapshot.plan_hash);
 requireThat(hash(c.snapshot)===packet.snapshot_hash&&hash(policy)===digest&&Array.isArray(c.sampling_evidence),'REVIEW_CHANGE_PROOF_INVALID','封存采样策略不符合原快照',503);
 requireThat(Array.isArray(c.outputs)&&c.outputs.length===packet.outputs.length&&new Set(c.outputs.map(a=>a.artifact_id)).size===c.outputs.length
  &&packet.outputs.every(o=>c.outputs.some(a=>a.artifact_id===o.asset_id&&a.slot_id===o.slot_id&&a.sha256===o.sha256
    &&c.snapshot.outputs.some(slot=>slot.slot_id===a.slot_id&&slot.kind===a.spec.kind))),'REVIEW_CHANGE_PROOF_INVALID','补采样不能遗漏原清单中的视频或替换槽位',503);
 const outputs=c.outputs.filter(a=>a.spec.kind==='video'),source=c.plus_video?.binding as PlusVideoBinding|undefined;
 if(source){requireThat(source.version==='YPCC-PLUS-VIDEO-1'&&source.settings_hash===hash(source.settings),'REVIEW_CHANGE_PROOF_INVALID','原选段补采样缺少冻结来源',503);validatePlusVideoSettings(source.settings,source.source_frames);}
 requireThat(c.sampling_evidence.length===outputs.length+(source?1:0),'REVIEW_CHANGE_PROOF_INVALID','完整视频或原选段的补采样证明缺失',503);
 const seen=new Set<string>();
 for(const item of c.sampling_evidence){
  const name=item.purpose+':'+item.artifact_id;requireThat(!seen.has(name)&&Array.isArray(item.boundaries)&&item.boundaries.length<=2000&&item.boundaries.every(n=>Number.isSafeInteger(n)&&n>=0),'REVIEW_CHANGE_PROOF_INVALID','补采样来源或边界不完整',503);seen.add(name);
  let sha:string,frames:number,range:undefined|{start_frame:number;end_frame:number},selected:ReviewEvidence[],required:number[];
  if(item.purpose==='OUTPUT_VIDEO'){
   const a=outputs.find(a=>a.artifact_id===item.artifact_id);requireThat(a&&Number.isSafeInteger(a.spec.inspection.frames)&&packet.outputs.some(o=>o.asset_id===a.artifact_id&&o.sha256===a.sha256),'REVIEW_CHANGE_PROOF_INVALID','补采样没有绑定实际交付视频',503);
   sha=a.sha256;frames=a.spec.inspection.frames!;required=c.snapshot.timeline.shots.flatMap(s=>[s.start_frame,s.end_frame-1]);
   selected=rows.filter(r=>r.kind==='VIDEO_FRAME'&&r.artifact_id===a.artifact_id);
  }else{
   requireThat(item.purpose==='PLUS_VIDEO_SOURCE_REFERENCE'&&item.artifact_id===null&&source,'REVIEW_CHANGE_PROOF_INVALID','原片补采样来源不匹配',503);
   sha=source.source_sha256;frames=source.source_frames;range=source.settings.trim;required=[range.start_frame,range.end_frame-1];
   selected=rows.filter(r=>r.kind==='CANDIDATE_IMAGE'&&r.data.purpose==='PLUS_VIDEO_SOURCE_REFERENCE');
  }
  requireThat(required.every(n=>item.boundaries.includes(n)||(range&&(n===range.start_frame||n===range.end_frame-1))),'REVIEW_CHANGE_PROOF_INVALID','补采样未包含原分镜或选段边界',503);
  const refs=selected.sort((a,b)=>a.frame_index!-b.frame_index!).map(r=>({index:r.frame_index!,time_ms:r.time_ms!,sha256:r.sha256}));
  verifyChangeSamplingProof(item.proof,policy,sha,frames,item.boundaries,refs,range);
 }
}
export function assertSamplingVisualBudget(contract:FrozenContract,images:number,totalBytes:number):void{
 const vision=contract.runtime_binding?.admission.review_vision,cc=contract.codex_contract,limits=contract.runtime_binding?.limits;
 requireThat(vision&&limits&&images<=vision.max_images&&totalBytes<=vision.max_total_image_bytes
  &&images*vision.tokens_per_image_bound+contract.runtime_binding!.admission.input_overhead_tokens<Math.min(cc.max_input_tokens,limits.max_input_tokens),
  'REVIEW_CHANGE_VISION_CAPACITY','全部固定与变化画面超出原视觉或Token预算，禁止抽稀或增购',422);
}
