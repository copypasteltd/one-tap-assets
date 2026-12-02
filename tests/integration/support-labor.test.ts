import {beforeAll,afterAll,it,expect} from 'vitest';
import {mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {supportDeskEnvironment} from '../helpers/support-desk';
import {id,sha256,hash} from '../../src/api/lib/crypto';
import {transaction} from '../../src/api/db/pool';
import {recordSupportLabor} from '../../src/api/modules/support-labor';
import {requestDeletion} from '../../src/api/modules/support';
import type {DTO,ManagementPrincipal} from '../../src/shared/contracts/types';
let env:Awaited<ReturnType<typeof supportDeskEnvironment>>,root:string,ratePath:string;
const tokens={recorder:'synthetic-labor-recorder',reviewer:'synthetic-labor-reviewer',other:'synthetic-labor-other',read:'synthetic-labor-reader',write:'synthetic-labor-write'};
const actor='labor-recorder',staff:ManagementPrincipal={actor,permissions:new Set(['support:write','support:labor_record'])};
const header=(role:keyof typeof tokens='recorder',key=id('request'))=>({authorization:'Bearer '+tokens[role],'idempotency-key':key});
const rate='synthetic-support',ratebook={version:'YPCC-SUPPORT-LABOR-RATES-1',currency:'CNY_MICRO',rates:[{rate_id:rate,work_kind:'TICKET_SUPPORT',hourly_rate_micro:'100000003',effective_from:'2026-01-01T00:00:00.000Z',effective_until:'2027-01-01T00:00:00.000Z'}]};
let base:number;const stamp=(n:number)=>new Date(base+n).toISOString();
beforeAll(async()=>{env=await supportDeskEnvironment();root=resolve(env.db.cfg.runtimeRoot,'tests/support-labor',id('fixture'));await mkdir(root,{recursive:true});ratePath=join(root,'rates.json');const bytes=Buffer.from(JSON.stringify(ratebook));await writeFile(ratePath,bytes);env.db.cfg.laborRates={path:ratePath,sha256:sha256(bytes)};
 env.db.cfg.managementTokens=JSON.stringify(Object.entries(tokens).map(([role,token])=>({actor:role==='recorder'?actor:'labor-'+role,token_hash:sha256(token),permissions:role==='recorder'?['support:read','support:write','support:labor_record','support:labor_read','support:labor_review']:role==='reviewer'?['support:read','support:labor_read','support:labor_review','metrics:read']:role==='read'?['support:read']:role==='write'?['support:write']:['support:read','support:write','support:labor_record','support:labor_read']})));
 base=(await env.db.pool.query('SELECT clock_timestamp() AS now')).rows[0].now.getTime()-3600000;
});afterAll(async()=>{await env?.close();if(root)await rm(root,{recursive:true,force:true});});
async function fixture(offset=0){const f=await env.fixture();const claim=await env.app.inject({method:'POST',url:'/v1/internal/p01/support-tickets/'+f.ticket.ticket_id+'/process',headers:header(),payload:{action:'CLAIM',expected_revision:0}});expect(claim.statusCode,claim.body).toBe(200);
 const observed=(await env.db.pool.query('SELECT private FROM support_tickets WHERE id=$1',[f.ticket.ticket_id])).rows[0].private;expect(typeof observed.assigned_at).toBe('string');
 // Explicit historical synthetic control interval, not actual staff time. Preserve
 // real API assignment behavior above, then seed its original test audit anchor.
 await env.db.pool.query("UPDATE support_tickets SET created_at=$2,private=jsonb_set(private,'{assigned_at}',to_jsonb($3::text)) WHERE id=$1",[f.ticket.ticket_id,stamp(-60000),stamp(-30000)]);
 const audit=id('audit');await env.db.pool.query("INSERT INTO audit_events(id,tenant_id,actor,action,target,trace_id,payload_hash,occurred_at) VALUES($1,$2,$3,'SUPPORT_DETAIL_READ',$4,$5,$6,$7)",[audit,f.principal.tenantId,actor,f.ticket.ticket_id,id('trace'),hash({synthetic:true}),stamp(offset+1000)]);
 const request:DTO<'SupportLaborRecordRequest'>={expected_ticket_revision:1,rate_id:rate,work_kind:'TICKET_SUPPORT',started_at:stamp(offset),ended_at:stamp(offset+60000)};
 const url='/v1/internal/p01/support-tickets/'+f.ticket.ticket_id+'/labor-records';return{...f,request,url};}
const record=(f:Awaited<ReturnType<typeof fixture>>,body:unknown=f.request,role:keyof typeof tokens='recorder',key=id('request'))=>env.app.inject({method:'POST',url:f.url,headers:header(role,key),payload:body as object});
const review=(labor:string,action:'APPROVE'|'REJECT'|'VOID',role:keyof typeof tokens='reviewer',key=id('request'))=>env.app.inject({method:'POST',url:'/v1/internal/p01/support-labor/'+labor+'/reviews',headers:header(role,key),payload:{action,reason:'合成独立复核工时记录：'+action}});
const summary=(group='ALL',start=stamp(-1),end=stamp(3600000))=>env.app.inject({url:'/v1/internal/p01/metrics/support-labor?'+new URLSearchParams({window_start:start,window_end:end,traffic_group:group}),headers:header('reviewer')});
let a:Awaited<ReturnType<typeof fixture>>,b:Awaited<ReturnType<typeof fixture>>,entry:DTO<'SupportLaborRecord'>;
it('requires original assignment, distinct permissions, exact audit/time/rate sources and refuses all caller-controlled money',async()=>{
 a=await fixture(0);b=await fixture(0);
 expect((await record(a,a.request,'read')).statusCode).toBe(403);expect((await record(a,a.request,'write')).statusCode).toBe(403);expect((await record(a,a.request,'other')).statusCode).toBe(403);expect((await record(a,{...a.request,cost_micro:'0'})).statusCode).toBe(400);
 expect((await record(a,{...a.request,expected_ticket_revision:0})).statusCode).toBe(409);
 expect((await record(a,{...a.request,started_at:stamp(-60000)})).json().code).toBe('LABOR_ASSIGNMENT_UNVERIFIED');
 expect((await record(a,{...a.request,started_at:stamp(600000),ended_at:stamp(660000)})).json().code).toBe('LABOR_ACTIVITY_UNVERIFIED');
 expect((await record(a,{...a.request,work_kind:'FACT_ERROR_REVIEW'})).json().code).toBe('LABOR_WORK_SCOPE_INVALID');
 const bytes=await readFile(ratePath);try{await writeFile(ratePath,'{}');expect((await record(a)).json().code).toBe('LABOR_RATEBOOK_CHANGED');}finally{await writeFile(ratePath,bytes);}
 expect((await env.db.pool.query('SELECT id FROM support_labor_records')).rowCount).toBe(0);
});
it('serializes the same original entry, rejects concurrent cross-ticket overlap and leaves buyer budgets and financial ledger untouched',async()=>{
 const before=(await env.db.pool.query('SELECT id,spent_micro,reserved_micro,budget_micro,deadline_at,data,private FROM orders ORDER BY id')).rows;
 const responses=await Promise.all(Array.from({length:8},()=>record(a)));expect(responses.every(r=>r.statusCode===200),responses.map(r=>r.body).join('\n')).toBe(true);entry=responses[0]!.json().data;expect(responses.every(r=>r.json().data.labor_id===entry.labor_id)).toBe(true);
 expect(entry).toMatchObject({duration_ms:60000,hourly_rate_micro:'100000003',cost_micro:'1666667',state:'PENDING',currency:'CNY_MICRO'});
 expect((await record(b)).json().code).toBe('LABOR_INTERVAL_OVERLAP');expect((await env.db.pool.query('SELECT id FROM support_labor_records')).rowCount).toBe(1);
 const row=(await env.db.pool.query('SELECT * FROM support_labor_records WHERE id=$1',[entry.labor_id])).rows[0];const client=await env.db.pool.connect();try{await client.query('BEGIN');await expect(client.query('INSERT INTO support_labor_records SELECT '+Object.keys(row).map((key,n)=>key==='id'?'$1':key==='request_hash'?'$2':'r.'+key).join(',')+' FROM support_labor_records r WHERE id=$3',[id('labor'),hash('different'),entry.labor_id])).rejects.toThrow('overlaps');}finally{await client.query('ROLLBACK');client.release();}
 expect((await env.db.pool.query('SELECT id,spent_micro,reserved_micro,budget_micro,deadline_at,data,private FROM orders ORDER BY id')).rows).toEqual(before);expect((await env.db.pool.query('SELECT id FROM ledger_entries')).rowCount).toBe(0);
});
it('counts only independently approved nonvoid labor and never claims complete cost or real automatic success',async()=>{
 expect((await review(entry.labor_id,'APPROVE','recorder')).statusCode).toBe(403);
 const initial=await summary();expect(initial.statusCode,initial.body).toBe(200);let value=initial.json().data;expect(value).toMatchObject({recorded_entries:1,pending_entries:1,approved_cost_micro:'0',complete_cost_micro:null,automatic_success_ratio:null,coverage:'RECORDED_SUPPORT_LABOR_SUBSET_NOT_COMPLETE'});
 const approved=await review(entry.labor_id,'APPROVE');expect(approved.statusCode,approved.body).toBe(200);expect(approved.json().data.state).toBe('APPROVED');
 value=(await summary()).json().data;expect(value).toMatchObject({approved_entries:1,approved_orders:1,approved_duration_ms:'60000',approved_cost_micro:'1666667',pending_entries:0});
 const boundary=(await summary('ALL',stamp(60000),stamp(60001))).json().data;expect(boundary.approved_entries).toBe(1);const excluded=(await summary('ALL',stamp(0),stamp(60000))).json().data;expect(excluded.recorded_entries).toBe(0);
 expect((await review(entry.labor_id,'REJECT')).statusCode).toBe(409);
 const list=await env.app.inject({url:a.url+'?limit=1',headers:header('reviewer')});expect(list.statusCode,list.body).toBe(200);expect(list.json().data.items[0].state).toBe('APPROVED');for(const secret of ['actor','tenant_id','owner_id','reason_hash','activity_evidence','rate_snapshot'])expect(list.body).not.toContain('"'+secret+'"');
 expect((await review(entry.labor_id,'VOID')).json().data.state).toBe('VOIDED');expect((await summary()).json().data).toMatchObject({voided_entries:1,approved_cost_micro:'0',approved_entries:0});
 for(const table of ['support_labor_records','support_labor_reviews','support_labor_voids'])await expect(env.db.pool.query('DELETE FROM '+table)).rejects.toThrow('immutable');
 const again=await record(b);expect(again.statusCode,again.body).toBe(200);expect(again.json().data.state).toBe('PENDING');expect((await review(again.json().data.labor_id,'REJECT')).json().data.state).toBe('REJECTED');
});
it('paginates bounded original ticket records with actor-bound cursors and keeps historic null product metrics',async()=>{
 const c=await fixture(120000);const one=await record(c);expect(one.statusCode,one.body).toBe(200);
 await env.db.pool.query("INSERT INTO audit_events(id,tenant_id,actor,action,target,trace_id,payload_hash,occurred_at) VALUES($1,$2,$3,'SUPPORT_DETAIL_READ',$4,$5,$6,$7)",[id('audit'),c.principal.tenantId,actor,c.ticket.ticket_id,id('trace'),hash({synthetic:true}),stamp(181000)]);
 const two=await record(c,{...c.request,started_at:stamp(180000),ended_at:stamp(240000)});expect(two.statusCode,two.body).toBe(200);
 const first=await env.app.inject({url:c.url+'?limit=1',headers:header('recorder')});expect(first.statusCode).toBe(200);const page=first.json().data;expect(page.next_cursor).toBeTruthy();
 const next=await env.app.inject({url:c.url+'?limit=1&cursor='+encodeURIComponent(page.next_cursor),headers:header('recorder')});expect(next.statusCode,next.body).toBe(200);expect(next.json().data.items[0].labor_id).not.toBe(page.items[0].labor_id);
 expect((await env.app.inject({url:c.url+'?cursor='+encodeURIComponent(page.next_cursor),headers:header('reviewer')})).statusCode).toBe(400);
 for(const suffix of ['?limit=51','?limit=0','?limit=1&limit=2','?order_id=foreign','?cursor='])expect((await env.app.inject({url:c.url+suffix,headers:header('recorder')})).statusCode).toBe(400);
 const old=await env.app.inject({url:'/v1/internal/p01/metrics/product-insights?'+new URLSearchParams({window_start:stamp(-1).replace(/[.][0-9]{3}Z$/,'Z'),window_end:stamp(3600000).replace(/[.][0-9]{3}Z$/,'Z')}),headers:header('reviewer')});expect(old.statusCode,old.body).toBe(200);expect(old.json().data.costs).toMatchObject({review_support_micro:null,complete_cost_micro:null});expect(old.json().data.funnel.automatic_success_ratio).toBeNull();
});

it('allows only one overlapping original actor interval across concurrent tickets and one immutable opposing review winner',async()=>{
 const x=await fixture(300000),y=await fixture(300000),results=await Promise.all([record(x),record(y)]);
 expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);const winner=results.find(r=>r.statusCode===200)!.json().data;
 const decisions=await Promise.all([review(winner.labor_id,'APPROVE'),review(winner.labor_id,'REJECT')]);expect(decisions.map(r=>r.statusCode).sort()).toEqual([200,409]);
 expect((await env.db.pool.query('SELECT count(*) AS n FROM support_labor_reviews WHERE labor_id=$1',[winner.labor_id])).rows[0].n).toBe('1');
 const outcome=decisions.find(r=>r.statusCode===200)!.json().data;if(outcome.state==='APPROVED')expect((await review(winner.labor_id,'VOID')).statusCode).toBe(200);
 const groupTicket=await fixture(420000),r=await record(groupTicket);expect(r.statusCode,r.body).toBe(200);expect((await review(r.json().data.labor_id,'APPROVE')).statusCode).toBe(200);
 await env.db.pool.query("INSERT INTO metrics_traffic_classifications(tenant_id,owner_id,traffic_group) VALUES($1,$2,'INTERNAL_TEST')",[groupTicket.principal.tenantId,groupTicket.principal.userId]);
 const internal=await summary('INTERNAL_TEST');expect(internal.statusCode,internal.body).toBe(200);expect(internal.json().data).toMatchObject({approved_entries:1,approved_duration_ms:'60000',approved_cost_micro:'1666667',complete_cost_micro:null});
 expect((await summary('EXTERNAL')).json().data.approved_cost_micro).toBe('0');
 for(const suffix of ['&traffic_group=EXTERNAL','&unknown=value'])expect((await env.app.inject({url:'/v1/internal/p01/metrics/support-labor?'+new URLSearchParams({window_start:stamp(-1),window_end:stamp(3600000),traffic_group:'ALL'})+suffix,headers:header('reviewer')})).statusCode).toBe(400);
});

it('refuses record/review/list replays after original privacy withdrawal while retaining only the minimal historical cost subset',async()=>{
 await transaction(env.db.pool,c=>requestDeletion(c,a.principal,{scope:'ACCOUNT_MEDIA',acknowledge_inflight_contract:true}));
 expect((await record(a)).statusCode).toBe(410);expect((await review(entry.labor_id,'VOID')).statusCode).toBe(410);expect((await env.app.inject({url:a.url,headers:header('reviewer')})).statusCode).toBe(410);
 const value=await summary();expect(value.statusCode,value.body).toBe(200);expect(value.body).not.toContain(a.principal.userId);expect(value.body).not.toContain(a.principal.tenantId);expect(value.json().data.complete_cost_micro).toBeNull();
});
