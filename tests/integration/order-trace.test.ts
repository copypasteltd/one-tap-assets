import {beforeAll,afterAll,it,expect} from 'vitest';
import {orderTraceEnvironment} from '../helpers/order-trace';
import {TRACE_SOURCES} from '../../src/api/modules/order-trace-values';
import {id,hash} from '../../src/api/lib/crypto';
import {insert} from '../../src/api/db/store';
import type {DTO} from '../../src/shared/contracts/types';
let e:Awaited<ReturnType<typeof orderTraceEnvironment>>;
beforeAll(async()=>{e=await orderTraceEnvironment();});afterAll(async()=>{await e?.close();});
async function page(query:Record<string,string>={},order=e.orderId,key=e.reader){const r=await e.app.inject({url:e.url(order,query),headers:e.headers(key)});expect(r.statusCode,r.body).toBe(200);return{response:r,data:r.json().data as DTO<'OrderTrace'>};}
it('requires independent management trace permission and audits only selected-order reads without private payloads',async()=>{
 expect((await e.app.inject({url:e.url(),headers:e.headers(e.buyer.accessToken)})).statusCode).toBe(401);
 expect((await e.app.inject({url:e.url(),headers:e.headers(e.denied)})).statusCode).toBe(403);
 const before=(await e.db.pool.query("SELECT count(*)::int AS n FROM audit_events WHERE action='ORDER_TRACE_READ'")).rows[0].n;
 const {response,data}=await page({limit:'100'});expect(response.headers['cache-control']).toBe('no-store');expect(response.headers['referrer-policy']).toBe('no-referrer');
 expect(data).toMatchObject({order_id:e.orderId,version:'YPCC-ORDER-TRACE-2',coverage:{history_complete:false,mutable_states:'OBSERVED_NOW_NOT_HISTORICAL_SNAPSHOT',pagination:'CREATION_CUTOFF_MICROSECOND_KEYSET'}});
 for(const value of [...Object.values(e.secrets),e.foreignStage,e.foreign.principal.tenantId,e.foreign.principal.userId,e.otherOrderId,e.sameOrderId,'spoken_text','request_hash','response_key','provider_task_id','object_key','private'])expect(response.body).not.toContain(value);
 const after=(await e.db.pool.query("SELECT tenant_id,actor,target,trace_id,payload_hash FROM audit_events WHERE action='ORDER_TRACE_READ' ORDER BY occurred_at DESC")).rows;
 expect(after).toHaveLength(before+1);expect(after[0]).toMatchObject({tenant_id:e.buyer.principal.tenantId,actor:'synthetic-trace-operator',target:e.orderId,trace_id:response.json().trace_id});expect(after[0].payload_hash).toMatch(/^[a-f0-9]{64}$/);
});
it('paginates beyond the former 100-row cut with exact microsecond ordering, no duplicates, and fixed cutoff while excluding read audits',async()=>{
 const seen=new Set<string>(),all:DTO<'OrderTrace'>['events']=[],cursors=new Set<string>();let cursor:string|undefined,cutoff:string|undefined,pages=0;
 do{const {data}=await page({limit:'7',...(cursor?{cursor}:{})});expect(data.events.length).toBeLessThanOrEqual(7);cutoff??=data.page_started_at;expect(data.page_started_at).toBe(cutoff);
  for(const event of data.events){expect(seen.has(event.event_id)).toBe(false);seen.add(event.event_id);expect(event.occurred_at).toMatch(/[.]\d{6}Z$/);all.push(event);}
  cursor=data.next_cursor??undefined;if(cursor){expect(cursors.has(cursor)).toBe(false);cursors.add(cursor);}pages++;expect(pages).toBeLessThan(100);
 }while(cursor);
 expect(all.length).toBeGreaterThan(170);expect(all.filter(r=>r.source==='AUDIT')).toHaveLength(137);expect(new Set(all.map(r=>r.source))).toEqual(new Set(TRACE_SOURCES));
 const shots=all.filter(r=>r.source==='SNAPSHOT_SHOT');expect(shots.map(r=>[r.shot_id,r.start_frame,r.end_frame]).sort()).toEqual([['shot-1',0,30],['shot-2',30,60]]);
 expect(shots.every(r=>r.time_basis==='INHERITED_PARENT')).toBe(true);
 expect(all.find(r=>r.source==='PROVIDER'&&r.record_id===e.shotProvider)).toMatchObject({shot_id:'shot-1',state:'UNKNOWN',phase:'VIDEO'});
 const audit=all.find(r=>r.source==='AUDIT'&&r.record_id==='audit_fixed_0000')!;expect(audit.trace_id).toBe('trace_fixed_0');expect(audit.trace_id_origin).toBe('ORIGINAL_AUDIT');expect(audit.kind).toBe('requestOriginalOrderCompensation');
 expect(all.filter(r=>r.source==='AUDIT'&&r.record_id!=='audit_fixed_0000').every(r=>r.kind==='UNRECOGNIZED')).toBe(true);
 expect(all.find(r=>r.source==='RESERVATION'&&r.record_id===e.reservation)).toMatchObject({amount:'9007199254740993',amount_unit:'MICRO',amount_basis:'RESERVED_CEILING',state:'UNKNOWN'});
 for(const name of ['PROVIDER','INFERENCE','REFUND','STORAGE_WRITE'])expect(all.some(r=>r.source===name&&r.state==='UNKNOWN')).toBe(true);
 const first=(await page({limit:'100'})).data;expect(first.coverage!.snapshot_shots).toBe('AVAILABLE');
});
it('binds signed cursors to the original order, tenant and management actor and rejects malformed or duplicate query values',async()=>{
 const first=(await page({limit:'1'})).data,valid=first.next_cursor!;expect(valid).toBeTruthy();
 for(const [order,key,cursor]of [[e.otherOrderId,e.reader,valid],[e.sameOrderId,e.reader,valid],[e.orderId,e.second,valid],[e.orderId,e.reader,valid.slice(0,-3)+'abc']] as const){const r=await e.app.inject({url:e.url(order,{cursor}),headers:e.headers(key)});expect(r.statusCode,r.body).toBe(400);expect(r.json().code).toBe('INVALID_CURSOR');}
 for(const suffix of ['limit=0','limit=101','limit=01','limit=1e2','limit=2&limit=3','cursor=','cursor=a&cursor=b','source=payments','tenant_id='+e.foreign.principal.tenantId]){const r=await e.app.inject({url:e.url().split('?')[0]+'?'+suffix,headers:e.headers()});expect(r.statusCode,r.body).toBe(400);}
 const absent=await e.app.inject({url:e.url('order_not_present'),headers:e.headers()});expect(absent.statusCode).toBe(404);
});
it('does not let newly inserted records or its own read audits make an existing page walk infinite',async()=>{
 const first=(await page({limit:'1'})).data,afterId=id('auditlate');await insert(e.db.pool,'audit_events',{id:afterId,tenant_id:e.buyer.principal.tenantId,actor:'synthetic',action:'late',target:e.orderId,trace_id:id('trace'),payload_hash:hash({synthetic:true})});
 let cursor=first.next_cursor!,count=0;const seen=[];do{const result=(await page({limit:'100',cursor})).data;seen.push(...result.events);cursor=result.next_cursor??'';count++;expect(count).toBeLessThan(5);}while(cursor);
 expect(seen.some(r=>r.record_id===afterId)).toBe(false);const refreshed=(await page({limit:'100'})).data;expect(refreshed.events.some(r=>r.record_id===afterId)).toBe(true);
});
it('keeps privacy-redacted or unavailable snapshot content explicit instead of reconstructing it from private order data',async()=>{
 const result=(await page({limit:'100'},e.sameOrderId)).data;expect(result.coverage).toMatchObject({snapshot_shots:'UNAVAILABLE_OR_REDACTED',history_complete:false});expect(result.events.every(r=>r.source!=='SNAPSHOT_SHOT')).toBe(true);
 const before=(await e.db.pool.query('SELECT private FROM orders WHERE id=$1',[e.orderId])).rows[0];
 await page({limit:'100'});expect((await e.db.pool.query('SELECT private FROM orders WHERE id=$1',[e.orderId])).rows[0]).toEqual(before);
});

