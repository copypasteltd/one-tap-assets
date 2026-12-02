import {hash} from '../../api/lib/crypto.js';
import {requireThat} from '../../api/lib/errors.js';
import type {FrozenContract} from '../compiler/snapshot.js';
export const CHANGE_SAMPLING_VERSION='YPCC-RGB-TILE-CHANGE-1' as const;
export const CHANGE_FRAME_POLICY='YPCC-FULL-TIMELINE-1S-SCENE-025-RGBTILE-1';
export const CHANGE_RANGE_POLICY='YPCC-SELECTED-RANGE-1S-SCENE-025-RGBTILE-1';
export interface ReviewSamplingContract{
 version:typeof CHANGE_SAMPLING_VERSION;plan_hash:string;algorithm:'ADJACENT_AND_SECOND_ANCHOR_RGB_TILES';
 width:96;height:96;channels:3;columns:6;rows:6;scale:'BILINEAR';
 pixel_delta:48;adjacent_mean:12;adjacent_pixels:16;anchor_mean:24;anchor_pixels:32;neighbor_radius:1;
 max_scan_frames:3600;max_scan_bytes:100000000;max_evidence_frames:900;max_evidence_bytes:128000000;
}
export function samplingContract(planHash:string):ReviewSamplingContract{
 requireThat(/^[a-f0-9]{64}$/.test(planHash),'REVIEW_SAMPLING_CONTRACT_INVALID','取帧策略缺少冻结计划摘要',503);
 return{version:CHANGE_SAMPLING_VERSION,plan_hash:planHash,algorithm:'ADJACENT_AND_SECOND_ANCHOR_RGB_TILES',width:96,height:96,channels:3,columns:6,rows:6,scale:'BILINEAR',
  pixel_delta:48,adjacent_mean:12,adjacent_pixels:16,anchor_mean:24,anchor_pixels:32,neighbor_radius:1,max_scan_frames:3600,max_scan_bytes:100000000,max_evidence_frames:900,max_evidence_bytes:128000000};
}
export function checkedSampling(value:unknown,planHash:string):ReviewSamplingContract{
 const expected=samplingContract(planHash);requireThat(hash(value)===hash(expected),'REVIEW_SAMPLING_CONTRACT_INVALID','取帧策略不能改变阈值、容量或原计划绑定',503);return expected;
}
/** Freeze only for a new quote; do not call this when loading paid history. */
export function freezeReviewSampling(contract:FrozenContract):void{
 if(!contract.source.output_slots.some(s=>s.kind==='video'))return;
 requireThat(Number.isSafeInteger(contract.creative.target_frames)&&contract.creative.target_frames>0&&contract.creative.target_frames<=3600,'REVIEW_CHANGE_SCAN_CAPACITY','当前整片变化扫描能力不足，请重新规划，不能下单后抽稀',422);
 const expected=samplingContract(contract.plan_hash);requireThat(!contract.review_sampling||hash(contract.review_sampling)===hash(expected),'REVIEW_SAMPLING_CONTRACT_CHANGED','不能替换已冻结采样策略',503);
 contract.review_sampling=expected;
}
export function frozenReviewSampling(contract:FrozenContract):ReviewSamplingContract|null{
 return contract.review_sampling===undefined?null:checkedSampling(contract.review_sampling,contract.plan_hash);
}
