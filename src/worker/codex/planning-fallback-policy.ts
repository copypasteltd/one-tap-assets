import type {DTO} from '../../shared/contracts/types.js';
import type {VariantSource} from '../../api/modules/catalog.js';
import {requireThat} from '../../api/lib/errors.js';
import {basePlan,validateCreativePlan,type CreativePlan} from '../compiler/plan.js';
import {STYLES} from '../media/layout.js';
export const PLATFORM_PLAN_POLICY='YPCC-PLATFORM-PHOTO-TEXT-FALLBACK-1' as const;
export const PLATFORM_PLAN_REASON='PLATFORM_RULE_TEXT_FALLBACK';
export const PLATFORM_PLAN_NOTICE='文案服务本次未返回有效结果，已依据原有效商品档案使用平台规则整理清单；正式制作、费用确认和独立复核仍按原流程执行。';
export function platformPlanPolicy(source:VariantSource,presetId:string):typeof PLATFORM_PLAN_POLICY|null{
 return Object.hasOwn(STYLES,presetId)&&source.variant_id===presetId+'.photo-layout'&&source.engine==='PHOTO_LAYOUT'&&source.audio_policy.speech==='none'&&!source.audio_policy.preserve_native_speech&&!source.creative_components.community_direction&&!source.creative_components.plus_work&&!source.creative_components.plus_render&&!source.creative_components.plus_video?PLATFORM_PLAN_POLICY:null;
}
/** Neutral platform text, not a second model run or invented product facts. */
export function platformPhotoPlan(profile:DTO<'Profile'>,source:VariantSource,presetId:string):CreativePlan{
 requireThat(platformPlanPolicy(source,presetId)===PLATFORM_PLAN_POLICY&&profile.conflicts.length===0&&profile.observations.some(o=>o.status==='OBSERVED'&&o.evidence_ids.length>0),'PLAN_FALLBACK_SCOPE_INVALID','当前输入或路线不在可信文字回退范围',422);
 const plan=basePlan(profile,source);plan.title='商品实拍';plan.copy='从整体到细节，展示原照片中的商品。';plan.claim_evidence_ids=[];
 plan.image_slots=plan.image_slots.map(s=>({...s,title:'商品实拍'}));plan.shots=plan.shots.map(s=>({...s,intent:'商品实拍',spoken_text:''}));plan.native_voice_id=null;plan.character_version_id=null;
 validateCreativePlan(plan,profile,source);return plan;
}

export const GENERATED_PLAN_POLICY='YPCC-PLATFORM-SILENT-GENERATED-TEXT-FALLBACK-1' as const;
export type PlatformPlanPolicy=typeof PLATFORM_PLAN_POLICY|typeof GENERATED_PLAN_POLICY;
export const GENERATED_PLAN_NOTICE='文案服务本次未返回有效结果，已依据原有效商品档案使用平台规则整理AI生成展示清单；参考画面、正式生成、费用确认和独立复核仍按原流程执行，不将生成画面当作实拍。';
export function platformGeneratedPlanPolicy(source:VariantSource,presetId:string):typeof GENERATED_PLAN_POLICY|null{
 const official:Record<string,string>={'quiet-luxury':'quiet-luxury.ai-detail','fresh-daily':'fresh-daily.ai-scene'};
 return Object.hasOwn(official,presetId)&&source.variant_id===official[presetId]&&source.engine==='PER_SHOT_AI'&&source.audio_policy.speech==='none'&&!source.audio_policy.preserve_native_speech&&source.ai_disclosure_required===true&&!source.creative_components.community_direction&&!source.creative_components.plus_work&&!source.creative_components.plus_render&&!source.creative_components.plus_video?GENERATED_PLAN_POLICY:null;
}
export function selectedPlatformPlanPolicy(source:VariantSource,presetId:string):PlatformPlanPolicy|null{return platformPlanPolicy(source,presetId)??platformGeneratedPlanPolicy(source,presetId);}
export const isPlatformPlanPolicy=(value:unknown):value is PlatformPlanPolicy=>value===PLATFORM_PLAN_POLICY||value===GENERATED_PLAN_POLICY;
export function platformPlanNotice(policy:PlatformPlanPolicy):string{return policy===PLATFORM_PLAN_POLICY?PLATFORM_PLAN_NOTICE:GENERATED_PLAN_NOTICE;}
/** New generated text fallback never invents a photograph, person or spoken claim. */
export function platformGeneratedPlan(profile:DTO<'Profile'>,source:VariantSource,presetId:string):CreativePlan{
 requireThat(platformGeneratedPlanPolicy(source,presetId)===GENERATED_PLAN_POLICY&&profile.conflicts.length===0&&profile.observations.some(o=>o.status==='OBSERVED'&&o.evidence_ids.length>0),'PLAN_FALLBACK_SCOPE_INVALID','当前输入或路线不在无声生成文字回退范围',422);
 const plan=basePlan(profile,source);plan.title='商品展示';plan.copy='以原商品照片为依据整理展示画面；AI生成内容仍须完成参考核验与独立复核。';plan.claim_evidence_ids=[];
 plan.scene='依据原商品照片可见的视角、结构与商品细节，使用中性背景，不引入额外人物或未证实事实。';
 plan.image_slots=plan.image_slots.map(s=>({...s,title:'商品展示'}));plan.shots=plan.shots.map(s=>({...s,intent:'商品展示',spoken_text:''}));plan.native_voice_id=null;plan.character_version_id=null;
 validateCreativePlan(plan,profile,source);return plan;
}
export function platformRulePlan(profile:DTO<'Profile'>,source:VariantSource,presetId:string,policy:PlatformPlanPolicy):CreativePlan{
 requireThat(selectedPlatformPlanPolicy(source,presetId)===policy,'PLAN_FALLBACK_SCOPE_INVALID','平台回退版本与原路线不一致',422);
 return policy===PLATFORM_PLAN_POLICY?platformPhotoPlan(profile,source,presetId):platformGeneratedPlan(profile,source,presetId);
}
