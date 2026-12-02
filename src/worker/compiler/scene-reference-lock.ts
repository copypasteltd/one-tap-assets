import Ajv2020 from 'ajv/dist/2020.js';
import type {FrozenContract} from './snapshot.js';
import type {CreativePlan} from './plan.js';
import {creativePlanHash,validateCreativePlan} from './plan.js';
import {hash} from '../../api/lib/crypto.js';
import {requireThat} from '../../api/lib/errors.js';
export const SCENE_REFERENCE_VERSION='YPCC-SILENT-SCENE-REFERENCE-1' as const;
export interface SceneReferenceLock{
 version:typeof SCENE_REFERENCE_VERSION;plan_hash:string;source_hash:string;profile_hash:string;identity_lock_hash:string;photo_set_hash:string;
 engine:'PER_SHOT_AI'|'REFERENCE_FILM';scene:string;reference_mode:'INDEPENDENT_FULL_FRAME';character_policy:'NO_ADDITIONAL_PEOPLE';fps:30;target_frames:number;
 shots:{shot_id:string;start_frame:number;end_frame:number;overlap_frames:number;original_asset_id:string;evidence_ids:string[];camera:'HOLD'|'PUSH'|'PAN';intent:string;reference_operation:string}[];
 images:{slot_id:string;original_asset_id:string;evidence_ids:string[]}[];content_hash:string;
}
const ref={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'},digest={type:'string',pattern:'^[a-f0-9]{64}$'},text={type:'string',minLength:1,maxLength:2000},int={type:'integer',minimum:0,maximum:3600},exact=(properties:Record<string,unknown>)=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const shape=exact({version:{const:SCENE_REFERENCE_VERSION},plan_hash:digest,source_hash:digest,profile_hash:digest,identity_lock_hash:digest,photo_set_hash:digest,engine:{enum:['PER_SHOT_AI','REFERENCE_FILM']},scene:text,reference_mode:{const:'INDEPENDENT_FULL_FRAME'},character_policy:{const:'NO_ADDITIONAL_PEOPLE'},fps:{const:30},target_frames:{type:'integer',minimum:1,maximum:3600},shots:{type:'array',minItems:1,maxItems:100,items:exact({shot_id:ref,start_frame:int,end_frame:int,overlap_frames:int,original_asset_id:ref,evidence_ids:{type:'array',maxItems:100,uniqueItems:true,items:ref},camera:{enum:['HOLD','PUSH','PAN']},intent:text,reference_operation:{type:'string',pattern:'^reference:[A-Za-z0-9._-]{1,128}$'}})},images:{type:'array',minItems:0,maxItems:100,items:exact({slot_id:ref,original_asset_id:ref,evidence_ids:{type:'array',maxItems:100,uniqueItems:true,items:ref}})},content_hash:digest});
const valid=new Ajv2020({strict:false,allErrors:true}).compile<SceneReferenceLock>(shape);
export function sceneReferenceEligible(c:FrozenContract):boolean{
 const s=c.source;return ['PER_SHOT_AI','REFERENCE_FILM'].includes(s.engine)&&s.audio_policy.speech==='none'&&!s.audio_policy.preserve_native_speech&&!c.creative.character_version_id&&!c.creative.native_voice_id&&!s.creative_components.plus_render&&!s.creative_components.plus_video&&!s.creative_components.community_direction;
}
export function deriveSceneReferenceLock(c:FrozenContract,plan:CreativePlan=c.creative):SceneReferenceLock{
 requireThat(sceneReferenceEligible(c),'SCENE_REFERENCE_SCOPE_INVALID','场景参考锁只用于本版无人物无声生成路线',422);validateCreativePlan(plan,c.profile,c.source);
 const body={version:SCENE_REFERENCE_VERSION,plan_hash:c.plan_hash,source_hash:hash(c.source),profile_hash:c.profile.profile_hash,identity_lock_hash:c.identity_lock_hash,photo_set_hash:c.photo_set_hash,
 engine:c.source.engine as SceneReferenceLock['engine'],scene:plan.scene,reference_mode:'INDEPENDENT_FULL_FRAME' as const,character_policy:'NO_ADDITIONAL_PEOPLE' as const,fps:30 as const,target_frames:plan.target_frames,
 shots:plan.shots.map(s=>({shot_id:s.shot_id,start_frame:s.start_frame,end_frame:s.end_frame,overlap_frames:s.overlap_frames,original_asset_id:s.asset_id,evidence_ids:[...s.evidence_ids],camera:s.camera,intent:s.intent,reference_operation:c.source.engine==='PER_SHOT_AI'?'reference:'+s.shot_id:'reference:film'})),
 images:plan.image_slots.map(s=>({slot_id:s.slot_id,original_asset_id:s.asset_id,evidence_ids:[...s.evidence_ids]}))};const result={...body,content_hash:hash(body)};requireThat(valid(result),'SCENE_REFERENCE_LOCK_INVALID','原场景参考锁结构或容量不符合本版范围',422);return result;
}
/** Only new quote creation calls freeze. Ordinary reads never upgrade old orders. */
export function freezeSceneReferences(c:FrozenContract):void{
 requireThat(!c.scene_reference_lock,'SCENE_REFERENCE_ALREADY_FROZEN','原场景参考锁不能再次冻结',409);
 if(!sceneReferenceEligible(c))return;requireThat(creativePlanHash(c.creative)===c.plan_hash,'PLAN_CHANGED','场景锁必须绑定原完整已确认清单',409);c.scene_reference_lock=deriveSceneReferenceLock(c);
}
export function frozenSceneReferences(c:FrozenContract,plan:CreativePlan=c.creative):SceneReferenceLock|undefined{
 const lock=c.scene_reference_lock;if(lock===undefined)return undefined;
 requireThat(valid(lock)&&hash(lock)===hash(deriveSceneReferenceLock(c,plan)),'SCENE_REFERENCE_LOCK_CHANGED','原场景、镜头来源、时序或参考映射发生变化',503);return lock;
}
