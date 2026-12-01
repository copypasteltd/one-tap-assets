import {it,expect,afterEach,vi} from 'vitest';
import {mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import sharp from 'sharp';
import {plusVideoFixture} from '../helpers/plus-video';
import {withFixtureLease} from '../helpers/lease';
import type {DTO} from '../../src/shared/contracts/types';
import type {FrozenContract} from '../../src/worker/compiler/snapshot';
import {plusVideoBinding} from '../../src/shared/domain/plus-video';
import {PlusVideoMediaPipeline} from '../../src/worker/media/plus-video';
import {operationArtifacts,type PrivateArtifact} from '../../src/worker/media/artifacts';
import {inspectImage} from '../../src/worker/media/photo-pipeline';
import type {ObjectStorage} from '../../src/api/storage/storage';
import {inspectVideo,nativeCommand} from '../../src/worker/media/native';
import {claimStage,completeStage,failStage} from '../../src/worker/queue/leases';
import {executionContext} from '../../src/worker/compiler/order-context';
import {readEarlyQcSource} from '../../src/worker/repair/early-qc';
import {validateRepairPlanningResult} from '../../src/worker/repair/planning';
import {currentReviewPacket} from '../../src/worker/review/context';
import {insert} from '../../src/api/db/store';
import {id,hash,sha256} from '../../src/api/lib/crypto';
const active:Awaited<ReturnType<typeof plusVideoFixture>>[]=[];
afterEach(async()=>{vi.restoreAllMocks();for(const f of active.splice(0))await f.close();});
async function setup(kind:'video'|'copy'='video',options:{sourceHasAudio?:boolean;audioMode?:'MUTE'|'PRESERVE';allowance?:boolean;inheritsAi?:boolean}={}){
 const f=await plusVideoFixture({technicalRepair:true,repairAllowance:options.allowance!==false,sourceWidth:320,sourceHeight:480,sourceHasAudio:options.sourceHasAudio??true,inheritsAi:options.inheritsAi??false});active.push(f);
 const originalStep=f.step;
 f.step=async name=>{try{await originalStep(name);}catch(error){
  const rows=(await f.db.pool.query("SELECT tool_name,state,data->>'error_code' AS code FROM agent_tool_intents WHERE state IN ('FAILED','CANCELLED') ORDER BY created_at DESC LIMIT 5")).rows;
  console.log(JSON.stringify({synthetic_stage:name,synthetic_tool_failures:rows}));throw error;}};
 const session=await f.connect(false,true),access=session.access_token,native=f.buyer.accessToken;
 let response=await f.call('/plus/video-drafts','POST',{order_id:f.originalId,deliverable_id:f.artifactId},access);expect(response.statusCode,response.body).toBe(200);
 let draft=response.json().data as DTO<'PlusVideoDraft'>;
 const settings:DTO<'PlusVideoSettings'>={...draft.settings,canvas:{width:640,height:960},crop:{x:.05,y:.05,width:.9,height:.9},title:'蓝色随行杯',
  trim:{start_frame:30,end_frame:90},audio_mode:options.audioMode??'MUTE',captions:[{start_frame:0,end_frame:30,text:'蓝色杯身',kind:'ON_SCREEN_COPY'},{start_frame:32,end_frame:60,text:'带盖随行',kind:'ON_SCREEN_COPY'}]};
 response=await f.call('/plus/video-drafts/'+draft.draft_id,'PUT',{expected_revision:1,settings},access);expect(response.statusCode,response.body).toBe(200);draft=response.json().data;
 response=await f.call('/plus/video-drafts/'+draft.draft_id+'/render-plans','POST',{expected_revision:draft.revision,variant_id:'minimal-clean.photo-layout',variant_version:'3.1.0'},access);expect(response.statusCode,response.body).toBe(200);
 let request=response.json().data as DTO<'PlusVideoRenderPlan'>;await f.step('PLAN');
 response=await f.call('/plus/video-render-plans/'+request.request_id,'GET',undefined,native);expect(response.statusCode,response.body).toBe(200);request=response.json().data;
 response=await f.call('/quotes','POST',{plan_id:request.plan.plan_id,plan_hash:request.plan.plan_hash},native);expect(response.statusCode,response.body).toBe(201);
 response=await f.call('/orders','POST',{quote_id:response.json().data.quote_id,channel:'alipay'},native);expect(response.statusCode,response.body).toBe(201);
 const order=await f.pay(response.json().data as DTO<'Order'>),orderId=order.order_id;
 const stored=(await f.db.pool.query('SELECT private,budget_micro,deadline_at FROM orders WHERE id=$1',[orderId])).rows[0],contract=stored.private.contract as FrozenContract,binding=plusVideoBinding(contract.source)!;
 expect(contract.repair_ceiling_micro).toBe(options.allowance===false?0:250000);
 await f.step('PRODUCTION');
 const proto=PlusVideoMediaPipeline.prototype as unknown as {post(...args:any[]):Promise<PrivateArtifact[]>;artifact(...args:any[]):Promise<PrivateArtifact>};
 const original=proto.post,checker=vi.spyOn(PlusVideoMediaPipeline.prototype,'verify').mockResolvedValue(undefined);
 const faulty=vi.spyOn(proto,'post').mockImplementation(async function(this:typeof proto,...args:any[]){
  const artifacts=await original.apply(this,args),target=artifacts.find(a=>a.spec.kind===kind)!;let bytes:Buffer,spec=target.spec;
  if(kind==='copy'){bytes=Buffer.from('Synthetic wrong Plus video copy');spec={...spec,inspection:{kind:'copy',bytes:bytes.length,encoding:'utf-8'}};}
  else{const directory=join(f.cfg.runtimeRoot,'test-plus-video-fault',id('attempt'));await mkdir(directory,{recursive:true});
   try{const input=join(directory,'original.mp4'),path=join(directory,'wrong-frames.mp4');await writeFile(input,await f.store.get(target.object_key),{flag:'wx'});
    await nativeCommand(f.cfg,process.env.FFMPEG_PATH?.trim()||'ffmpeg',['-v','error','-nostdin','-threads','2','-i',input,'-map','0:v:0','-an','-frames:v','59','-c:v','libx264','-threads','2','-pix_fmt','yuv420p','-r','30','-movflags','+faststart',path],{cwd:directory,timeoutMs:60000});
    bytes=await readFile(path);spec={...spec,inspection:await inspectVideo(f.cfg,path)};
   }finally{await rm(directory,{recursive:true,force:true});}
  }
  const changed=await this.artifact(args[0],args[1],target.slot_id,bytes,spec,args[4]);return artifacts.map(a=>a.id===target.id?changed:a);
 });
 try{await f.step('POST');}finally{faulty.mockRestore();checker.mockRestore();}
 const lease=(await claimStage(f.db.pool,id('plus_video_qc'),['QC']))!,code=kind==='video'?'PLUS_VIDEO_SPEC_INVALID':'MEDIA_COPY_MISMATCH';
 await expect(withFixtureLease(f.db.pool,lease,s=>f.services.QC.handle(lease,s),f.controller.signal)).rejects.toMatchObject({code});
 const frozen=(await f.db.pool.query('SELECT private FROM stage_runs WHERE id=$1',[lease.id])).rows[0].private.early_qc_defect;
 if(binding.source_has_audio&&settings.audio_mode==='PRESERVE')expect(frozen).toBeUndefined();
 else{expect(frozen.proof.version).toBe('YPCC-EARLY-QC-4');expect(frozen.proof.plus_video).toMatchObject({binding_hash:hash(binding),settings_hash:hash(settings),trim_hash:hash(settings.trim),captions_hash:hash(settings.captions),requires_listening:false});}
 return {...f,orderId,lease,code,settings,binding,contract,frozen,stored,request};
}
it.each([{kind:'video' as const,sourceHasAudio:true,audioMode:'MUTE' as const,inheritsAi:false},{kind:'copy' as const,sourceHasAudio:false,audioMode:'PRESERVE' as const,inheritsAi:false},{kind:'copy' as const,sourceHasAudio:true,audioMode:'MUTE' as const,inheritsAi:true}])(
 'rebuilds silent Plus video $kind with original source audio=$sourceHasAudio and $audioMode, inherited AI=$inheritsAi without new supplier/listening purchase',async({kind,sourceHasAudio,audioMode,inheritsAi})=>{
 const f=await setup(kind,{sourceHasAudio,audioMode,inheritsAi}),db=f.db.pool,signal=f.controller.signal;
 expect((await db.query('SELECT id FROM review_packets WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
 await expect(db.query("UPDATE stage_runs SET private=private-'early_qc_defect' WHERE id=$1",[f.lease.id])).rejects.toThrow('immutable');
 await failStage(db,f.lease,f.code,(tx,l,c)=>f.coordinator.afterStageFailure(tx,l,c));
 const context=await executionContext(db,f.buyer.principal.tenantId,f.orderId,f.lease.input_hash),proof=await readEarlyQcSource(db,context,f.lease.id);
 expect(proof.plus_video!.source_sha256).toBe(f.binding.source_sha256);expect((await db.query('SELECT generation_nodes FROM repair_cost_authorizations WHERE order_id=$1',[f.orderId])).rows[0].generation_nodes).toEqual([]);
 const planning=(await claimStage(db,id('video_repair_plan'),['REPAIR_PLAN']))!,changed=structuredClone(f.contract.creative);changed.scene+=' unauthorized';
 await expect(validateRepairPlanningResult(db,f.buyer.principal.tenantId,f.orderId,f.lease.input_hash,planning.id,changed)).rejects.toMatchObject({code:'EARLY_QC_PLAN_CHANGED'});
 await completeStage(db,planning,await withFixtureLease(db,planning,s=>f.services.REPAIR_PLAN!.handle(planning,s),signal));
 for(const name of ['PRODUCTION','POST','QC','REVIEW_FACTS','REVIEW_STYLE'] as const){await f.step(name);expect(f.listenCount()).toBe(0);}
 const deliver=(await claimStage(db,id('video_deliver'),['DELIVER']))!,candidate=await executionContext(db,f.buyer.principal.tenantId,f.orderId,f.lease.input_hash,deliver.id),packet=await currentReviewPacket(db,candidate);
 expect(hash(candidate.contract.creative)).toBe(hash(f.contract.creative));expect(hash(plusVideoBinding(candidate.contract.source))).toBe(hash(f.binding));expect(packet.state).toBe('PASSED');expect(packet.reports).toHaveLength(2);
 expect(packet.outputs.find(o=>o.slot_id===proof.target_slot_ids[0])!.sha256).not.toBe(proof.artifact_sha256);
 const evidence=(await db.query('SELECT kind,data,object_key FROM review_evidence WHERE packet_id=$1',[packet.packet_id])).rows;
 expect(evidence.filter(e=>['NATIVE_AUDIO','FINAL_AUDIO','TRANSCRIPT'].includes(e.kind))).toHaveLength(0);
 const script=JSON.parse((await f.store.get(evidence.find(e=>e.kind==='CAPTION_SCRIPT').object_key)).toString('utf8'));expect(script.captions).toEqual(f.settings.captions);
 const refs=evidence.filter(e=>e.data.purpose==='PLUS_VIDEO_SOURCE_REFERENCE');expect(refs.length).toBeGreaterThan(0);expect(refs.every(e=>e.data.source_sha256===f.binding.source_sha256)).toBe(true);
 if(inheritsAi){
  const receipt=(await operationArtifacts(db,candidate,'POST')).receipt,cover=receipt.artifacts.find(a=>a.spec.kind==='image')!,video=receipt.artifacts.find(a=>a.spec.kind==='video')!;
  expect(cover.spec.ai_disclosure!.video_first_frame).toEqual({version:'YPCC-VIDEO-FIRST-FRAME-1',video_sha256:video.sha256,video_disclosure_hash:hash(video.spec.ai_disclosure),frame_index:0});
  const original=await f.store.get(cover.object_key),patch=await sharp({create:{width:8,height:8,channels:3,background:'red'}}).png().toBuffer();
  const altered=await sharp(original).composite([{input:patch,left:620,top:940}]).png().toBuffer();
  const forged=structuredClone(receipt),changed=forged.artifacts.find(a=>a.id===cover.id)!;changed.sha256=sha256(altered);changed.spec.inspection=await inspectImage(altered);
  changed.spec.ai_disclosure={...changed.spec.ai_disclosure!,output_sha256:changed.sha256};
  const store=new Proxy(f.store,{get(target,key){if(key==='get')return async(name:string,max?:number)=>name===cover.object_key?altered:target.get(name,max);const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}}) as ObjectStorage;
  const directory=join(f.cfg.runtimeRoot,'test-forged-ai-cover',id('check'));await mkdir(directory,{recursive:true});
  try{await expect(new PlusVideoMediaPipeline(db,f.cfg,store).verify(candidate,forged,directory,signal,new Set([cover.id]))).rejects.toMatchObject({code:'PLUS_VIDEO_COVER_CHANGED'});}
  finally{await rm(directory,{recursive:true,force:true});}
  const stale=structuredClone(receipt);stale.artifacts.find(a=>a.id===cover.id)!.spec.ai_disclosure!.video_first_frame!.video_sha256='0'.repeat(64);
  const second=join(f.cfg.runtimeRoot,'test-stale-ai-cover',id('check'));await mkdir(second,{recursive:true});
  try{await expect(new PlusVideoMediaPipeline(db,f.cfg,f.store).verify(candidate,stale,second,signal,new Set([cover.id]))).rejects.toMatchObject({code:'AI_DISCLOSURE_PROOF_INVALID'});}
  finally{await rm(second,{recursive:true,force:true});}
 }
 const commit=await withFixtureLease(db,deliver,s=>f.services.DELIVER.handle(deliver,s),signal);
 if(kind==='video'){await f.store.put(f.binding.source_object_key,Buffer.from('Synthetic changed parent video'),'video/mp4');await expect(completeStage(db,deliver,commit)).rejects.toMatchObject({code:'PLUS_SOURCE_BYTES_CHANGED'});
  expect((await db.query('SELECT id FROM delivery_manifests WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);await f.store.put(f.binding.source_object_key,f.sourceVideo,'video/mp4');}
 await completeStage(db,deliver,commit);
 const delivered=await f.call('/orders/'+f.orderId+'/deliverables','GET',undefined,f.buyer.accessToken);expect(delivered.statusCode,delivered.body).toBe(200);const pack=delivered.json().data as DTO<'Deliverables'>;
 const directory=join(f.cfg.runtimeRoot,'test-video-repaired',id('verify'));await mkdir(directory,{recursive:true});try{
  const artifacts=(await db.query('SELECT id,object_key FROM artifacts WHERE order_id=$1',[f.orderId])).rows,video=pack.items.find(i=>i.kind==='video')!,cover=pack.items.find(i=>i.kind==='image')!;
  const bytes=await f.store.get(artifacts.find(a=>a.id===video.deliverable_id).object_key),path=join(directory,'final.mp4');await writeFile(path,bytes);
  expect(sha256(bytes)).toBe(video.sha256);expect(await inspectVideo(f.cfg,path)).toMatchObject({width:640,height:960,frames:60,fps:30,hasAudio:false,audioCodec:null});
  if(inheritsAi){const spec=(await db.query('SELECT spec_json FROM artifacts WHERE id=$1',[video.deliverable_id])).rows[0].spec_json;
   expect(spec.ai_disclosure).toMatchObject({contract_hash:hash(f.contract.ai_disclosure_contract),output_sha256:video.sha256,frames_checked:60});}
  const first=join(directory,'first.png');await nativeCommand(f.cfg,process.env.FFMPEG_PATH?.trim()||'ffmpeg',['-v','error','-nostdin','-threads','2','-i',path,'-frames:v','1','-threads','1',first],{cwd:directory,timeoutMs:30000});
  expect(await sharp(await f.store.get(artifacts.find(a=>a.id===cover.deliverable_id).object_key)).raw().toBuffer()).toEqual(await sharp(await readFile(first)).raw().toBuffer());
 }finally{await rm(directory,{recursive:true,force:true});}
 const order=(await db.query('SELECT private,budget_micro,deadline_at,fulfillment_state FROM orders WHERE id=$1',[f.orderId])).rows[0];expect(order.fulfillment_state).toBe('DELIVERED');
 expect(hash(order.private.contract)).toBe(hash(f.contract));expect(order.budget_micro).toBe(f.stored.budget_micro);expect(order.deadline_at).toEqual(f.stored.deadline_at);
 expect(hash((await f.call('/orders/'+f.originalId+'/deliverables','GET',undefined,f.buyer.accessToken)).json().data)).toBe(hash(f.pack));
 expect(f.listenCount()).toBe(0);expect((await db.query('SELECT id FROM provider_submissions WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
 expect((await db.query('SELECT repair_rounds FROM render_jobs WHERE order_id=$1',[f.orderId])).rows[0].repair_rounds).toBe(1);
},180000);

it.each(['UNKNOWN_COST','SOURCE_CHANGED','CANDIDATE_CHANGED','SOURCE_REVOKED','NO_ALLOWANCE','EXHAUSTED','PRESERVE_AUDIO'] as const)(
 'refuses silent Plus video technical reconstruction under %s without extra supplier or listening authority',async mode=>{
 const f=await setup('copy',{allowance:mode!=='NO_ALLOWANCE',audioMode:mode==='PRESERVE_AUDIO'?'PRESERVE':'MUTE'}),db=f.db.pool;
 if(mode==='UNKNOWN_COST')await insert(db,'budget_reservations',{id:id('reserve'),tenant_id:f.buyer.principal.tenantId,order_id:f.orderId,intent_key:id('unknown'),amount_micro:1,currency:'CNY',rate_snapshot:{},state:'UNKNOWN'});
 if(mode==='SOURCE_CHANGED')await f.store.put(f.binding.source_object_key,Buffer.from('Synthetic parent video changed before grant'),'video/mp4');
 if(mode==='CANDIDATE_CHANGED'){const row=(await db.query('SELECT object_key FROM artifacts WHERE id=$1',[f.frozen.proof.artifact_id])).rows[0];await f.store.put(row.object_key,Buffer.from('Synthetic candidate changed'),'text/plain');}
 if(mode==='SOURCE_REVOKED')await db.query('UPDATE orders SET private=private||$2::jsonb WHERE id=$1',[f.originalId,JSON.stringify({media_revoked:true})]);
 if(mode==='EXHAUSTED')await db.query('UPDATE render_jobs SET repair_rounds=1 WHERE order_id=$1',[f.orderId]);
 await failStage(db,f.lease,f.code,(tx,l,c)=>f.coordinator.afterStageFailure(tx,l,c));
 expect((await db.query('SELECT id FROM repair_cost_authorizations WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
 expect((await db.query('SELECT id FROM stage_runs WHERE job_id=$1 AND attempt=2',[f.lease.job_id])).rowCount).toBe(0);
 expect((await db.query('SELECT repair_rounds FROM render_jobs WHERE order_id=$1',[f.orderId])).rows[0].repair_rounds).toBe(mode==='EXHAUSTED'?1:0);
 expect((await db.query('SELECT id FROM refunds WHERE order_id=$1',[f.orderId])).rowCount).toBe(1);
 expect(f.listenCount()).toBe(0);expect((await db.query('SELECT id FROM provider_submissions WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
 if(mode==='UNKNOWN_COST')expect((await db.query("SELECT id FROM budget_reservations WHERE order_id=$1 AND state='UNKNOWN'",[f.orderId])).rowCount).toBe(1);
 if(mode==='PRESERVE_AUDIO')expect(f.frozen).toBeUndefined();
},120000);
it('checks original video before starting the repair planning role after authorization',async()=>{
 const f=await setup('copy'),db=f.db.pool;
 await failStage(db,f.lease,f.code,(tx,l,c)=>f.coordinator.afterStageFailure(tx,l,c));
 const plan=(await claimStage(db,id('video_preflight'),['REPAIR_PLAN']))!,launches=f.launcher.launches;
 await f.store.put(f.binding.source_object_key,Buffer.from('Synthetic parent video changed after grant'),'video/mp4');
 await expect(withFixtureLease(db,plan,s=>f.services.REPAIR_PLAN!.handle(plan,s),f.controller.signal)).rejects.toMatchObject({code:'PLUS_SOURCE_BYTES_CHANGED'});
 expect(f.launcher.launches).toBe(launches);expect(f.listenCount()).toBe(0);expect((await db.query('SELECT id FROM provider_submissions WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
 expect((await db.query('SELECT id FROM delivery_manifests WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
},120000);
