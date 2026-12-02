import {it,expect} from 'vitest';
import {analyzeFrameChanges} from '../../src/worker/review/frame-changes';
import {samplingContract,checkedSampling,freezeReviewSampling,frozenReviewSampling} from '../../src/worker/review/sampling-policy';
import {verifyChangeSamplingProof,type ChangeSamplingProof} from '../../src/worker/review/change-evidence';
import {assertSamplingVisualBudget} from '../../src/worker/review/sampling-evidence';
import type {FrozenContract} from '../../src/worker/compiler/snapshot';
import {hash,sha256} from '../../src/api/lib/crypto';
const policy=samplingContract('a'.repeat(64)),stride=96*96*3;
function raw(frames:number,at:number,color:number){const bytes=new Uint8Array(frames*stride);for(let n=0;n<frames;n++)bytes.fill(40,n*stride,(n+1)*stride);
 if(at>=0)for(let y=32;y<48;y++)for(let x=32;x<48;x++)for(let c=0;c<3;c++)bytes[at*stride+(y*96+x)*3+c]=color;return bytes;}
it('keeps static and subthreshold thumbnail-domain noise unchanged, and includes changed frame plus both neighbors at every local position',()=>{
 expect(analyzeFrameChanges(raw(60,-1,40),60,0,policy)).toEqual({changes:[],risk_indices:[]});
 expect(analyzeFrameChanges(raw(30,15,42),30,0,policy).changes).toEqual([]);
 for(let at=1;at<29;at++){const r=analyzeFrameChanges(raw(30,at,240),30,120,policy);expect(r.changes.some(c=>c.index===120+at&&c.adjacent_tiles.includes(14))).toBe(true);
  for(const index of [119+at,120+at,121+at])expect(r.risk_indices).toContain(index);expect(r.risk_indices.every(n=>n>=120&&n<150)).toBe(true);}
});
it('checks gradual changes against the same original second anchor',()=>{
 const bytes=raw(30,-1,40);for(let n=0;n<30;n++)for(let y=32;y<48;y++)for(let x=32;x<48;x++){const at=n*stride+(y*96+x)*3;bytes[at]=Math.min(255,40+n*6);bytes[at+1]=40;bytes[at+2]=40;}
 const changes=analyzeFrameChanges(bytes,30,0,policy);expect(changes.changes.some(c=>c.anchor_tiles.length>0&&c.adjacent_tiles.length===0)).toBe(true);
});
it('fails closed on incomplete/extra frame bytes, oversized scan and dense evidence instead of discarding detected frames',()=>{
 for(const bytes of [new Uint8Array(stride-1),new Uint8Array(stride+1)])expect(()=>analyzeFrameChanges(bytes,1,0,policy)).toThrowError(expect.objectContaining({code:'REVIEW_CHANGE_SCAN_INCOMPLETE'}));
 expect(()=>analyzeFrameChanges(new Uint8Array(0),3601,0,policy)).toThrow();
 const bytes=new Uint8Array(902*stride);for(let n=0;n<902;n++)bytes.fill(n%2?255:0,n*stride,(n+1)*stride);
 expect(()=>analyzeFrameChanges(bytes,902,0,policy)).toThrowError(expect.objectContaining({code:'REVIEW_EVIDENCE_LIMIT'}));
});
it('freezes only new video contracts and rejects altered thresholds, changed plan and a known impossible sold scan without upgrading old contracts',()=>{
 const contract={plan_hash:'a'.repeat(64),source:{output_slots:[{kind:'video'}]},creative:{target_frames:60}} as FrozenContract;
 expect(frozenReviewSampling(contract)).toBeNull();freezeReviewSampling(contract);expect(contract.review_sampling).toEqual(policy);const digest=hash(contract);freezeReviewSampling(contract);expect(hash(contract)).toBe(digest);
 for(const value of [{...policy,pixel_delta:47},{...policy,max_evidence_frames:901},{...policy,neighbor_radius:0}])expect(()=>checkedSampling(value,contract.plan_hash)).toThrowError(expect.objectContaining({code:'REVIEW_SAMPLING_CONTRACT_INVALID'}));
 expect(()=>checkedSampling(policy,'b'.repeat(64))).toThrow();expect(()=>freezeReviewSampling({...contract,creative:{target_frames:3601}} as FrozenContract)).toThrowError(expect.objectContaining({code:'REVIEW_CHANGE_SCAN_CAPACITY'}));
 const image={...contract,review_sampling:undefined,source:{output_slots:[{kind:'image'}]}} as unknown as FrozenContract;delete image.review_sampling;freezeReviewSampling(image);expect(image.review_sampling).toBeUndefined();
});
it('closes the exact detected transition set, source and selected PNGs; dropped frames or altered proof cannot certify evidence',()=>{
 const refs=[0,14,15,16,17,29].map(index=>({index,time_ms:Math.round(index*1000/30),sha256:sha256(String(index))}));
 const body={version:'YPCC-CHANGE-SAMPLING-PROOF-1' as const,policy_hash:hash(policy),source_sha256:'b'.repeat(64),source_frames:30,range:{start_frame:0,end_frame:30},scan_frames:30,scan_sha256:'c'.repeat(64),required_indices:[0,29],changes:[{index:15,adjacent_tiles:[14],anchor_tiles:[14]},{index:16,adjacent_tiles:[14],anchor_tiles:[]}],risk_indices:[14,15,16,17],frames:refs};
 const proof:ChangeSamplingProof={...body,proof_hash:hash(body)};expect(()=>verifyChangeSamplingProof(proof,policy,body.source_sha256,30,[],refs)).not.toThrow();
 for(const value of [{...proof,proof_hash:'0'.repeat(64)},{...proof,scan_frames:29},{...proof,risk_indices:[15]},{...proof,source_sha256:'e'.repeat(64)}])expect(()=>verifyChangeSamplingProof(value,policy,body.source_sha256,30,[],refs)).toThrow();
 expect(()=>verifyChangeSamplingProof(proof,policy,body.source_sha256,30,[],refs.filter(f=>f.index!==15))).toThrow();
});
it('retains original per-role image/byte/token upper bounds without granting capacity',()=>{
 const contract={codex_contract:{max_input_tokens:1000},runtime_binding:{admission:{input_overhead_tokens:100,review_vision:{max_images:5,max_total_image_bytes:10000,tokens_per_image_bound:100}},limits:{max_input_tokens:1000}}} as FrozenContract;
 expect(()=>assertSamplingVisualBudget(contract,5,10000)).not.toThrow();for(const [images,bytes]of [[6,10000],[5,10001],[9,1]] as const)expect(()=>assertSamplingVisualBudget(contract,images,bytes)).toThrowError(expect.objectContaining({code:'REVIEW_CHANGE_VISION_CAPACITY'}));
});

it('detects a one-frame chromatic patch even when red and blue have similar luminance',()=>{
 const bytes=raw(30,-1,40);for(let n=0;n<30;n++)for(let y=32;y<48;y++)for(let x=32;x<48;x++){
  const at=n*stride+(y*96+x)*3;bytes[at]=n===15?0:85;bytes[at+1]=0;bytes[at+2]=n===15?255:0;
 }
 const changed=analyzeFrameChanges(bytes,30,0,policy);expect(changed.changes.find(c=>c.index===15)?.adjacent_tiles).toContain(14);
 for(const index of [14,15,16])expect(changed.risk_indices).toContain(index);
});
