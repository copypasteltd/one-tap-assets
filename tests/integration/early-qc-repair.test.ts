import {afterAll,beforeAll,afterEach,expect,it,vi} from 'vitest';
import {testDatabase,type TestDatabase} from '../helpers/database.js';
import {mediaFixture} from '../helpers/media.js';
import {syntheticSse} from '../helpers/codex.js';
import {FixtureLauncher} from '../helpers/role-launcher.js';
import {buildApp} from '../../src/api/app.js';
import {hash,id} from '../../src/api/lib/crypto.js';
import {insert} from '../../src/api/db/store.js';
import {CodexRuntimeAdapter} from '../../src/worker/codex/runtime.js';
import {MediaStageService} from '../../src/worker/codex/media-stage.js';
import {ToolConsumer,type ToolHandler} from '../../src/worker/tool-gateway/consumer.js';
import {productionTools} from '../../src/worker/tool-gateway/production-tools.js';
import {reviewTools} from '../../src/worker/tool-gateway/review-tools.js';
import {claimStage,completeStage,failStage,heartbeatStage,type StageLease} from '../../src/worker/queue/leases.js';
import {enqueueStage} from '../../src/worker/queue/enqueue.js';
import {QualityControlService} from '../../src/worker/review/qc.js';
import {ReviewStageService} from '../../src/worker/review/stage.js';
import {PublicationService} from '../../src/worker/review/publication.js';
import {executionContext} from '../../src/worker/compiler/order-context.js';
import {currentReviewPacket} from '../../src/worker/review/context.js';
import {RepairCoordinator} from '../../src/worker/repair/coordinator.js';
import {RepairPlanningService,repairPlanningTools,validateRepairPlanningResult} from '../../src/worker/repair/planning.js';
import {PhotoMediaPipeline} from '../../src/worker/media/photo-pipeline.js';
import type {PrivateArtifact} from '../../src/worker/media/artifacts.js';
import {readEarlyQcSource} from '../../src/worker/repair/early-qc.js';

