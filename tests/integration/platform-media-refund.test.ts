import {beforeAll,afterAll,it,expect,vi} from 'vitest';
import {supportRepairEnvironment} from '../helpers/support-repair';
import {id,sha256,hash} from '../../src/api/lib/crypto';
import {transaction} from '../../src/api/db/pool';
import {insert} from '../../src/api/db/store';
import {requestPlatformMediaRefund} from '../../src/api/modules/platform-media-refund';
import {requestRevision,getDeliverables} from '../../src/api/modules/delivery';
import {requestDeletion} from '../../src/api/modules/support';
import {claimStage,completeStage} from '../../src/worker/queue/leases';
import {revisionContext} from '../../src/worker/revisions/context';
import {AlipayClient} from '../../src/api/adapters/alipay';
import {PaymentReconciler} from '../../src/worker/payments/reconcile';
import type {DTO,ManagementPrincipal} from '../../src/shared/contracts/types';
let env:Awaited<ReturnType<typeof supportRepairEnvironment>>,payload:DTO<'PlatformMediaRefundRequest'>,result:DTO<'Refund'>;
const creds={both:'SYNTHETIC-MEDIA-REFUND-STAFF',other:'SYNTHETIC-MEDIA-REFUND-OTHER',support:'SYNTHETIC-MEDIA-REFUND-SUPPORT',finance:'SYNTHETIC-MEDIA-REFUND-FINANCE'};
const actor='repair-ui-alpha',admin:ManagementPrincipal={actor,permissions:new Set(['support:repair','finance:compensate'])},key=id('refund-request');
const url=()=>'/v1/internal/p01/orders/'+env.f.orderId+'/platform-media-refunds';
const headers=(token=creds.both,k=id('request'))=>({authorization:'Bearer '+token,'idempotency-key':k});
const call=(body:unknown=payload,token=creds.both,k=id('request'))=>env.app.inject({method:'POST',url:url(),headers:headers(token,k),payload:body as object});
beforeAll(async()=>{
 env=await supportRepairEnvironment();env.f.cfg.managementTokens=JSON.stringify(Object.entries(creds).map(([role,token])=>({actor:role==='both'||role==='support'?actor:'media-refund-'+role,token_hash:sha256(token),permissions:role==='support'?['support:read','support:write','support:repair']:role==='finance'?['finance:compensate']:['support:read','support:write','support:repair','finance:compensate']})));
 const claim=await env.app.inject({method:'POST',url:'/v1/internal/p01/support-tickets/'+env.ticket.ticket_id+'/process',headers:headers(),payload:{action:'CLAIM',expected_revision:0}});expect(claim.statusCode,claim.body).toBe(200);
 await insert(env.db.pool,'payments',{id:id('payment'),tenant_id:env.f.p.tenantId,order_id:env.f.orderId,provider:'alipay',merchant_id:'synthetic-media-refund-merchant',provider_order_id:'synthetic-media-refund-original-trade',state:'CONFIRMED',amount_fen:(await env.db.pool.query('SELECT amount_fen FROM orders WHERE id=$1',[env.f.orderId])).rows[0].amount_fen,intent_key:'payment:'+env.f.orderId,data:{synthetic:true}});
 payload={ticket_id:env.ticket.ticket_id,expected_ticket_revision:1,manifest_revision:env.parent.manifest_revision,issue_code:'PRODUCT_VISUAL_FACT',deliverable_ids:[env.parent.items.find(i=>i.kind==='video')!.deliverable_id],responsibility_ack:true,resolution:'ORIGINAL_FULL_REFUND_NO_REGENERATION',reason:'合成责任核对：成片中段商品包装与原实拍不一致，选择原渠道全额退款，不重制。'};
},120000);
afterAll(async()=>{vi.restoreAllMocks();await env?.close();});
it('requires both permissions, the assigned original ticket and exact manifest/media scope before allocating a refund',async()=>{
 expect((await call(payload,env.buyer)).statusCode).toBe(401);for(const token of [creds.other,creds.finance,creds.support])expect((await call(payload,token)).statusCode).toBe(403);
 for(const change of [{responsibility_ack:false},{resolution:'REGENERATE'},{amount_fen:1},{deliverable_ids:[payload.deliverable_ids[0],payload.deliverable_ids[0]]},{reason:' '},{ticket_id:'missing'}])expect((await call({...payload,...change})).statusCode).toBe(change.ticket_id?404:400);
 expect((await call({...payload,expected_ticket_revision:0})).statusCode).toBe(409);expect((await call({...payload,manifest_revision:env.parent.manifest_revision+1})).statusCode).toBe(409);
 expect((await call({...payload,deliverable_ids:[env.parent.items.find(i=>i.kind==='copy')!.deliverable_id]})).statusCode).toBe(422);
 expect((await call({...payload,issue_code:'SPOKEN_PRODUCT_FACT'})).json().code).toBe('PLATFORM_REFUND_AUDIO_UNAVAILABLE');
 const foreign=await env.app.inject({method:'POST',url:url().replace(env.f.orderId,id('order')),headers:headers(),payload});expect(foreign.statusCode).toBe(404);
 expect((await env.db.pool.query('SELECT id FROM refunds WHERE order_id=$1',[env.f.orderId])).rowCount).toBe(0);
});
it('rejects changed original photos or delivered bytes and revoked/expired registration without changing money, cases or the original manifest',async()=>{
 const original=(await env.db.pool.query('SELECT object_key FROM assets WHERE id=$1',[env.f.assetIds[0]])).rows[0],photo=await env.f.store.get(original.object_key);
 try{await env.f.store.put(original.object_key,Buffer.from('synthetic changed input'),'image/png');expect((await call()).json().code).toBe('INPUT_HASH_MISMATCH');}finally{await env.f.store.put(original.object_key,photo,'image/png');}
 const artifact=(await env.db.pool.query('SELECT object_key FROM artifacts WHERE id=$1',[payload.deliverable_ids[0]])).rows[0],bytes=await env.f.store.get(artifact.object_key);
 try{await env.f.store.put(artifact.object_key,Buffer.from('synthetic changed delivered video'),'video/mp4');expect((await call()).json().code).toBe('ARTIFACT_HASH_MISMATCH');}finally{await env.f.store.put(artifact.object_key,bytes,'video/mp4');}
 const client=await env.db.pool.connect();try{await client.query('BEGIN');await client.query('UPDATE private_object_writes SET delete_requested=true WHERE order_id=$1 AND object_key=$2',[env.f.orderId,artifact.object_key]);await expect(requestPlatformMediaRefund(client,env.f.store,admin,env.f.orderId,payload,id('trace'))).rejects.toMatchObject({code:'PLATFORM_REFUND_MEDIA_UNAVAILABLE'});}finally{await client.query('ROLLBACK');client.release();}
 expect((await env.db.pool.query('SELECT data FROM delivery_manifests WHERE id=$1',[env.parent.manifest_id])).rows[0].data).toEqual(env.parent);expect((await env.db.pool.query('SELECT id FROM refunds WHERE order_id=$1',[env.f.orderId])).rowCount).toBe(0);
});

