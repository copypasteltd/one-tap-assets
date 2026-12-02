import {mkdir,open,rm,mkdtemp} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import type {Config} from '../../api/config.js';
import {hash,sha256} from '../../api/lib/crypto.js';
import {requireThat} from '../../api/lib/errors.js';
import {nativeCommand} from '../media/native.js';
import {extractEvidenceFrames,requiredEvidenceFrameIndices,type EvidenceFrame,type EvidenceRange} from './evidence.js';
import {checkedSampling,CHANGE_FRAME_POLICY,CHANGE_RANGE_POLICY,type ReviewSamplingContract} from './sampling-policy.js';
import {analyzeFrameChanges,type FrameChange} from './frame-changes.js';
export interface SamplingFrame{index:number;time_ms:number;sha256:string}
export interface ChangeSamplingProof{
 version:'YPCC-CHANGE-SAMPLING-PROOF-1';policy_hash:string;source_sha256:string;source_frames:number;range:EvidenceRange;
 scan_frames:number;scan_sha256:string;required_indices:number[];changes:FrameChange[];risk_indices:number[];frames:SamplingFrame[];proof_hash:string;
}
export const changeSamplingPolicy=(range?:EvidenceRange)=>range?CHANGE_RANGE_POLICY:CHANGE_FRAME_POLICY;
function sealProof(body:Omit<ChangeSamplingProof,'proof_hash'>):ChangeSamplingProof{return{...body,proof_hash:hash(body)};}
async function bounded(path:string,max:number){const h=await open(path,'r');try{
 const before=await h.stat();requireThat(before.isFile()&&before.size<=max,'REVIEW_EVIDENCE_LIMIT','取帧扫描文件超出原容量',422);
 const buffer=Buffer.alloc(before.size+1);let n=0;while(n<buffer.length){const r=await h.read(buffer,n,buffer.length-n,n);if(!r.bytesRead)break;n+=r.bytesRead;}const after=await h.stat();
 requireThat(n===before.size&&after.size===before.size&&after.mtimeMs===before.mtimeMs&&after.ctimeMs===before.ctimeMs,'REVIEW_CHANGE_SCAN_INCOMPLETE','取帧扫描文件在读取时变化',503);return buffer.subarray(0,n);
 }finally{await h.close();}}
async function sourceDigest(path:string,alive:()=>void){const h=await open(path,'r');try{
 const before=await h.stat();requireThat(before.isFile()&&before.size<=512000000,'REVIEW_EVIDENCE_LIMIT','视频来源超过原处理上界',422);
 const digest=createHash('sha256'),buffer=Buffer.alloc(65536);let n=0;while(n<=before.size){alive();const r=await h.read(buffer,0,Math.min(buffer.length,before.size+1-n),n);if(!r.bytesRead)break;digest.update(buffer.subarray(0,r.bytesRead));n+=r.bytesRead;}const after=await h.stat();
 requireThat(n===before.size&&after.size===before.size&&after.mtimeMs===before.mtimeMs&&after.ctimeMs===before.ctimeMs,'REVIEW_CHANGE_SOURCE_CHANGED','视频来源在扫描时变化',503);return digest.digest('hex');
 }finally{await h.close();}}