it('keeps mutable status explicitly current under a creation cutoff and never turns a reserved UNKNOWN hold into a settled zero',async()=>{
 const first=(await page({limit:'1'})).data;
 await e.db.pool.query("UPDATE provider_submissions SET state='ACKNOWLEDGED',updated_at=now() WHERE id=$1",[e.provider]);
 try{const events=[];let cursor=first.next_cursor!;do{const next=(await page({limit:'100',cursor})).data;expect(next.page_started_at).toBe(first.page_started_at);events.push(...next.events);cursor=next.next_cursor??'';}while(cursor);
  expect(events.find(r=>r.source==='PROVIDER'&&r.record_id===e.provider)).toMatchObject({state:'ACKNOWLEDGED'});
  expect(events.find(r=>r.record_id===e.reservation)).toMatchObject({state:'UNKNOWN',amount:'9007199254740993',amount_basis:'RESERVED_CEILING'});
 }finally{await e.db.pool.query("UPDATE provider_submissions SET state='UNKNOWN',updated_at=now() WHERE id=$1",[e.provider]);}
});
it('fails closed for malformed or oversized snapshot shot arrays without weakening immutable snapshots',async()=>{
 for(const timeline of [{shots:Array.from({length:101},(_,i)=>({shot_id:'shot-'+i,start_frame:i,end_frame:i+1,spoken_text:e.secrets.content}))},{shots:{not:'an array'}},{shots:[{}]},{shots:[{shot_id:'invalid/secret',start_frame:0,end_frame:1}]},{shots:[{shot_id:'shot-x',start_frame:2,end_frame:1}]},{shots:[{shot_id:'shot-x',start_frame:'0',end_frame:1}]}]){
  const snapshot={timeline},key=id('snapshot');await insert(e.db.pool,'execution_snapshots',{id:key,tenant_id:e.buyer.principal.tenantId,order_id:e.sameOrderId,hash:hash(snapshot),data:snapshot});
  try{const before=(await e.db.pool.query('SELECT hash,data FROM execution_snapshots WHERE id=$1',[key])).rows[0];const response=await e.app.inject({url:e.url(e.sameOrderId),headers:e.headers()});expect(response.statusCode,response.body).toBe(503);expect(response.json().code).toBe('ORDER_TRACE_SOURCE_INVALID');expect(response.body).not.toContain(e.secrets.content);
   expect((await e.db.pool.query('SELECT hash,data FROM execution_snapshots WHERE id=$1',[key])).rows[0]).toEqual(before);
  }finally{await e.db.pool.query('DELETE FROM execution_snapshots WHERE id=$1',[key]);}
 }
});
