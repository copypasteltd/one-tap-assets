import {it,expect} from 'vitest';
import {variant,rawProfile} from '../helpers/fixtures';
import {hash,addSeconds} from '../../src/api/lib/crypto';
import {derivePlusVideoSource,type PlusVideoBinding} from '../../src/shared/domain/plus-video';
import {basePlan} from '../../src/worker/compiler/plan';
import {earlyQcProof,earlyQcRoute,earlyQcNeedsSourceCheck} from '../../src/worker/repair/early-qc';
import {TechnicalMediaDefect} from '../../src/worker/media/technical-defect';
import type {ExecutionContext} from '../../src/worker/compiler/order-context';
import type {StageLease} from '../../src/worker/queue/leases';
import type {MediaReceipt,PrivateArtifact} from '../../src/worker/media/artifacts';
function fixture(audio:boolean,mode:'MUTE'|'PRESERVE',ai=false){
 const base=variant(),settings={crop:{x:.05,y:.05,width:.9,height:.9},canvas:{width:640,height:960},title:'蓝色杯',brand:'',facts:[],trim:{start_frame:30,end_frame:90},audio_mode:mode,
  captions:[{start_frame:0,end_frame:30,text:'蓝色杯身',kind:'ON_SCREEN_COPY' as const}]};
 const b:PlusVideoBinding={version:'YPCC-PLUS-VIDEO-1',draft_id:'synthetic-video-draft',draft_revision:2,settings,settings_hash:hash(settings),
  source_order_id:'synthetic-parent',source_product_id:'synthetic-product',source_manifest_id:'synthetic-manifest',source_manifest_revision:1,source_manifest_hash:'a'.repeat(64),
  source_artifact_id:'synthetic-video',source_sha256:'b'.repeat(64),source_bytes:100,source_width:320,source_height:480,source_object_key:'synthetic/video.mp4',
  source_contract_hash:'c'.repeat(64),source_expires_at:addSeconds(3600),inherits_ai:ai,base_source_hash:hash(base),source_frames:120,source_fps:30,source_has_audio:audio,source_inspection_hash:'d'.repeat(64),
  pricing:{amount_fen:300,version:'SYNTHETIC-1',budget_micro:10000000,listening_model_version_id:audio&&mode==='PRESERVE'?'synthetic-listening':null}};
 const source=derivePlusVideoSource(base,b),plan=basePlan(rawProfile(),source);
 const context={tenantId:'synthetic-tenant',orderId:'synthetic-order',snapshotHash:'e'.repeat(64),contract:{source,creative:plan},
  snapshot:{engine:'PHOTO_LAYOUT',audio_policy:{speech_mode:'NONE',music_license_ids:[]},outputs:[{slot_id:'plus-video',kind:'video'}]}} as unknown as ExecutionContext;
 const lease={id:'synthetic-qc',tenant_id:context.tenantId,scope_type:'ORDER',scope_id:context.orderId,stage_name:'QC',attempt:1,input_hash:context.snapshotHash,fencing_token:'1'} as StageLease;
 const artifact={id:'synthetic-candidate',slot_id:'plus-video',sha256:'f'.repeat(64),spec:{kind:'video',phase:'PRODUCTION'}} as PrivateArtifact;
 const production:MediaReceipt={version:'YPCC-MEDIA-1',phase:'PRODUCTION',operation_id:'production',snapshot_hash:context.snapshotHash,input_hash:'a'.repeat(64),artifacts:[artifact]};
 return {context,lease,artifact,production,post:{...production,phase:'POST' as const,operation_id:'post'},b};
}
it.each([{audio:true,mode:'MUTE' as const,ai:false},{audio:false,mode:'PRESERVE' as const,ai:false},{audio:true,mode:'MUTE' as const,ai:true}])('freezes silent video v4 range/captions/audio mode and source without inference or generation authority: $audio/$mode/AI=$ai',({audio,mode,ai})=>{
 const f=fixture(audio,mode,ai),proof=earlyQcProof(f.context,f.lease,f.production,f.post,new TechnicalMediaDefect(f.artifact.id,f.artifact.slot_id,'PRODUCTION','PLUS_VIDEO_SPEC_INVALID'));
 expect(earlyQcRoute(f.context)).toBe(true);expect(earlyQcNeedsSourceCheck(f.context)).toBe(true);expect(proof.version).toBe('YPCC-EARLY-QC-4');
 expect(proof.generated).toBeUndefined();expect(proof.plus_image).toBeUndefined();expect(proof.plus_video).toMatchObject({binding_hash:hash(f.b),source_sha256:f.b.source_sha256,settings_hash:f.b.settings_hash,
  trim_hash:hash(f.b.settings.trim),captions_hash:hash(f.b.settings.captions),audio_mode:mode,source_has_audio:audio,requires_listening:false});
 expect(()=>earlyQcProof(f.context,{...f.lease,attempt:2},f.production,f.post,new TechnicalMediaDefect(f.artifact.id,f.artifact.slot_id,'PRODUCTION','PLUS_VIDEO_SPEC_INVALID')))
  .toThrowError(expect.objectContaining({code:'EARLY_QC_NOT_REPAIRABLE'}));
 const changed=structuredClone(f.context);(changed.contract.source.creative_components.plus_video as PlusVideoBinding).settings.trim.start_frame=31;
 expect(()=>earlyQcRoute(changed)).toThrowError(expect.objectContaining({code:'PLUS_VIDEO_BINDING_INVALID'}));
});
it('never grants silent technical reconstruction to preserved source audio or an unsupported error',()=>{
 const f=fixture(true,'PRESERVE');expect(earlyQcRoute(f.context)).toBe(false);
 expect(()=>earlyQcProof(f.context,f.lease,f.production,f.post,new TechnicalMediaDefect(f.artifact.id,f.artifact.slot_id,'PRODUCTION','MEDIA_CONTRACT_FAILED')))
  .toThrowError(expect.objectContaining({code:'EARLY_QC_NOT_REPAIRABLE'}));
 const mute=fixture(true,'MUTE');expect(()=>earlyQcProof(mute.context,mute.lease,mute.production,mute.post,new TechnicalMediaDefect(mute.artifact.id,mute.artifact.slot_id,'PRODUCTION','AI_DISCLOSURE_FRAME_COUNT_INVALID')))
  .toThrowError(expect.objectContaining({code:'EARLY_QC_NOT_REPAIRABLE'}));
});