it('rechecks database expiry after reading actual evidence and refuses a late decision without allocating refund or changing the ticket',async()=>{
 const client=await env.db.pool.connect();try{await client.query('BEGIN');let changed=false;
  const port={put:env.f.store.put.bind(env.f.store),get:async(key:string,max?:number)=>{const bytes=await env.f.store.get(key,max);if(!changed&&key.includes('/media/')){changed=true;await client.query("UPDATE assets SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[env.f.assetIds[0]]);}return bytes;},exists:env.f.store.exists.bind(env.f.store),delete:env.f.store.delete.bind(env.f.store)};
  await expect(requestPlatformMediaRefund(client,port,admin,env.f.orderId,payload,id('trace'))).rejects.toMatchObject({code:'PLATFORM_REFUND_MEDIA_EXPIRED'});expect(changed).toBe(true);
  expect((await client.query('SELECT id FROM refunds WHERE order_id=$1',[env.f.orderId])).rowCount).toBe(0);expect((await client.query('SELECT data FROM support_tickets WHERE id=$1',[env.ticket.ticket_id])).rows[0].data.revision).toBe(1);
 }finally{await client.query('ROLLBACK');client.release();}
});

it('serializes concurrent refund remedies, fences a live original revision without consuming allowance and preserves UNKNOWN costs and original delivery',async()=>{
 const cover=env.parent.items.filter(i=>i.kind==='image')[1]!;
 const revision=await transaction(env.db.pool,c=>requestRevision(c,env.f.p,env.f.orderId,{kind:'COVER',manifest_revision:env.parent.manifest_revision,cover_deliverable_id:cover.deliverable_id}));
 const lease=await claimStage(env.db.pool,id('live-revision'),['REVISION']);expect(lease?.scope_id).toBe(revision.revision_id);
 const instance=id('instance'),run=id('run'),capability=id('capability');
 await insert(env.db.pool,'agent_instances',{id:instance,tenant_id:env.f.p.tenantId,preview_session_id:revision.revision_id,state:'ACTIVE',workspace_ref:'synthetic-late-revision',lease_expires_at:new Date(Date.now()+60000).toISOString(),data:{}});
 await insert(env.db.pool,'agent_runs',{id:run,tenant_id:env.f.p.tenantId,instance_id:instance,role:'POST',state:'RUNNING',input_hash:lease!.input_hash,role_workspace_ref:'synthetic-late-revision',data:{}});
 await insert(env.db.pool,'agent_capabilities',{id:capability,token_hash:sha256(id('unusable-token')),tenant_id:env.f.p.tenantId,instance_id:instance,run_id:run,stage_run_id:lease!.id,stage_fencing_token:lease!.fencing_token,instance_fencing_token:1,snapshot_hash:lease!.input_hash,expires_at:new Date(Date.now()+60000).toISOString()});
 const budget=(await env.db.pool.query('SELECT * FROM revision_budgets WHERE order_id=$1',[env.f.orderId])).rows[0],reservation=id('revisioncost');
 await insert(env.db.pool,'revision_cost_reservations',{id:reservation,tenant_id:env.f.p.tenantId,budget_id:budget.id,revision_id:revision.revision_id,intent_key:id('late-cost'),amount_micro:7,state:'UNKNOWN',rate_snapshot:{synthetic:true}});
 const before=(await env.db.pool.query('SELECT budget_micro,spent_micro,reserved_micro,deadline_at,private FROM orders WHERE id=$1',[env.f.orderId])).rows[0],launches=(await env.db.pool.query('SELECT count(*) AS n FROM agent_runs WHERE tenant_id=$1',[env.f.p.tenantId])).rows[0].n;
 const responses=await Promise.all(Array.from({length:8},(_,n)=>call(payload,creds.both,n===0?key:id('same-refund'))));expect(responses.every(r=>r.statusCode===200),responses.map(r=>r.body).join('\n')).toBe(true);result=responses[0]!.json().data;expect(responses.every(r=>r.json().data.refund_id===result.refund_id)).toBe(true);
 expect(result).toMatchObject({order_id:env.f.orderId,state:'REQUESTED',amount_fen:100});expect((await env.db.pool.query('SELECT count(*) AS n FROM refunds WHERE order_id=$1',[env.f.orderId])).rows[0].n).toBe('1');expect((await env.db.pool.query('SELECT count(*) AS n FROM platform_media_refund_decisions WHERE order_id=$1',[env.f.orderId])).rows[0].n).toBe('1');expect((await env.db.pool.query("SELECT count(*) AS n FROM outbox_events WHERE aggregate_id=$1 AND aggregate_type='RefundRequested'",[env.f.orderId])).rows[0].n).toBe('1');
 expect((await env.db.pool.query('SELECT state,consumes_user_allowance FROM revision_requests WHERE id=$1',[revision.revision_id])).rows[0]).toEqual({state:'FAILED',consumes_user_allowance:false});
 expect((await env.db.pool.query('SELECT state FROM stage_runs WHERE scope_id=$1',[revision.revision_id])).rows.every(r=>r.state==='FAILED')).toBe(true);await expect(revisionContext(env.db.pool,env.f.p.tenantId,revision.revision_id)).rejects.toMatchObject({code:'REVISION_NO_LONGER_EXECUTABLE'});
 await expect(completeStage(env.db.pool,lease!,async c=>{await c.query("INSERT INTO outbox_events(id,tenant_id,aggregate_type,aggregate_id,event_key,payload) VALUES($1,$2,'SYNTHETIC_LATE_WRITE',$3,$4,'{}')",[id('evt'),env.f.p.tenantId,revision.revision_id,id('forbidden-late')]);})).rejects.toMatchObject({code:'REVISION_NO_LONGER_EXECUTABLE'});
 expect((await env.db.pool.query('SELECT revoked_at FROM agent_capabilities WHERE id=$1',[capability])).rows[0].revoked_at).not.toBeNull();expect((await env.db.pool.query('SELECT state FROM agent_instances WHERE id=$1',[instance])).rows[0].state).toBe('DRAINING');
 expect((await env.db.pool.query("SELECT id FROM outbox_events WHERE aggregate_type='SYNTHETIC_LATE_WRITE' AND aggregate_id=$1",[revision.revision_id])).rowCount).toBe(0);
 expect((await env.db.pool.query('SELECT state,amount_micro FROM revision_cost_reservations WHERE id=$1',[reservation])).rows[0]).toEqual({state:'UNKNOWN',amount_micro:'7'});
 expect((await env.db.pool.query('SELECT budget_micro,spent_micro,reserved_micro,deadline_at,private FROM orders WHERE id=$1',[env.f.orderId])).rows[0]).toEqual(before);expect((await env.db.pool.query('SELECT count(*) AS n FROM agent_runs WHERE tenant_id=$1',[env.f.p.tenantId])).rows[0].n).toBe(launches);
 expect(await getDeliverables(env.db.pool,env.f.p,env.f.orderId)).toEqual(env.parent);
 await expect(transaction(env.db.pool,c=>requestRevision(c,env.f.p,env.f.orderId,{kind:'COVER',manifest_revision:env.parent.manifest_revision,cover_deliverable_id:cover.deliverable_id}))).rejects.toMatchObject({code:'REVISION_ORDER_UNAVAILABLE'});
 const proof=(await env.db.pool.query('SELECT id,evidence FROM platform_media_refund_decisions WHERE order_id=$1',[env.f.orderId])).rows[0];expect(JSON.stringify(proof.evidence)).not.toContain(payload.reason);expect(JSON.stringify(proof.evidence)).not.toContain('object_key');
 await expect(env.db.pool.query("UPDATE platform_media_refund_decisions SET evidence='{}' WHERE id=$1",[proof.id])).rejects.toThrow('immutable');
 expect((await call({...payload,reason:payload.reason+' changed'},creds.both,key)).statusCode).toBe(409);
});
it('only queries the original refund after ACK loss, validates original trade/amount and writes the original refund ledger once',async()=>{
 const cfg={...env.f.cfg,paymentsEnabled:true,alipay:{...env.f.cfg.alipay,appId:env.f.p.appId,merchantId:'synthetic-media-refund-merchant'}},adapter=new AlipayClient(cfg),calls:{method:string;body:Record<string,string>}[]=[];let malformed=true;
 vi.spyOn(adapter,'call').mockImplementation(async(method,request)=>{const body=JSON.parse(String(request.biz_content));calls.push({method,body});if(method==='alipay.trade.refund')throw new Error('synthetic refund ACK lost after provider submit');return{out_trade_no:env.f.orderId,trade_no:'synthetic-media-refund-original-trade',refund_amount:malformed?'2.00':'1.00',refund_status:'REFUND_SUCCESS'};});
 const reconciler=new PaymentReconciler(env.db.pool,cfg,{alipay:adapter});await expect(reconciler.refund(env.f.p.tenantId,env.f.orderId)).rejects.toThrow('ACK lost');
 const unknown=await call(payload,creds.both,key);expect(unknown.json().data).toMatchObject({refund_id:result.refund_id,state:'UNKNOWN'});
 await expect(reconciler.refund(env.f.p.tenantId,env.f.orderId)).rejects.toMatchObject({code:'REFUND_AMOUNT_INVALID'});malformed=false;await reconciler.refund(env.f.p.tenantId,env.f.orderId);await reconciler.refund(env.f.p.tenantId,env.f.orderId);
 expect(calls.map(c=>c.method)).toEqual(['alipay.trade.refund','alipay.trade.fastpay.refund.query','alipay.trade.fastpay.refund.query']);expect(calls.every(c=>c.body.out_trade_no===env.f.orderId&&c.body.out_request_no===result.refund_id)).toBe(true);expect(calls[0]!.body.refund_amount).toBe('1.00');
 expect((await env.db.pool.query("SELECT count(*) AS n FROM ledger_entries WHERE order_id=$1 AND entry_type='REFUND'",[env.f.orderId])).rows[0].n).toBe('1');expect((await call(payload,creds.both,key)).json().data).toMatchObject({refund_id:result.refund_id,state:'REFUNDED'});
});
it('refuses the original management replay after privacy revocation without reopening media or changing the financial remedy',async()=>{
 await transaction(env.db.pool,c=>requestDeletion(c,env.f.p,{scope:'PRODUCT',product_id:env.f.product.product_id,acknowledge_inflight_contract:true}));
 const before=(await env.db.pool.query('SELECT count(*) AS n FROM refunds WHERE order_id=$1',[env.f.orderId])).rows[0].n;const response=await call(payload,creds.both,key);expect(response.statusCode,response.body).toBe(410);
 expect((await env.db.pool.query('SELECT count(*) AS n FROM refunds WHERE order_id=$1',[env.f.orderId])).rows[0].n).toBe(before);expect((await env.db.pool.query('SELECT state FROM refunds WHERE id=$1',[result.refund_id])).rows[0].state).toBe('REFUNDED');
});
