import {it,expect} from 'vitest';
import sharp from 'sharp';
import {mkdir,rm} from 'node:fs/promises';
import {resolve} from 'node:path';
import {PhotoMediaPipeline,PHOTO_PIPELINE_VERSION,inspectImage} from '../../src/worker/media/photo-pipeline';
import {TechnicalMediaDefect} from '../../src/worker/media/technical-defect';
import {earlyQcProof,earlyQcRoute,type EarlyQcGeneratedSource} from '../../src/worker/repair/early-qc';
import type {ExecutionContext} from '../../src/worker/compiler/order-context';
import type {MediaReceipt,PrivateArtifact} from '../../src/worker/media/artifacts';
import type {StageLease} from '../../src/worker/queue/leases';
import {sha256,hash} from '../../src/api/lib/crypto';
import type {ObjectStorage} from '../../src/api/storage/storage';
import type {Config} from '../../src/api/config';
function fixture(){
 const context={tenantId:'fixture',orderId:'fixture-order',ownerId:'fixture-owner',snapshotHash:'a'.repeat(64),photoVersionId:'fixture-photos',
  snapshot:{engine:'PHOTO_LAYOUT',deadline_at:new Date(Date.now()+60000).toISOString(),plan_hash:'b'.repeat(64),identity_lock_hash:'c'.repeat(64),resource_versions:[],
   outputs:[{slot_id:'image',kind:'image',count:1,width:100,height:100}],audio_policy:{speech_mode:'NONE',music_license_ids:[]},timeline:{target_frames:30}},
  contract:{source:{creative_components:{}},creative:{copy:'original sold copy'}}} as unknown as ExecutionContext;
 const files=new Map<string,Buffer>(),store={get:async(k:string)=>files.get(k)!} as ObjectStorage;
 const root=resolve('runtime/checks/2026-12-01/early-qc-unit');
 const pipeline=new PhotoMediaPipeline({} as never,{runtimeRoot:root} as Config,store);
 const lease={scope_type:'ORDER',scope_id:context.orderId,tenant_id:context.tenantId,stage_name:'QC',attempt:1,id:'fixture-qc',fencing_token:'1',input_hash:context.snapshotHash} as StageLease;
 const receipt=(a:PrivateArtifact):MediaReceipt=>({version:'YPCC-MEDIA-1',phase:'PRODUCTION',snapshot_hash:context.snapshotHash,input_hash:'d'.repeat(64),operation_id:'fixture-operation',artifacts:[a]});
 return {context,files,pipeline,root,lease,receipt};
}
it('locates actual wrong-size PNG only after its source and hash match',async()=>{
 const f=fixture();await mkdir(f.root,{recursive:true});try{
  const bytes=await sharp({create:{width:80,height:100,channels:3,background:'#2675a4'}}).png().toBuffer();
  f.files.set('owned/file.png',bytes);const a:PrivateArtifact={id:'wrong-size',slot_id:'image',object_key:'owned/file.png',sha256:sha256(bytes),
   spec:{phase:'PRODUCTION',kind:'image',snapshot_hash:f.context.snapshotHash,plan_hash:f.context.snapshot.plan_hash,
    identity_lock_hash:f.context.snapshot.identity_lock_hash,renderer_version:PHOTO_PIPELINE_VERSION,resource_bindings:[],source_asset_ids:[],source_artifact_ids:[],inspection:await inspectImage(bytes)}};
  const receipt=f.receipt(a);let problem:unknown;
  try{await f.pipeline.verify(f.context,receipt,f.root,new AbortController().signal);}catch(error){problem=error;}
  expect(problem).toBeInstanceOf(TechnicalMediaDefect);expect(problem).toMatchObject({code:'MEDIA_CONTRACT_FAILED',artifactId:a.id,slotId:a.slot_id,phase:'PRODUCTION'});
  const post={...receipt,phase:'POST' as const,operation_id:'fixture-post'},proof=earlyQcProof(f.context,f.lease,receipt,post,problem as TechnicalMediaDefect);
  expect(proof.production_hash).toBe(hash(receipt));expect(proof.target_slot_ids).toEqual(['image']);expect(proof.artifact_sha256).toBe(a.sha256);
  f.files.set(a.object_key,Buffer.from('tampered'));
  await expect(f.pipeline.verify(f.context,receipt,f.root,new AbortController().signal)).rejects.toMatchObject({code:'ARTIFACT_HASH_MISMATCH'});
  f.files.set(a.object_key,bytes);a.spec.renderer_version='changed';
  await expect(f.pipeline.verify(f.context,receipt,f.root,new AbortController().signal)).rejects.toMatchObject({code:'MEDIA_RECEIPT_MISMATCH'});
 }finally{await rm(f.root,{recursive:true,force:true});}
});
it('does not classify byte corruption, unsupported route or second attempt as early technical permission',()=>{
 const f=fixture(),artifact={id:'asset',slot_id:'image',sha256:'e'.repeat(64)} as PrivateArtifact,receipt=f.receipt(artifact),post={...receipt,phase:'POST' as const};
 const error=new TechnicalMediaDefect('asset','image','PRODUCTION','ARTIFACT_HASH_MISMATCH');
 expect(()=>earlyQcProof(f.context,f.lease,receipt,post,error)).toThrowError(expect.objectContaining({code:'EARLY_QC_NOT_REPAIRABLE'}));
 expect(()=>earlyQcProof(f.context,{...f.lease,attempt:2},receipt,post,new TechnicalMediaDefect('asset','image','PRODUCTION','MEDIA_CONTRACT_FAILED'))).toThrow();
 expect(earlyQcRoute({...f.context,snapshot:{...f.context.snapshot,engine:'PER_SHOT_AI'}})).toBe(true);
  expect(earlyQcRoute({...f.context,snapshot:{...f.context.snapshot,audio_policy:{...f.context.snapshot.audio_policy,speech_mode:'NATIVE_ZH'}}})).toBe(false);
 expect(earlyQcRoute({...f.context,snapshot:{...f.context.snapshot,audio_policy:{...f.context.snapshot.audio_policy,music_license_ids:['other']}}})).toBe(false);
});

