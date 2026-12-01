import {it,expect} from 'vitest';
import {referenceRepairPlan,earlyReferenceRoute} from '../../src/worker/repair/early-reference';
import type {ExecutionContext} from '../../src/worker/compiler/order-context';
import type {ReferencePacket} from '../../src/worker/generation/reference-material';
import type {ReferenceReport} from '../../src/worker/generation/reference-report';
function fixture(){
 const context={tenantId:'tenant',orderId:'order',snapshotHash:'a'.repeat(64),snapshot:{engine:'PER_SHOT_AI',audio_policy:{speech_mode:'NONE',music_license_ids:[]},
  outputs:[{slot_id:'poster',kind:'image'},{slot_id:'movie',kind:'video'},{slot_id:'copy',kind:'copy'}]},
  contract:{creative:{shots:[{shot_id:'shot-1'},{shot_id:'shot-2'}]}}} as unknown as ExecutionContext;
 const packet={tenant_id:'tenant',order_id:'order',snapshot_hash:context.snapshotHash,packet_hash:'b'.repeat(64),
  frames:[{asset_id:'reference-1',sha256:'c'.repeat(64),operation_key:'reference:shot-1'},
   {asset_id:'reference-2',sha256:'d'.repeat(64),operation_key:'reference:shot-2'}],anchors:[{anchor_id:'shape'},{anchor_id:'label'}]} as ReferencePacket;
 const report:ReferenceReport={version:'1.0.0',purpose:'REFERENCE_IDENTITY',policy_version:'YPCC-REFERENCE-IDENTITY-1.0.0',report_id:'synthetic-reference-report',
  tenant_id:context.tenantId,order_id:context.orderId,snapshot_hash:context.snapshotHash,identity_lock_hash:'f'.repeat(64),
  run_id:'synthetic-run',thread_id:'synthetic-thread',runtime_process_ref:'SYNTHETIC-NOT-ISOLATED',isolation_evidence_id:'synthetic-isolation',
  checked_asset_ids:packet.frames.map(f=>f.asset_id),packet_hash:packet.packet_hash,verdict:'FAIL',evidence_complete:true,findings:[],frames:packet.frames.map((f,i)=>({asset_id:f.asset_id,sha256:f.sha256,
  verdict:i===0?'FAIL':'PASS',anchors:packet.anchors.map((a,n)=>({anchor_id:a.anchor_id,verdict:i===0&&n===0?'FAIL':'PASS',source_asset_ids:['photo-1'],detail:'synthetic observation'}))}))};
 return {context,packet,report};
}
it('replaces only the failed reference and explicitly separates never-purchased downstream nodes',()=>{
 const f=fixture(),p=referenceRepairPlan(f.context,f.packet,f.report);
 expect(p.target_reference_keys).toEqual(['reference:shot-1']);expect(p.target_slot_ids).toEqual(['movie']);
 expect(p.generation_nodes.filter(n=>n.original_submission_id!==null)).toEqual([{kind:'IMAGE',operation_key:'reference:shot-1',original_submission_id:'reference-1'}]);
 expect(p.generation_nodes.filter(n=>n.original_submission_id===null)).toEqual([
  {kind:'IMAGE',operation_key:'image:poster',original_submission_id:null},{kind:'VIDEO',operation_key:'video:shot-1',original_submission_id:null},
  {kind:'VIDEO',operation_key:'video:shot-2',original_submission_id:null}]);
});
it.each(['UNCERTAIN_FRAME','UNCERTAIN_ANCHOR','INCOMPLETE','UNREADABLE','UNLOCATED','WRONG_HASH','WRONG_OWNER','DUPLICATE_FRAME'] as const)('refuses incomplete, uncertain or conflicting reference evidence: %s',mode=>{
 const f=fixture();
 if(mode==='UNCERTAIN_FRAME')f.report.frames[0]!.verdict='UNCERTAIN';
 if(mode==='UNCERTAIN_ANCHOR')f.report.frames[1]!.anchors[0]!.verdict='UNCERTAIN';
 if(mode==='INCOMPLETE')f.report.evidence_complete=false;
 if(mode==='UNREADABLE')f.report.findings=[{asset_id:'reference-1',code:'UNREADABLE',detail:'synthetic unreadable'}];
 if(mode==='UNLOCATED')f.report.frames.forEach(frame=>{frame.verdict='PASS';frame.anchors.forEach(a=>{a.verdict='PASS';});});
 if(mode==='WRONG_HASH')f.report.frames[0]!.sha256='e'.repeat(64);
 if(mode==='WRONG_OWNER')f.packet.order_id='foreign';
 if(mode==='DUPLICATE_FRAME')f.report.frames[1]=structuredClone(f.report.frames[0]!);
 expect(()=>referenceRepairPlan(f.context,f.packet,f.report)).toThrowError(expect.objectContaining({code:'EARLY_REFERENCE_NOT_REPAIRABLE'}));
});
it('does not grant native-audio or photo pipelines this silent-reference recovery authority',()=>{
 const f=fixture();expect(earlyReferenceRoute(f.context)).toBe(true);
 expect(earlyReferenceRoute({...f.context,snapshot:{...f.context.snapshot,engine:'PHOTO_LAYOUT'}})).toBe(false);
 expect(earlyReferenceRoute({...f.context,snapshot:{...f.context.snapshot,audio_policy:{...f.context.snapshot.audio_policy,speech_mode:'NATIVE_ZH'}}})).toBe(false);
});
