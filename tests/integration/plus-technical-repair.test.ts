import {it,expect,afterEach,vi} from 'vitest';
import sharp from 'sharp';
import {plusRenderFixture} from '../helpers/plus-render';
import {withFixtureLease} from '../helpers/lease';
import type {DTO} from '../../src/shared/contracts/types';
import type {FrozenContract} from '../../src/worker/compiler/snapshot';
import {plusRenderBinding} from '../../src/shared/domain/plus-render';
import {disclosureRaster,markDisclosureImage} from '../../src/worker/media/disclosure';
import {PhotoMediaPipeline,inspectImage} from '../../src/worker/media/photo-pipeline';
import type {PrivateArtifact} from '../../src/worker/media/artifacts';
import {claimStage,completeStage,failStage} from '../../src/worker/queue/leases';
import {executionContext} from '../../src/worker/compiler/order-context';
import {readEarlyQcSource} from '../../src/worker/repair/early-qc';
import {validateRepairPlanningResult} from '../../src/worker/repair/planning';
import {currentReviewPacket} from '../../src/worker/review/context';
import {insert} from '../../src/api/db/store';
import {id,hash,sha256} from '../../src/api/lib/crypto';
const active:Awaited<ReturnType<typeof plusRenderFixture>>[]=[];
afterEach(async()=>{vi.restoreAllMocks();for(const f of active.splice(0))await f.close();});
async function setup(kind:'image'|'copy'='image',allowance=true,inheritsAi=false){
 const f=await plusRenderFixture({technicalRepair:true,repairAllowance:allowance,inheritsAi});active.push(f);
 const session=await f.connect(true),access=session.access_token;
 let response=await f.call('/plus/edit-drafts','POST',{order_id:f.originalId,deliverable_id:f.artifactId},access);expect(response.statusCode,response.body).toBe(200);
 let draft=response.json().data as DTO<'PlusEditDraft'>;
 const settings={...draft.settings,canvas:{width:1080,height:1440},crop:{x:.05,y:.1,width:.9,height:.8},title:'蓝色随行杯',brand:'',facts:['蓝色']};
 response=await f.call('/plus/edit-drafts/'+draft.draft_id,'PUT',{expected_revision:1,settings},access);expect(response.statusCode,response.body).toBe(200);draft=response.json().data;
 response=await f.call('/plus/edit-drafts/'+draft.draft_id+'/render-plans','POST',{expected_revision:draft.revision,variant_id:'minimal-clean.photo-layout',variant_version:'3.1.0'},access);expect(response.statusCode,response.body).toBe(200);
 let request=response.json().data as DTO<'PlusRenderPlan'>;await f.step('PLAN');
 response=await f.call('/plus/render-plans/'+request.request_id,'GET',undefined,f.buyer.accessToken);expect(response.statusCode,response.body).toBe(200);request=response.json().data;
 response=await f.call('/quotes','POST',{plan_id:request.plan.plan_id,plan_hash:request.plan.plan_hash},f.buyer.accessToken);expect(response.statusCode,response.body).toBe(201);
 response=await f.call('/orders','POST',{quote_id:response.json().data.quote_id,channel:'alipay'},f.buyer.accessToken);expect(response.statusCode,response.body).toBe(201);
 const order=await f.pay(response.json().data as DTO<'Order'>),orderId=order.order_id;
 const stored=(await f.db.pool.query('SELECT private,budget_micro,deadline_at FROM orders WHERE id=$1',[orderId])).rows[0],contract=stored.private.contract as FrozenContract;
 expect(contract.repair_ceiling_micro).toBe(allowance?250000:0);const binding=plusRenderBinding(contract.source)!;
 await f.step('PRODUCTION');
 const proto=PhotoMediaPipeline.prototype as unknown as {post(...args:any[]):Promise<PrivateArtifact[]>;artifact(...args:any[]):Promise<PrivateArtifact>};
 const original=proto.post,checker=vi.spyOn(PhotoMediaPipeline.prototype,'verify').mockResolvedValue(undefined);
 const fault=vi.spyOn(proto,'post').mockImplementation(async function(this:typeof proto,...args:any[]){
  const artifacts=await original.apply(this,args),target=artifacts.find(a=>a.spec.kind===kind)!;
  let bytes:Buffer=kind==='copy'?Buffer.from('Synthetic wrong Plus copy'):await sharp(await f.store.get(target.object_key,30000000)).resize(1078,1440).png().toBuffer();
  if(kind==='image'&&binding.inherits_ai)bytes=await markDisclosureImage(bytes,await disclosureRaster(f.cfg,contract.ai_disclosure_contract!,1078,1440));
  const spec={...target.spec,inspection:kind==='copy'?{kind:'copy' as const,bytes:bytes.length,encoding:'utf-8' as const}:await inspectImage(bytes)};
  const changed=await this.artifact(args[0],args[1],target.slot_id,bytes,spec,args[4]);return artifacts.map(a=>a.id===target.id?changed:a);
 });
 try{await f.step('POST');}finally{fault.mockRestore();checker.mockRestore();}
 const lease=(await claimStage(f.db.pool,id('plus_qc'),['QC']))!;
 const code=kind==='copy'?'MEDIA_COPY_MISMATCH':'MEDIA_CONTRACT_FAILED';
 await expect(withFixtureLease(f.db.pool,lease,s=>f.services.QC.handle(lease,s),f.controller.signal)).rejects.toMatchObject({code});
 const frozen=(await f.db.pool.query('SELECT private FROM stage_runs WHERE id=$1',[lease.id])).rows[0].private.early_qc_defect;
 expect(frozen.proof.version).toBe('YPCC-EARLY-QC-3');expect(frozen.proof.plus_image.binding_hash).toBe(hash(binding));expect(frozen.proof.plus_image.settings_hash).toBe(hash(settings));
 return {...f,orderId,lease,code,settings,binding,contract,frozen,stored,request};
}
it.each([{kind:'image' as const,inheritsAi:false},{kind:'copy' as const,inheritsAi:false},{kind:'image' as const,inheritsAi:true}])('rebuilds the Plus $kind technical candidate under original frozen edits with inherited AI=$inheritsAi and revalidates the parent source at publication',async({kind,inheritsAi})=>{
 const f=await setup(kind,true,inheritsAi),db=f.db.pool,signal=f.controller.signal;
 expect((await db.query('SELECT id FROM review_packets WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
 await expect(db.query("UPDATE stage_runs SET private=private-'early_qc_defect' WHERE id=$1",[f.lease.id])).rejects.toThrow('immutable');
 await failStage(db,f.lease,f.code,(tx,l,c)=>f.coordinator.afterStageFailure(tx,l,c));
 const context=await executionContext(db,f.buyer.principal.tenantId,f.orderId,f.lease.input_hash),proof=await readEarlyQcSource(db,context,f.lease.id);
 expect(proof.plus_image?.source_artifact_id).toBe(f.artifactId);expect((await db.query('SELECT generation_nodes FROM repair_cost_authorizations WHERE order_id=$1',[f.orderId])).rows[0].generation_nodes).toEqual([]);
 const plan=(await claimStage(db,id('plus_repair_plan'),['REPAIR_PLAN']))!;
 const changed=structuredClone(f.contract.creative);changed.scene+=' unauthorized';
 await expect(validateRepairPlanningResult(db,f.buyer.principal.tenantId,f.orderId,f.lease.input_hash,plan.id,changed)).rejects.toMatchObject({code:'EARLY_QC_PLAN_CHANGED'});
 await completeStage(db,plan,await withFixtureLease(db,plan,s=>f.services.REPAIR_PLAN!.handle(plan,s),signal));
 for(const name of ['PRODUCTION','POST','QC','REVIEW_FACTS','REVIEW_STYLE'] as const)await f.step(name);
 const deliver=(await claimStage(db,id('plus_deliver'),['DELIVER']))!;
 const candidate=await executionContext(db,f.buyer.principal.tenantId,f.orderId,f.lease.input_hash,deliver.id),packet=await currentReviewPacket(db,candidate);
 expect(hash(candidate.contract.creative)).toBe(hash(f.contract.creative));expect(hash(plusRenderBinding(candidate.contract.source))).toBe(hash(f.binding));
 expect(packet.state).toBe('PASSED');expect(packet.reports).toHaveLength(2);expect(packet.outputs.find(o=>o.slot_id===proof.target_slot_ids[0])!.sha256).not.toBe(proof.artifact_sha256);
 const commit=await withFixtureLease(db,deliver,s=>f.services.DELIVER.handle(deliver,s),signal);
 if(kind==='image'){
  await f.store.put(f.binding.source_object_key,Buffer.from('Synthetic changed parent image'),'image/png');
  await expect(completeStage(db,deliver,commit)).rejects.toMatchObject({code:'PLUS_SOURCE_BYTES_CHANGED'});
  expect((await db.query('SELECT id FROM delivery_manifests WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);await f.store.put(f.binding.source_object_key,f.png,'image/png');
 }
 await completeStage(db,deliver,commit);
 const delivered=await f.call('/orders/'+f.orderId+'/deliverables','GET',undefined,f.buyer.accessToken);expect(delivered.statusCode,delivered.body).toBe(200);
 const pack=delivered.json().data as DTO<'Deliverables'>;const image=pack.items.find(i=>i.kind==='image')!,path=(await db.query('SELECT object_key FROM artifacts WHERE id=$1',[image.deliverable_id])).rows[0].object_key;
 const bytes=await f.store.get(path);expect(sha256(bytes)).toBe(image.sha256);expect(await sharp(bytes).metadata()).toMatchObject({format:'png',width:1080,height:1440});
 if(inheritsAi){expect(f.binding.inherits_ai).toBe(true);const sealed=(await db.query('SELECT spec_json FROM artifacts WHERE id=$1',[image.deliverable_id])).rows[0].spec_json;
  expect(sealed.ai_disclosure).toMatchObject({contract_hash:hash(f.contract.ai_disclosure_contract),output_sha256:image.sha256,frames_checked:1});}
 const order=(await db.query('SELECT private,budget_micro,deadline_at,fulfillment_state FROM orders WHERE id=$1',[f.orderId])).rows[0];
 expect(order.fulfillment_state).toBe('DELIVERED');expect(hash(order.private.contract)).toBe(hash(f.contract));expect(order.budget_micro).toBe(f.stored.budget_micro);expect(order.deadline_at).toEqual(f.stored.deadline_at);
 const parent=await f.call('/orders/'+f.originalId+'/deliverables','GET',undefined,f.buyer.accessToken);expect(hash(parent.json().data)).toBe(hash(f.pack));
 expect((await db.query('SELECT id FROM provider_submissions WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);expect((await db.query('SELECT repair_rounds FROM render_jobs WHERE order_id=$1',[f.orderId])).rows[0].repair_rounds).toBe(1);
 expect((await db.query("SELECT id FROM agent_instances WHERE order_id=$1 AND state<>'RELEASED'",[f.orderId])).rowCount).toBe(0);
},180000);

it.each(['UNKNOWN_COST','SOURCE_CHANGED','CANDIDATE_CHANGED','SOURCE_REVOKED','NO_ALLOWANCE','EXHAUSTED'] as const)('refuses Plus technical repair without changing original quota under %s',async mode=>{
 const f=await setup('copy',mode!=='NO_ALLOWANCE'),db=f.db.pool;
 if(mode==='UNKNOWN_COST')await insert(db,'budget_reservations',{id:id('reserve'),tenant_id:f.buyer.principal.tenantId,order_id:f.orderId,intent_key:id('unknown'),amount_micro:1,currency:'CNY',rate_snapshot:{},state:'UNKNOWN'});
 if(mode==='SOURCE_CHANGED')await f.store.put(f.binding.source_object_key,Buffer.from('Synthetic parent changed before grant'),'image/png');
 if(mode==='CANDIDATE_CHANGED'){const row=(await db.query('SELECT object_key FROM artifacts WHERE id=$1',[f.frozen.proof.artifact_id])).rows[0];await f.store.put(row.object_key,Buffer.from('Synthetic candidate changed'),'text/plain');}
 if(mode==='SOURCE_REVOKED')await db.query("UPDATE orders SET private=private||'{\"media_revoked\":true}'::jsonb WHERE id=$1",[f.originalId]);
 if(mode==='EXHAUSTED')await db.query('UPDATE render_jobs SET repair_rounds=1 WHERE order_id=$1',[f.orderId]);
 await failStage(db,f.lease,f.code,(tx,l,c)=>f.coordinator.afterStageFailure(tx,l,c));
 expect((await db.query('SELECT id FROM repair_cost_authorizations WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
 expect((await db.query('SELECT id FROM stage_runs WHERE job_id=$1 AND attempt=2',[f.lease.job_id])).rowCount).toBe(0);
 expect((await db.query('SELECT repair_rounds FROM render_jobs WHERE order_id=$1',[f.orderId])).rows[0].repair_rounds).toBe(mode==='EXHAUSTED'?1:0);
 expect((await db.query('SELECT id FROM refunds WHERE order_id=$1',[f.orderId])).rowCount).toBe(1);
 expect((await db.query('SELECT id FROM provider_submissions WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
 if(mode==='UNKNOWN_COST')expect((await db.query("SELECT id FROM budget_reservations WHERE order_id=$1 AND state='UNKNOWN'",[f.orderId])).rowCount).toBe(1);
});
it('rechecks Plus source bytes before starting the repair planning role, without adding a purchase or extending the order',async()=>{
 const f=await setup('copy'),db=f.db.pool;
 await failStage(db,f.lease,f.code,(tx,l,c)=>f.coordinator.afterStageFailure(tx,l,c));
 const plan=(await claimStage(db,id('plus_repair_preflight'),['REPAIR_PLAN']))!,launches=f.launcher.launches;
 await f.store.put(f.binding.source_object_key,Buffer.from('Synthetic parent changed after grant'),'image/png');
 await expect(withFixtureLease(db,plan,s=>f.services.REPAIR_PLAN!.handle(plan,s),f.controller.signal)).rejects.toMatchObject({code:'PLUS_SOURCE_BYTES_CHANGED'});
 expect(f.launcher.launches).toBe(launches);expect((await db.query('SELECT id FROM provider_submissions WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
 expect((await db.query('SELECT id FROM delivery_manifests WHERE order_id=$1',[f.orderId])).rowCount).toBe(0);
});