/** New-sold-policy path only. Legacy extraction remains byte-for-byte available. */
export async function extractChangeAwareFrames(cfg:Config,videoPath:string,directory:string,sourceFrames:number,boundaries:number[],deadlineAt:string,signal:AbortSignal,rawPolicy:ReviewSamplingContract,range?:EvidenceRange):Promise<{frames:EvidenceFrame[];proof:ChangeSamplingProof}>{
 const policy=checkedSampling(rawPolicy,rawPolicy.plan_hash),required=requiredEvidenceFrameIndices(sourceFrames,boundaries,range),start=range?.start_frame??0,end=range?.end_frame??sourceFrames,frames=end-start;
 const alive=()=>requireThat(!signal.aborted&&Date.parse(deadlineAt)>Date.now(),'REVIEW_CHANGE_SCAN_INTERRUPTED','取帧扫描已取消或超过原截止',409);alive();
 requireThat(frames<=policy.max_scan_frames&&frames*policy.width*policy.height*3<=policy.max_scan_bytes,'REVIEW_CHANGE_SCAN_CAPACITY','完整确认范围超出原扫描容量',422);
 await mkdir(directory,{recursive:true});const scan=await mkdtemp(join(directory,'change-scan-'));
 try{const sourceHash=await sourceDigest(videoPath,alive),output=join(scan,'frames.rgb');
  const trim=range?'trim=start_frame='+start+':end_frame='+end+',setpts=PTS-STARTPTS,':'';
  await nativeCommand(cfg,process.env.FFMPEG_PATH?.trim()||'ffmpeg',['-hide_banner','-loglevel','error','-xerror','-nostdin','-n','-threads','2','-filter_threads','1','-protocol_whitelist','file,pipe','-i',videoPath,'-map','0:v:0','-an',
   '-vf',trim+'scale=96:96:flags=bilinear,format=rgb24','-fps_mode','passthrough','-frames:v',String(frames+1),'-pix_fmt','rgb24','-f','rawvideo',output],
   {cwd:scan,timeoutMs:Math.max(1,Math.min(120000,Date.parse(deadlineAt)-Date.now())),signal});alive();
  const rgb=await bounded(output,policy.max_scan_bytes),analysis=analyzeFrameChanges(rgb,frames,start,policy,alive),selected=[...new Set([...required,...analysis.risk_indices])].sort((a,b)=>a-b);
  requireThat(selected.length<=policy.max_evidence_frames,'REVIEW_EVIDENCE_LIMIT','固定与变化证据超出原容量，禁止抽稀',422);
  const images=await extractEvidenceFrames(cfg,videoPath,join(directory,'selected-frames'),sourceFrames,selected,deadlineAt,signal,range);alive();
  requireThat(await sourceDigest(videoPath,alive)===sourceHash,'REVIEW_CHANGE_SOURCE_CHANGED','扫描与取帧之间源视频已变化',503);
  const proof=sealProof({version:'YPCC-CHANGE-SAMPLING-PROOF-1',policy_hash:hash(policy),source_sha256:sourceHash,source_frames:sourceFrames,range:{start_frame:start,end_frame:end},
   scan_frames:frames,scan_sha256:sha256(rgb),required_indices:required,changes:analysis.changes,risk_indices:analysis.risk_indices,frames:images.map(f=>({index:f.index,time_ms:f.timeMs,sha256:sha256(f.bytes)}))});
  verifyChangeSamplingProof(proof,policy,sourceHash,sourceFrames,boundaries,proof.frames,range);return{frames:images,proof};
 }finally{await rm(scan,{recursive:true,force:true});}
}
/** Verify the retained producer's closure and selected actual PNGs, not an
 * independent semantic claim or a rerun of a discarded thumbnail stream. */
export function verifyChangeSamplingProof(proof:ChangeSamplingProof,rawPolicy:ReviewSamplingContract,sourceHash:string,sourceFrames:number,boundaries:number[],frames:SamplingFrame[],range?:EvidenceRange):void{
 const policy=checkedSampling(rawPolicy,rawPolicy.plan_hash),start=range?.start_frame??0,end=range?.end_frame??sourceFrames;
 const fail=(ok:unknown)=>requireThat(ok,'REVIEW_CHANGE_PROOF_INVALID','变化补采样证明与原范围或实际证据不一致',503);
 fail(proof&&typeof proof==='object');const{proof_hash,...body}=proof;fail(hash(body)===proof_hash&&proof.version==='YPCC-CHANGE-SAMPLING-PROOF-1'&&proof.policy_hash===hash(policy)&&proof.source_sha256===sourceHash
  &&proof.source_frames===sourceFrames&&hash(proof.range)===hash({start_frame:start,end_frame:end})&&proof.scan_frames===end-start&&proof.scan_frames<=policy.max_scan_frames&&/^[a-f0-9]{64}$/.test(proof.scan_sha256));
 const required=requiredEvidenceFrameIndices(sourceFrames,boundaries,range);fail(hash(proof.required_indices)===hash(required)&&Array.isArray(proof.changes)&&proof.changes.length<=policy.max_scan_frames);
 const risk=new Set<number>();let previous=start;
 for(const change of proof.changes){fail(Number.isSafeInteger(change.index)&&change.index>previous&&change.index<end);previous=change.index;
  for(const tiles of [change.adjacent_tiles,change.anchor_tiles])fail(Array.isArray(tiles)&&tiles.length<=36&&new Set(tiles).size===tiles.length&&tiles.every(t=>Number.isInteger(t)&&t>=0&&t<36));
  fail(change.adjacent_tiles.length+change.anchor_tiles.length>0);for(let n=Math.max(start,change.index-1);n<=Math.min(end-1,change.index+1);n++)risk.add(n);
 }
 fail(hash(proof.risk_indices)===hash([...risk].sort((a,b)=>a-b))&&hash(proof.frames)===hash(frames)&&frames.length>0&&frames.length<=policy.max_evidence_frames);
 for(const[i,f]of frames.entries())fail(Number.isSafeInteger(f.index)&&f.index>=start&&f.index<end&&(!i||f.index>frames[i-1]!.index)&&f.time_ms===Math.round(f.index*1000/30)&&/^[a-f0-9]{64}$/.test(f.sha256));
 fail([...required,...risk].every(n=>frames.some(f=>f.index===n)));
}
