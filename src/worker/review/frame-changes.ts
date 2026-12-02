import {requireThat} from '../../api/lib/errors.js';
import type {ReviewSamplingContract} from './sampling-policy.js';
export interface FrameChange{index:number;adjacent_tiles:number[];anchor_tiles:number[]}
export interface ChangeAnalysis{changes:FrameChange[];risk_indices:number[]}
/** Complete thumbnail-domain scan, not semantic object tracking or OCR. Thresholds
 * compare integer sums; no resize/thinning may discard a detected transition. */
export function analyzeFrameChanges(raw:Uint8Array,frames:number,start:number,policy:ReviewSamplingContract,alive:()=>void=()=>{}):ChangeAnalysis{
 const stride=policy.width*policy.height*policy.channels;
 requireThat(Number.isSafeInteger(frames)&&frames>0&&frames<=policy.max_scan_frames&&Number.isSafeInteger(start)&&start>=0&&raw.length===frames*stride&&raw.length<=policy.max_scan_bytes,
  'REVIEW_CHANGE_SCAN_INCOMPLETE','变化补采样必须覆盖恰好全部确认帧',503);
 const indices=new Set<number>(),changes:FrameChange[]=[];const tw=policy.width/policy.columns,th=policy.height/policy.rows;
 const changedTiles=(a:number,b:number,mean:number,pixels:number):number[]=>{
  const tiles:number[]=[];
  for(let ty=0;ty<policy.rows;ty++)for(let tx=0;tx<policy.columns;tx++){
   let difference=0,changed=0;
   for(let y=ty*th;y<(ty+1)*th;y++)for(let x=tx*tw;x<(tx+1)*tw;x++){
    const at=(y*policy.width+x)*3;let max=0;
    for(let c=0;c<3;c++){const d=Math.abs(raw[a*stride+at+c]!-raw[b*stride+at+c]!);difference+=d;max=Math.max(max,d);}
    if(max>=policy.pixel_delta)changed++;
   }
   if(difference>=mean*tw*th*3&&changed>=pixels)tiles.push(ty*policy.columns+tx);
  }return tiles;
 };
 for(let n=1;n<frames;n++){alive();const anchor=Math.floor((n-1)/30)*30;
  const adjacent=changedTiles(n,n-1,policy.adjacent_mean,policy.adjacent_pixels),anchored=changedTiles(n,anchor,policy.anchor_mean,policy.anchor_pixels);
  if(adjacent.length||anchored.length){changes.push({index:start+n,adjacent_tiles:adjacent,anchor_tiles:anchored});
   for(let at=Math.max(0,n-policy.neighbor_radius);at<=Math.min(frames-1,n+policy.neighbor_radius);at++)indices.add(start+at);
   requireThat(indices.size<=policy.max_evidence_frames,'REVIEW_EVIDENCE_LIMIT','全部变化补证超过原容量，禁止抽稀',422);
  }
 }
 return{changes,risk_indices:[...indices].sort((a,b)=>a-b)};
}
