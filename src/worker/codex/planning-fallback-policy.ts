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