it.each(['PER_SHOT_AI','REFERENCE_FILM'] as const)('requires explicit frozen generated provenance for the silent %s technical proof',engine=>{
 const f=fixture(),context={...f.context,snapshot:{...f.context.snapshot,engine}};
 const artifact={id:'original-asset',slot_id:'image',sha256:'e'.repeat(64),spec:{phase:'PRODUCTION',kind:'image'}} as PrivateArtifact;
 const production=f.receipt(artifact),post={...production,phase:'POST' as const,operation_id:'original-post'};
 const error=new TechnicalMediaDefect(artifact.id,artifact.slot_id,'PRODUCTION','MEDIA_CONTRACT_FAILED');
 expect(()=>earlyQcProof(context,f.lease,production,post,error)).toThrowError(expect.objectContaining({code:'EARLY_QC_SOURCE_INVALID'}));
 const generated:EarlyQcGeneratedSource={production_stage_id:'original-production-stage',approval:{run_id:'original-reference-run',packet_hash:'1'.repeat(64),report_hash:'2'.repeat(64),
  frames:[{asset_id:'original-reference',sha256:'3'.repeat(64),operation_key:'reference:film'}]},
  sources:[{submission_id:'original-reference',sha256:'3'.repeat(64),operation_key:'reference:film'},{submission_id:'original-video',sha256:'4'.repeat(64),operation_key:'film:original'}]};
 const proof=earlyQcProof(context,f.lease,production,post,error,generated);
 expect(proof.version).toBe('YPCC-EARLY-QC-2');expect(proof.generated).toEqual(generated);expect(proof.target_slot_ids).toEqual(['image']);
 expect(()=>earlyQcProof(f.context,f.lease,production,post,error,generated)).toThrowError(expect.objectContaining({code:'EARLY_QC_SOURCE_INVALID'}));
 expect(()=>earlyQcProof(context,{...f.lease,attempt:2},production,post,error,generated)).toThrowError(expect.objectContaining({code:'EARLY_QC_NOT_REPAIRABLE'}));
 expect(()=>earlyQcProof(context,f.lease,production,post,new TechnicalMediaDefect(artifact.id,artifact.slot_id,'PRODUCTION','MEDIA_INSPECTION_MISMATCH'),generated))
  .toThrowError(expect.objectContaining({code:'EARLY_QC_NOT_REPAIRABLE'}));
});
