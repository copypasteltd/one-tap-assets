import {beforeAll,afterAll,afterEach,it,expect,vi} from 'vitest';
import {mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {testDatabase,type TestDatabase} from '../helpers/database';
import {mediaFixture} from '../helpers/media';
import {syntheticSse} from '../helpers/codex';
import {FixtureLauncher} from '../helpers/role-launcher';
import {withFixtureLease} from '../helpers/lease';
import {buildApp} from '../../src/api/app';
import {id,hash,sha256} from '../../src/api/lib/crypto';
import type {DTO} from '../../src/shared/contracts/types';
import {CodexRuntimeAdapter} from '../../src/worker/codex/runtime';
import {MediaStageService} from '../../src/worker/codex/media-stage';
import {ToolConsumer} from '../../src/worker/tool-gateway/consumer';
import {productionTools} from '../../src/worker/tool-gateway/production-tools';
import {claimStage,completeStage} from '../../src/worker/queue/leases';
import {enqueueStage} from '../../src/worker/queue/enqueue';
import {QualityControlService,verifySealedEvidence} from '../../src/worker/review/qc';
import {executionContext} from '../../src/worker/compiler/order-context';
import {packetImages,packetMaterial} from '../../src/worker/review/context';
import {PhotoMediaPipeline} from '../../src/worker/media/photo-pipeline';
import {inspectVideo,nativeCommand} from '../../src/worker/media/native';
import type {PrivateArtifact} from '../../src/worker/media/artifacts';
import {freezeReviewSampling} from '../../src/worker/review/sampling-policy';
import {verifySamplingEvidence} from '../../src/worker/review/sampling-evidence';
let db:TestDatabase;const active:{close:()=>Promise<void>}[]=[];
beforeAll(async()=>{db=await testDatabase();});afterEach(async()=>{vi.restoreAllMocks();for(const f of active.splice(0))await f.close();});afterAll(async()=>{await db?.close();});
async function prepared(maxImages=100){
 const f=await mediaFixture(db,{configureContract:async c=>{c.runtime_binding!.admission.review_vision!.max_images=maxImages;freezeReviewSampling(c);}});
 const controller=new AbortController(),app=await buildApp({cfg:f.cfg,pool:db.pool,inferenceHttp:async()=>({status:200,headers:{'content-type':'text/event-stream'},bytes:syntheticSse(f.admission),json:()=>null})});
 await app.listen({host:'127.0.0.1',port:0});const address=app.server.address();if(!address||typeof address==='string')throw new Error('Missing synthetic local listener');f.cfg.publicBaseUrl='https://localhost:'+address.port;
 const consumer=new ToolConsumer(db.pool,id('tools'),productionTools(db.pool,f.cfg,f.store)).run(controller.signal),launcher=new FixtureLauncher(),service=new MediaStageService(db.pool,f.cfg,new CodexRuntimeAdapter(db.pool,f.cfg,launcher));
 active.push({close:async()=>{controller.abort();await consumer;await app.close();await db.pool.query("UPDATE stage_runs SET state='CANCELLED',lease_owner=NULL,lease_expires_at=NULL WHERE scope_id=$1 AND state IN ('READY','RUNNING','CLAIMED','UNKNOWN')",[f.orderId]);}});
 await completeStage(db.pool,f.lease,await withFixtureLease(db.pool,f.lease,s=>service.handle(f.lease,s),controller.signal));
 const post=(await claimStage(db.pool,id('post'),['POST']))!;
 const proto=PhotoMediaPipeline.prototype as unknown as {post(...args:any[]):Promise<PrivateArtifact[]>;artifact(...args:any[]):Promise<PrivateArtifact>},original=proto.post;
 const patched=vi.spyOn(proto,'post').mockImplementation(async function(this:typeof proto,...args:any[]){const artifacts=await original.apply(this,args),video=artifacts.find(a=>a.spec.kind==='video')!;
  const directory=join(f.cfg.runtimeRoot,'test-risk-candidate',id('patch'));await mkdir(directory,{recursive:true});
  try{const input=join(directory,'original.mp4'),output=join(directory,'local-change.mp4');await writeFile(input,await f.store.get(video.object_key),{flag:'wx'});
   await nativeCommand(f.cfg,process.env.FFMPEG_PATH?.trim()||'ffmpeg',['-v','error','-nostdin','-threads','2','-filter_threads','1','-i',input,'-vf',"drawbox=x=360:y=640:w=90:h=160:color=red:t=fill:enable='eq(n,15)'",'-an','-c:v','libx264','-threads','2','-crf','0','-pix_fmt','yuv420p',output],{cwd:directory,timeoutMs:30000});
   const bytes=await readFile(output),spec={...video.spec,inspection:await inspectVideo(f.cfg,output)};
   const replacement=await this.artifact(args[0],args[1],video.slot_id,bytes,spec,args[4]);return artifacts.map(a=>a.id===video.id?replacement:a);
  }finally{await rm(directory,{recursive:true,force:true});}
 });
 try{await completeStage(db.pool,post,await withFixtureLease(db.pool,post,s=>service.handle(post,s),controller.signal));}finally{patched.mockRestore();}
 const stageId=await enqueueStage(db.pool,{tenantId:f.p.tenantId,scopeType:'ORDER',scopeId:f.orderId,name:'QC',inputHash:f.snapshotHash,deadlineAt:f.snapshot.deadline_at,jobId:f.lease.job_id!,dependencies:[post.id]}),qcLease=(await claimStage(db.pool,id('qc'),['QC']))!;
 expect(qcLease.id).toBe(stageId);return{...f,controller,launcher,qcLease,qc:new QualityControlService(db.pool,f.cfg,f.store)};
}
it('seals a new-sold policy and actual local-change PNGs under the original snapshot and feeds every selected image to read-only review inputs',async()=>{
 const f=await prepared();expect(f.snapshot.review_sampling_hash).toBe(hash(f.contract.review_sampling));
 const commit=await withFixtureLease(db.pool,f.qcLease,s=>f.qc.handle(f.qcLease,s),f.controller.signal);
 const originalVideo=(await db.pool.query("SELECT a.object_key,a.sha256 FROM artifacts a JOIN media_operations m ON m.tenant_id=a.tenant_id AND m.id=a.media_operation_id WHERE a.order_id=$1 AND m.phase='POST' AND a.spec_json->>'kind'='video'",[f.orderId])).rows[0];
 const originalVideoBytes=await f.store.get(originalVideo.object_key);
 try{await f.store.put(originalVideo.object_key,Buffer.from('synthetic changed after scan'),'video/mp4');
  await expect(completeStage(db.pool,f.qcLease,commit)).rejects.toMatchObject({code:'REVIEW_EVIDENCE_CHANGED'});
  expect((await db.pool.query('SELECT id FROM review_packets WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
 }finally{await f.store.put(originalVideo.object_key,originalVideoBytes,'video/mp4');}
 await completeStage(db.pool,f.qcLease,commit);
 const packet=(await db.pool.query('SELECT data FROM review_packets WHERE qc_stage_id=$1',[f.qcLease.id])).rows[0].data as DTO<'ReviewPacket'>;
 expect(packet.state).toBe('SEALED');expect(packet.reports).toEqual([]);expect(packet.publication_decision).toBe('PENDING');
 const evidence=await verifySealedEvidence(db.pool,f.store,packet),frames=evidence.filter(r=>r.kind==='VIDEO_FRAME').sort((a,b)=>a.frame_index!-b.frame_index!);
 for(const n of [0,14,15,16,29])expect(frames.some(f=>f.frame_index===n)).toBe(true);
 const contractRow=evidence.find(r=>r.kind==='CONTRACT')!,original=await f.store.get(contractRow.object_key),c=JSON.parse(original.toString());
 expect(c.review_sampling).toEqual(f.contract.review_sampling);expect(c.sampling_evidence).toHaveLength(1);expect(c.sampling_evidence[0].proof.changes.some((r:{index:number})=>r.index===15)).toBe(true);
 const context=await executionContext(db.pool,f.p.tenantId,f.orderId,f.snapshotHash),images=await packetImages(db.pool,f.store,context,packet),material=await packetMaterial(db.pool,f.store,packet);
 expect(images.length).toBe(packet.original_assets.length+evidence.filter(r=>['VIDEO_FRAME','CANDIDATE_IMAGE'].includes(r.kind)).length);expect(images.some(i=>i.sha256===frames.find(r=>r.frame_index===15)!.sha256)).toBe(true);expect(material).toBeTruthy();
 const dropped=evidence.filter(r=>r.id!==frames.find(r=>r.frame_index===15)!.id);expect(()=>verifySamplingEvidence(packet,dropped,original)).toThrowError(expect.objectContaining({code:'REVIEW_CHANGE_PROOF_INVALID'}));
 const downgraded=structuredClone(c);delete downgraded.snapshot.review_sampling_hash;delete downgraded.review_sampling;delete downgraded.sampling_evidence;
 expect(()=>verifySamplingEvidence(packet,evidence,Buffer.from(JSON.stringify(downgraded)))).toThrowError(expect.objectContaining({code:'REVIEW_CHANGE_PROOF_INVALID'}));
 const changed=structuredClone(c);changed.sampling_evidence=[];expect(()=>verifySamplingEvidence(packet,evidence,Buffer.from(JSON.stringify(changed)))).toThrowError(expect.objectContaining({code:'REVIEW_CHANGE_PROOF_INVALID'}));
 expect((await db.pool.query('SELECT private FROM orders WHERE id=$1',[f.orderId])).rows[0].private.contract).toEqual(f.contract);expect((await db.pool.query('SELECT id FROM delivery_manifests WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
 const saved=await f.store.get(frames.find(r=>r.frame_index===15)!.object_key);try{await f.store.put(frames.find(r=>r.frame_index===15)!.object_key,Buffer.from('synthetic-tamper'),'image/png');await expect(verifySealedEvidence(db.pool,f.store,packet)).rejects.toMatchObject({code:'REVIEW_EVIDENCE_CHANGED'});}finally{await f.store.put(frames.find(r=>r.frame_index===15)!.object_key,saved,'image/png');}
},120000);
it('rejects the complete changed visual set when the original sold image limit is insufficient, without publishing a packet, buying again or extending the deadline',async()=>{
 const f=await prepared(1),before=(await db.pool.query('SELECT budget_micro,deadline_at,private FROM orders WHERE id=$1',[f.orderId])).rows[0],launches=f.launcher.launches;
 await expect(withFixtureLease(db.pool,f.qcLease,s=>f.qc.handle(f.qcLease,s),f.controller.signal)).rejects.toMatchObject({code:'REVIEW_CHANGE_VISION_CAPACITY'});
 expect((await db.pool.query('SELECT budget_micro,deadline_at,private FROM orders WHERE id=$1',[f.orderId])).rows[0]).toEqual(before);expect(f.launcher.launches).toBe(launches);
 expect((await db.pool.query('SELECT id FROM review_packets WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);expect((await db.pool.query('SELECT id FROM provider_submissions WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
},120000);