let db:TestDatabase;
beforeAll(async()=>{db=await testDatabase();});
afterEach(async()=>{vi.restoreAllMocks();await db.pool.query("UPDATE stage_runs SET state='CANCELLED' WHERE state IN ('READY','RUNNING','UNKNOWN','CLAIMED')");});
afterAll(async()=>{await db?.close();});
async function setup(allowance=true){
  const f=await mediaFixture(db,{configureContract:async c=>{
    c.repair_ceiling_micro=allowance?250000:0;c.codex_contract.max_turns_per_role=3;
    c.codex_contract.max_input_tokens=200000;c.runtime_binding!.limits.max_input_tokens=200000;
    c.runtime_binding!.limits.max_requests=12;c.runtime_binding!.limits.max_requests_per_role=3;
  }});
  await insert(db.pool,'payments',{id:id('payment'),tenant_id:f.p.tenantId,order_id:f.orderId,provider:'alipay',merchant_id:'synthetic',
    state:'CONFIRMED',amount_fen:100,intent_key:id('payment_intent'),data:{}});
  const controller=new AbortController();const app=await buildApp({cfg:f.cfg,pool:db.pool,inferenceHttp:async()=>({status:200,
    headers:{'content-type':'text/event-stream'},bytes:syntheticSse(f.admission),json:()=>null})});
  await app.listen({host:'127.0.0.1',port:0});const address=app.server.address();
  if(!address||typeof address==='string')throw new Error('Missing synthetic role test listener');
  f.cfg.publicBaseUrl='https://localhost:'+address.port;
  const media=productionTools(db.pool,f.cfg,f.store),reviews=reviewTools(db.pool,f.cfg,f.store),plan=repairPlanningTools(db.pool);
  const handlers:Record<string,ToolHandler>={};for(const name of new Set([...Object.keys(media),...Object.keys(reviews),...Object.keys(plan)])){
    handlers[name]=(scope,...args)=>{const handler=(scope.stage_name==='REPAIR_PLAN'?plan:scope.role.startsWith('REVIEW_')?reviews:media)[name];
      if(!handler)throw new Error('Unexpected synthetic tool');return handler(scope,...args);};
  }
  const task=new ToolConsumer(db.pool,id('early_qc_tools'),handlers).run(controller.signal);
  const executor=()=>new CodexRuntimeAdapter(db.pool,f.cfg,new FixtureLauncher());
  const mediaService=new MediaStageService(db.pool,f.cfg,executor()),quality=new QualityControlService(db.pool,f.cfg,f.store);
  const planning=new RepairPlanningService(db.pool,f.cfg,executor()),review=new ReviewStageService(db.pool,f.cfg,executor());
  const publisher=new PublicationService(db.pool,f.cfg,f.store),coordinator=new RepairCoordinator(f.cfg);
  async function finish(lease:StageLease,handler:()=>ReturnType<MediaStageService['handle']>){
    const pulse=setInterval(()=>{void heartbeatStage(db.pool,lease);},5000);
    try{await completeStage(db.pool,lease,await handler(),(tx,current)=>coordinator.afterStageCommit(tx,current));}
    finally{clearInterval(pulse);}
  }
  let parent=(await db.pool.query("SELECT id FROM stage_runs WHERE job_id=$1 AND stage_name='POST'",[f.lease.job_id])).rows[0].id;
  for(const name of ['QC','REVIEW_FACTS','REVIEW_STYLE','DELIVER'])parent=await enqueueStage(db.pool,{tenantId:f.p.tenantId,scopeType:'ORDER',scopeId:f.orderId,
    name,inputHash:f.snapshotHash,deadlineAt:f.snapshot.deadline_at,jobId:f.lease.job_id!,dependencies:[parent]});
  // Inject a faulty upstream technical checker and actual wrong-copy producer.
  // No database trigger is disabled and no stored artifact/hash is edited.
  const proto=PhotoMediaPipeline.prototype as unknown as {post(...args:any[]):Promise<PrivateArtifact[]>;artifact(...args:any[]):Promise<PrivateArtifact>};
  const original=proto.post;const productionCheck=vi.spyOn(PhotoMediaPipeline.prototype,'verify').mockResolvedValue(undefined);
  const faulty=vi.spyOn(proto,'post').mockImplementation(async function(this:typeof proto,...args:any[]){
    const artifacts=await original.apply(this,args),copy=artifacts.find(a=>a.spec.kind==='copy')!,bytes=Buffer.from('Synthetic wrong upstream copy');
    const changed=await this.artifact(args[0],args[1],copy.slot_id,bytes,{...copy.spec,inspection:{kind:'copy',bytes:bytes.length,encoding:'utf-8'}});
    return artifacts.map(a=>a.id===copy.id?changed:a);
  });
  try{await finish(f.lease,()=>mediaService.handle(f.lease,controller.signal));const post=(await claimStage(db.pool,id('post'),['POST']))!;
    await finish(post,()=>mediaService.handle(post,controller.signal));}
  finally{faulty.mockRestore();productionCheck.mockRestore();}
  const lease=(await claimStage(db.pool,id('qc'),['QC']))!;let defect:unknown;
  const pulse=setInterval(()=>{void heartbeatStage(db.pool,lease);},5000);
  try{await quality.handle(lease,controller.signal);}catch(error){defect=error;}finally{clearInterval(pulse);}
  expect(defect).toMatchObject({code:'MEDIA_COPY_MISMATCH'});
  return {...f,controller,lease,quality,planning,review,publisher,mediaService,coordinator,finish,
    close:async()=>{controller.abort();await task;await app.close();}};
}
it('repairs an original technical QC failure without invented reviews, new plan, budget or deadline',async()=>{
  const f=await setup();try{
    const stored=(await db.pool.query('SELECT private FROM stage_runs WHERE id=$1',[f.lease.id])).rows[0].private.early_qc_defect;
    expect(stored.proof.kind).toBe('TECHNICAL_QC');expect(stored.proof.target_slot_ids).toEqual(['copy']);
    expect((await db.pool.query('SELECT id FROM review_packets WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
    await expect(db.pool.query("UPDATE stage_runs SET private=private-'early_qc_defect' WHERE id=$1",[f.lease.id])).rejects.toThrow('immutable');
    await expect(db.pool.query("UPDATE stage_runs SET input_hash=repeat('0',64) WHERE id=$1",[f.lease.id])).rejects.toThrow('binding is immutable');
    await expect(db.pool.query("UPDATE stage_runs SET deadline_at=deadline_at+interval '1 minute' WHERE id=$1",[f.lease.id])).rejects.toThrow('binding is immutable');
    await db.pool.query("UPDATE stage_runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1",[f.lease.id]);
    await expect(failStage(db.pool,f.lease,'MEDIA_COPY_MISMATCH',(tx,l,c)=>f.coordinator.afterStageFailure(tx,l,c))).rejects.toMatchObject({code:'LEASE_LOST'});
    const resumed=(await claimStage(db.pool,id('takeover'),['QC']))!;
    await expect(f.quality.handle(resumed,f.controller.signal)).rejects.toMatchObject({code:'MEDIA_COPY_MISMATCH'});
    expect((await db.pool.query('SELECT private FROM stage_runs WHERE id=$1',[resumed.id])).rows[0].private.early_qc_defect.hash).toBe(stored.hash);
    await failStage(db.pool,resumed,'MEDIA_COPY_MISMATCH',(tx,l,c)=>f.coordinator.afterStageFailure(tx,l,c));
    const grant=(await db.pool.query('SELECT * FROM repair_cost_authorizations WHERE order_id=$1',[f.orderId])).rows[0];
    expect(grant.source_packet_id).toBeNull();expect(grant.source_stage_id).toBe(resumed.id);expect(grant.generation_nodes).toEqual([]);
    expect((await db.pool.query("SELECT state FROM stage_runs WHERE job_id=$1 AND attempt=1 AND stage_name=ANY($2)",[resumed.job_id,['REVIEW_FACTS','REVIEW_STYLE','DELIVER']])).rows.every(r=>r.state==='CANCELLED')).toBe(true);
    expect(await claimStage(db.pool,id('blocked'),['DELIVER'])).toBeNull();
    const prep=(await claimStage(db.pool,id('repair'),['REPAIR_PLAN']))!;
    const wrong=structuredClone(f.contract.creative);wrong.copy='new content';
    await expect(validateRepairPlanningResult(db.pool,f.p.tenantId,f.orderId,f.snapshotHash,prep.id,wrong)).rejects.toMatchObject({code:'EARLY_QC_PLAN_CHANGED'});
    await f.finish(prep,()=>f.planning.handle(prep,f.controller.signal));
    for(const name of ['PRODUCTION','POST','QC','REVIEW_FACTS','REVIEW_STYLE']){
      const l=(await claimStage(db.pool,id('repair'),[name]))!;expect(l.attempt).toBe(2);
      await f.finish(l,()=>name==='QC'?f.quality.handle(l,f.controller.signal):name.startsWith('REVIEW_')?f.review.handle(l,f.controller.signal):f.mediaService.handle(l,f.controller.signal));
    }
    const deliver=(await claimStage(db.pool,id('deliver'),['DELIVER']))!;
    const context=await executionContext(db.pool,f.p.tenantId,f.orderId,f.snapshotHash,deliver.id),packet=await currentReviewPacket(db.pool,context);
    expect(packet.state).toBe('PASSED');expect(packet.reports).toHaveLength(2);expect(context.repair!.plan_hash).toBe(hash(f.contract.creative));
    expect(packet.outputs.find(o=>o.slot_id==='copy')!.sha256).not.toBe(stored.proof.artifact_sha256);
    await f.finish(deliver,()=>f.publisher.handle(deliver,f.controller.signal));
    const order=(await db.pool.query('SELECT private,budget_micro,deadline_at,fulfillment_state FROM orders WHERE id=$1',[f.orderId])).rows[0];
    expect(order.fulfillment_state).toBe('DELIVERED');expect(hash(order.private.contract)).toBe(hash(f.contract));expect(Number(order.budget_micro)).toBe(f.contract.budget_micro);
    expect(order.deadline_at.toISOString()).toBe(f.snapshot.deadline_at);
    expect((await db.pool.query('SELECT repair_rounds FROM render_jobs WHERE id=$1',[f.lease.job_id])).rows[0].repair_rounds).toBe(1);
    expect((await db.pool.query('SELECT id FROM provider_submissions WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
  }finally{await f.close();}
},180_000);
it.each(['UNKNOWN_COST','CHANGED_BYTES','EXHAUSTED_ROUND','NO_FROZEN_ALLOWANCE'] as const)('does not spend or refresh repair quota under %s',async mode=>{
  const f=await setup(mode!=='NO_FROZEN_ALLOWANCE');try{
    if(mode==='UNKNOWN_COST')await insert(db.pool,'budget_reservations',{id:id('reservation'),tenant_id:f.p.tenantId,order_id:f.orderId,intent_key:id('unknown'),amount_micro:1,currency:'CNY',rate_snapshot:{},state:'UNKNOWN'});
    if(mode==='CHANGED_BYTES'){const row=(await db.pool.query("SELECT object_key FROM artifacts WHERE order_id=$1 AND spec_json->>'kind'='copy'",[f.orderId])).rows[0];await f.store.put(row.object_key,Buffer.from('tampered after proof'),'text/plain');}
    if(mode==='EXHAUSTED_ROUND')await db.pool.query("UPDATE render_jobs SET repair_rounds=1,data=data||'{\"repair_rounds\":1}'::jsonb WHERE id=$1",[f.lease.job_id]);
    await failStage(db.pool,f.lease,'MEDIA_COPY_MISMATCH',(tx,l,c)=>f.coordinator.afterStageFailure(tx,l,c));
    expect((await db.pool.query('SELECT id FROM repair_cost_authorizations WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
    expect((await db.pool.query('SELECT repair_rounds FROM render_jobs WHERE id=$1',[f.lease.job_id])).rows[0].repair_rounds).toBe(mode==='EXHAUSTED_ROUND'?1:0);
    if(mode==='UNKNOWN_COST')expect((await db.pool.query('SELECT state FROM budget_reservations WHERE order_id=$1',[f.orderId])).rows.some(r=>r.state==='UNKNOWN')).toBe(true);
    expect((await db.pool.query("SELECT id FROM stage_runs WHERE job_id=$1 AND attempt=2",[f.lease.job_id])).rowCount).toBe(0);
    expect((await db.pool.query('SELECT id FROM refunds WHERE order_id=$1',[f.orderId])).rowCount).toBe(1);
  }finally{await f.close();}
},120_000);
