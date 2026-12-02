import type {Db} from '../db/pool.js';
import type {Config} from '../config.js';
import {hash} from '../lib/crypto.js';
import {admissionRequire} from './files.js';
import {admissionBinding} from './binding.js';
export const ADMISSION_TABLES=['orders','quotes','plan_versions','execution_snapshots','render_jobs','stage_runs','agent_instances','agent_runs','agent_capabilities','agent_isolation_evidence','skill_load_evidence','inference_requests','provider_submissions','budget_reservations','agent_tool_intents','media_operations','artifacts','review_packets','review_reports','review_evidence','delivery_manifests','cleanup_receipts','payments','payment_events','refunds','ledger_entries'] as const;
type EvidenceRow={id:string;row_sha256:string;[key:string]:any};
export interface OriginalSummary{full_pack_runs:number;successful_pack_runs:number;failed_pack_runs:number;includes_failures:boolean;all_original_window_orders:true;cost_currency:'CNY_MICRO';total_spent_micro:string;blockers:{code:string;count:number}[]}
/** No caller-supplied run list: derive every paid original in the declared window,
 * including failures and late/backfilled rows. SHARE locks are bounded and require
 * the operator to evaluate a quiescent release dataset. No writes to run/billing. */
export async function admissionInventory(db:Db,cfg:Config,variantId:string,version:string,start:string,end:string){
 admissionRequire(Number.isFinite(Date.parse(start))&&Number.isFinite(Date.parse(end))&&new Date(start).toISOString()===start&&new Date(end).toISOString()===end&&Date.parse(start)<Date.parse(end)&&Date.parse(end)<=Date.now(),'ADMISSION_WINDOW_INVALID');
 await db.query("SET LOCAL TIME ZONE 'UTC'");
 const current=await admissionBinding(db,cfg,variantId,version);await db.query("SET LOCAL lock_timeout='5s'");
 await db.query('LOCK TABLE '+ADMISSION_TABLES.join(',')+' IN SHARE MODE');
 const orders=(await db.query<EvidenceRow>('SELECT o.*,p.id AS plan_id,s.hash AS snapshot_hash,s.data AS snapshot, (SELECT min(m.delivered_at) FROM delivery_manifests m WHERE m.tenant_id=o.tenant_id AND m.order_id=o.id) AS delivered_at '+
 'FROM orders o JOIN quotes q ON q.tenant_id=o.tenant_id AND q.id=o.quote_id JOIN plan_versions p ON p.tenant_id=q.tenant_id AND p.id=q.plan_id '+
 'LEFT JOIN execution_snapshots s ON s.tenant_id=o.tenant_id AND s.order_id=o.id '+
 "WHERE p.variant_version_id=$1 AND o.payment_state='CONFIRMED' AND o.created_at>=$2::timestamptz AND o.created_at<$3::timestamptz ORDER BY o.id LIMIT 1001",[current.row.id,start,end])).rows;
 admissionRequire(orders.length<=1000,'ADMISSION_INVENTORY_LIMIT');
 const ids=orders.map(o=>o.id),plans=orders.map(o=>o.plan_id),quotes=orders.map(o=>o.quote_id);
 const stage="(s.scope_type='ORDER' AND s.scope_id=ANY($1)) OR (s.scope_type='PLAN' AND s.scope_id=ANY($2))";
 const instances='SELECT i.id FROM agent_instances i WHERE i.order_id=ANY($1) OR i.preview_session_id=ANY($2)';
 const runs='SELECT r.id FROM agent_runs r WHERE r.instance_id IN ('+instances+')';
 const scoped:Record<typeof ADMISSION_TABLES[number],string>={
 orders:'t.id=ANY($1)',quotes:'t.id=ANY($3)',plan_versions:'t.id=ANY($2)',execution_snapshots:'t.order_id=ANY($1)',render_jobs:'t.order_id=ANY($1)',
 stage_runs:"(t.scope_type='ORDER' AND t.scope_id=ANY($1)) OR (t.scope_type='PLAN' AND t.scope_id=ANY($2))",
 agent_instances:'t.id IN ('+instances+')',agent_runs:'t.instance_id IN ('+instances+')',agent_capabilities:'t.stage_run_id IN (SELECT s.id FROM stage_runs s WHERE '+stage+')',
 agent_isolation_evidence:'t.instance_id IN ('+instances+')',skill_load_evidence:'t.run_id IN ('+runs+')',inference_requests:'t.run_id IN ('+runs+')',
 provider_submissions:'t.order_id=ANY($1)',budget_reservations:'t.order_id=ANY($1)',agent_tool_intents:'t.stage_run_id IN (SELECT s.id FROM stage_runs s WHERE '+stage+')',
 media_operations:'t.order_id=ANY($1)',artifacts:'t.order_id=ANY($1)',review_packets:'t.order_id=ANY($1)',review_reports:'t.packet_id IN (SELECT p.id FROM review_packets p WHERE p.order_id=ANY($1))',
 review_evidence:'t.order_id=ANY($1)',delivery_manifests:'t.order_id=ANY($1)',cleanup_receipts:'t.instance_id IN ('+instances+')',payments:'t.order_id=ANY($1)',
 payment_events:'t.payment_id IN (SELECT p.id FROM payments p WHERE p.order_id=ANY($1))',refunds:'t.order_id=ANY($1)',ledger_entries:'t.order_id=ANY($1)',
 };
 let total=0,totalBytes=0;const tables:{table:string;count:number;sha256:string}[]=[],rows=new Map<string,EvidenceRow[]>();
 for(const table of ADMISSION_TABLES){const where='('+scoped[table]+') AND cardinality($1::text[])>=0 AND cardinality($2::text[])>=0 AND cardinality($3::text[])>=0';
  const bound=(await db.query<{rows:string;bytes:string}>('SELECT count(*)::text AS rows,COALESCE(sum(octet_length(body)),0)::text AS bytes FROM (SELECT to_jsonb(t)::text AS body FROM '+table+' t WHERE '+where+' LIMIT 20001) selected',[ids,plans,quotes])).rows[0]!;totalBytes+=Number(bound.bytes);
  admissionRequire(Number(bound.rows)<=20000&&Number(bound.bytes)<=16000000&&totalBytes<=64000000,'ADMISSION_INVENTORY_LIMIT');
  const list=(await db.query<EvidenceRow>("SELECT t.*,encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_sha256 FROM "+table+' t WHERE ('+scoped[table]+') AND cardinality($1::text[])>=0 AND cardinality($2::text[])>=0 AND cardinality($3::text[])>=0 ORDER BY t.id LIMIT 20001',[ids,plans,quotes])).rows;
  total+=list.length;admissionRequire(list.length<=20000&&total<=100000,'ADMISSION_INVENTORY_LIMIT');rows.set(table,list);tables.push({table,count:list.length,sha256:hash(list.map(r=>({id:r.id,sha256:r.row_sha256})))});
 }
 const all=(table:string)=>rows.get(table)??[],block:Record<string,number>={};let successful=0,failed=0;
 const issue=(code:string)=>{block[code]=(block[code]??0)+1;};
 for(const o of orders){const c=o.private.contract;
  if(!c||hash(c)!==o.private.contract_hash||hash(c.source)!==hash(current.row.private.source)||hash(c.codex_contract)!==hash(current.row.private.codex_contract)||current.models.some(m=>!c.model_versions?.some((v:unknown)=>hash(v)===hash(m.data))))issue('ORIGINAL_CONTRACT_MISMATCH');
  if(!o.snapshot||hash(o.snapshot)!==o.snapshot_hash)issue('ORIGINAL_SNAPSHOT_MISSING');
  if(BigInt(o.reserved_micro)!==0n||BigInt(o.spent_micro)!==all('budget_reservations').filter(r=>r.order_id===o.id&&r.state==='SETTLED').reduce((n,r)=>n+BigInt(String(r.settled_micro)),0n))issue('ORIGINAL_COST_UNRESOLVED');
  if(o.fulfillment_state==='DELIVERED'){
   successful++;if(!o.delivered_at||!o.deadline_at||o.delivered_at>o.deadline_at)issue('DELIVERY_DEADLINE_NOT_MET');
   const packets=all('review_packets').filter(r=>r.order_id===o.id&&r.data.publication_decision==='PUBLISHED');if(!packets.length)issue('PUBLISHED_PACKET_MISSING');
   for(const p of packets){const reviews=all('review_reports').filter(r=>r.packet_id===p.id);if(!['REVIEW_FACTS','REVIEW_STYLE'].every(role=>reviews.some(r=>r.role===role&&r.verdict==='PASS'&&r.data.evidence_complete===true)))issue('INDEPENDENT_REVIEW_MISSING');}
   const stages=all('stage_runs').filter(r=>r.scope_id===o.id);if(!['PRODUCTION','POST','QC','REVIEW_FACTS','REVIEW_STYLE','DELIVER'].every(name=>stages.some(r=>r.stage_name===name&&r.state==='SUCCEEDED')))issue('FULL_STAGES_MISSING');
   const instances=all('agent_instances').filter(r=>r.order_id===o.id||r.preview_session_id===o.plan_id),runs=all('agent_runs').filter(r=>instances.some(i=>i.id===r.instance_id));
   for(const role of ['CONTENT','PRODUCTION','POST','REVIEW_FACTS','REVIEW_STYLE'])if(!runs.some(r=>r.role===role&&r.state==='SUCCEEDED'&&all('agent_isolation_evidence').some(e=>e.run_id===r.id&&e.data.mode==='ADMITTED_NATIVE'&&e.data.isolation==='NATIVE_RESTRICTED_IDENTITY'&&e.data.virtualization==='FORBIDDEN'&&e.admission_hash===hash(r.private.runtime_admission??null))&&all('skill_load_evidence').some(e=>e.run_id===r.id&&e.bundle_hash===(current.row.private.codex_contract as Record<string,unknown>).skill_bundle_hash)&&r.thread_id&&r.runtime_process_ref&&r.role_identity_ref&&all('inference_requests').some(e=>e.run_id===r.id&&e.state==='SUCCEEDED'&&e.response_key&&e.actual_micro!==null)))issue('REAL_ROLE_PROVENANCE_MISSING');
  }else if(['FAILED','CANCELLED','EXPIRED'].includes(o.fulfillment_state)){
   failed++;if(!all('refunds').some(r=>r.order_id===o.id&&r.state==='REFUNDED'))issue('FAILED_ORDER_REFUND_UNRESOLVED');
  }else issue('ORDER_NOT_TERMINAL');
 }
 for(const r of all('budget_reservations'))if(!['SETTLED','RELEASED'].includes(r.state)||r.settled_micro===null||BigInt(r.settled_micro)<0n||BigInt(r.settled_micro)>BigInt(r.amount_micro))issue('COST_RESERVATION_UNRESOLVED');
 for(const r of all('provider_submissions'))if(!['SUCCEEDED','FAILED'].includes(r.state)||r.private.billing_valid!==true)issue('PROVIDER_COST_UNRESOLVED');
 for(const r of all('inference_requests'))if(!['SUCCEEDED','FAILED'].includes(r.state)||r.actual_micro===null||BigInt(r.actual_micro)<0n||BigInt(r.actual_micro)>BigInt(r.reserved_micro))issue('INFERENCE_COST_UNRESOLVED');
 for(const r of all('stage_runs'))if(!['SUCCEEDED','FAILED','CANCELLED'].includes(r.state))issue('STAGE_NOT_TERMINAL');
 for(const r of all('agent_runs'))if(!['SUCCEEDED','FAILED','CANCELLED'].includes(r.state))issue('ROLE_NOT_TERMINAL');
 for(const r of all('agent_instances'))if(r.state!=='RELEASED'||!all('cleanup_receipts').some(e=>e.instance_id===r.id&&e.state==='RELEASED'&&e.data.processes_stopped===true&&e.data.capabilities_revoked===true&&e.data.temporary_files_removed===true&&e.data.runtime_history_removed===true))issue('INSTANCE_RELEASE_NOT_VERIFIED');
 for(const r of all('agent_tool_intents'))if(!['SUCCEEDED','FAILED','CANCELLED'].includes(r.state))issue('TOOL_NOT_TERMINAL');
 for(const o of orders){
  const payment=all('payments').find(p=>p.order_id===o.id);
  if(!payment||payment.state!=='CONFIRMED'||payment.amount_fen!==o.amount_fen||payment.provider!==o.channel||!payment.provider_order_id||!payment.merchant_id||payment.intent_key!=='payment:'+o.id
   ||!all('payment_events').some(e=>e.payment_id===payment.id&&e.provider===payment.provider&&e.merchant_id===payment.merchant_id&&/^[a-f0-9]{64}$/.test(e.raw_hash))
   ||all('ledger_entries').filter(e=>e.order_id===o.id&&e.entry_type==='PAYMENT').length!==1||!all('ledger_entries').some(e=>e.order_id===o.id&&e.event_key==='paid:'+payment.id&&e.amount_fen===o.amount_fen&&e.currency==='CNY'))issue('PAYMENT_LEDGER_UNVERIFIED');
  if(o.fulfillment_state==='DELIVERED'&&all('refunds').some(r=>r.order_id===o.id&&!['FAILED','CANCELLED'].includes(r.state)))issue('DELIVERED_ORDER_REFUND');
  for(const refund of all('refunds').filter(r=>r.order_id===o.id))if(refund.state!=='REFUNDED'||refund.amount_fen!==o.amount_fen||refund.payment_id!==payment?.id||!all('ledger_entries').some(e=>e.order_id===o.id&&e.event_key==='refunded:'+refund.id&&e.entry_type==='REFUND'&&e.amount_fen===refund.amount_fen))issue('REFUND_LEDGER_UNVERIFIED');
 }
 for(const run of all('agent_runs')){
  const admission=run.private.runtime_admission,cc=current.row.private.codex_contract as Record<string,unknown>;
  if(!admission||admission.runtime_sha256!==cc.runtime_sha256||admission.runtime_build_id!==cc.runtime_build_id||admission.protocol_version!==cc.protocol_version||admission.model_version_id!==cc.model_version_id||admission.rate_version_id!==cc.rate_version_id)issue('ROLE_RUNTIME_VERSION_MISMATCH');
  const requests=all('inference_requests').filter(i=>i.run_id===run.id);
  if(requests.some(i=>i.actual_micro===null)||BigInt(run.spent_micro)!==requests.reduce((n,i)=>n+BigInt(i.actual_micro??0),0n))issue('ROLE_SPEND_UNVERIFIED');
 }
 for(const packet of all('review_packets').filter(p=>p.data.publication_decision==='PUBLISHED')){
  const reports=all('review_reports').filter(r=>r.packet_id===packet.id),facts=reports.filter(r=>r.role==='REVIEW_FACTS'&&r.verdict==='PASS'),style=reports.filter(r=>r.role==='REVIEW_STYLE'&&r.verdict==='PASS');
  if(facts.length!==1||style.length!==1){issue('INDEPENDENT_REVIEW_AMBIGUOUS');continue;}
  const pair=[facts[0]!,style[0]!],runs=pair.map(r=>all('agent_runs').find(a=>a.id===r.run_id));
  if(new Set(pair.map(r=>r.run_id)).size!==2||new Set(pair.map(r=>r.thread_id)).size!==2||runs.some((r,n)=>!r||r.role!==pair[n]!.role||r.thread_id!==pair[n]!.thread_id||r.input_hash!==packet.snapshot_hash)||new Set(runs.map(r=>r?.runtime_process_ref)).size!==2||new Set(runs.map(r=>r?.role_identity_ref)).size!==2)issue('INDEPENDENT_REVIEW_IDENTITY_MISMATCH');
 }
 for(const request of all('inference_requests')){
  const reservation=all('budget_reservations').filter(b=>b.intent_key===request.intent_key&&b.order_id===request.scope_id);
  if(request.scope_type==='ORDER'&&(reservation.length!==1||String(reservation[0]!.amount_micro)!==String(request.reserved_micro)||String(reservation[0]!.settled_micro)!==String(request.actual_micro)))issue('INFERENCE_ORIGINAL_RESERVATION_MISMATCH');
 }
 const summary:OriginalSummary={full_pack_runs:orders.length,successful_pack_runs:successful,failed_pack_runs:failed,includes_failures:failed>0,all_original_window_orders:true,cost_currency:'CNY_MICRO',total_spent_micro:orders.reduce((n,o)=>n+BigInt(o.spent_micro),0n).toString(),blockers:Object.entries(block).sort().map(([code,count])=>({code,count}))};
 const inventory={version:'YPCC-ADMISSION-INVENTORY-1',variant_version_id:current.row.id,binding_sha256:current.binding_hash,window_start:start,window_end:end,tables,orders:orders.map(o=>({order_id:o.id,snapshot_sha256:o.snapshot_hash})),summary};
 return{...current,inventory,inventory_hash:hash(inventory),summary};
}
export function assertInventoryEligible(summary:OriginalSummary){admissionRequire(summary.full_pack_runs>=30&&summary.includes_failures&&summary.successful_pack_runs*10>=summary.full_pack_runs*9&&!summary.blockers.length,'ADMISSION_ORIGINAL_RUNS_INSUFFICIENT');}
