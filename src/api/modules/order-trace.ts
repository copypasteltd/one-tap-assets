import type {Config} from '../config.js';
import type {Db} from '../db/pool.js';
import type {DTO,ManagementPrincipal} from '../../shared/contracts/types.js';
import {audit} from '../db/store.js';
import {requireThat,notFound} from '../lib/errors.js';
import {hash,sha256} from '../lib/crypto.js';
import {decodeTraceCursor,encodeTraceCursor,traceLimit,traceTimestamp,type TracePoint} from './order-trace-cursor.js';
import {TRACE_SOURCES,TRACE_VERSION,traceAuditAction,traceState,tracePhase,traceId,traceMoney,traceReference,type TraceSource} from './order-trace-values.js';
import {ORDER_TRACE_SQL} from './order-trace-query.js';
type TraceEvent=DTO<'OrderTrace'>['events'][number];
export interface TraceRow{source:TraceSource;record_id:string;key:string;at:string;updated_at:string|null;time_basis:'RECORD_CREATED'|'INHERITED_PARENT'|'AUDIT_OCCURRED';state:unknown;phase:unknown;parent_id:string|null;parent_source:string;attempt:number|null;amount:string|null;amount_unit:'FEN'|'MICRO'|'NONE';audit_trace:string|null;audit_action:string|null;shot_id:string|null;start_frame:number|null;end_frame:number|null}
const sourceSet=new Set<string>(TRACE_SOURCES);
const amountBasis:Partial<Record<TraceSource,TraceEvent['amount_basis']>>={ORDER:'ORDER_PRICE',QUOTE:'QUOTE_PRICE',PAYMENT:'PAYMENT_AMOUNT',REFUND:'REFUND_AMOUNT',LEDGER:'LEDGER_MOVEMENT',RESERVATION:'RESERVED_CEILING',REVISION_RESERVATION:'RESERVED_CEILING',INFERENCE:'RESERVED_CEILING',REVISION_BUDGET:'REVISION_CEILING',RUN:'RUN_SPENT',REPAIR:'REPAIR_CEILING'};
export function projectTraceRow(row:TraceRow):TraceEvent{
 requireThat(sourceSet.has(row.source)&&traceTimestamp(row.at)&&(!row.updated_at||traceTimestamp(row.updated_at)),'ORDER_TRACE_SOURCE_INVALID','追踪记录缺少可验证时间或来源',503);
 const reference=traceReference(row.source,row.record_id),money=traceMoney(row.amount),originalTrace=row.source==='AUDIT'?traceId(row.audit_trace):null;
 const frame=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=1000000?value:null;
 return{event_id:'trace_'+sha256(row.source+':'+row.record_id),kind:row.source==='AUDIT'?traceAuditAction(row.audit_action):row.source+'_OBSERVED',trace_id:originalTrace??reference,
  occurred_at:row.at,source:row.source,record_id:traceId(row.record_id)??reference,relation_ref:reference,
  parent_ref:row.parent_id&&sourceSet.has(row.parent_source)?traceReference(row.parent_source,row.parent_id):null,state:traceState(row.state),phase:tracePhase(row.phase),
  updated_at:row.updated_at,time_basis:row.time_basis,attempt:row.attempt!==null&&Number.isInteger(row.attempt)&&row.attempt>=0&&row.attempt<=2147483647?row.attempt:null,
  amount:money,amount_unit:money?row.amount_unit:'NONE',amount_basis:money?amountBasis[row.source]??null:null,trace_id_origin:originalTrace?'ORIGINAL_AUDIT':'RECORD_CORRELATION',
  shot_id:traceId(row.shot_id),start_frame:frame(row.start_frame),end_frame:frame(row.end_frame)};
}
interface OrderScope{tenant_id:string;owner_id:string;plan_id:string;snapshot_shots:'AVAILABLE'|'UNAVAILABLE_OR_REDACTED'|'INVALID_OR_OVERSIZED'}
const scopeSql="SELECT o.tenant_id,o.owner_id,q.plan_id,CASE WHEN jsonb_typeof(s.data#>'{timeline,shots}')='array' THEN CASE WHEN jsonb_array_length(s.data#>'{timeline,shots}') BETWEEN 1 AND 100 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s.data#>'{timeline,shots}') AS j(shot) WHERE NOT (COALESCE(jsonb_typeof(j.shot)='object' AND jsonb_typeof(j.shot->'shot_id')='string' AND j.shot->>'shot_id' ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' AND jsonb_typeof(j.shot->'start_frame')='number' AND jsonb_typeof(j.shot->'end_frame')='number' AND CASE WHEN j.shot->>'start_frame' ~ '^[0-9]{1,7}$' AND j.shot->>'end_frame' ~ '^[0-9]{1,7}$' THEN (j.shot->>'start_frame')::int BETWEEN 0 AND 1000000 AND (j.shot->>'end_frame')::int BETWEEN 1 AND 1000000 AND (j.shot->>'end_frame')::int>(j.shot->>'start_frame')::int ELSE false END,false))) THEN 'AVAILABLE' ELSE 'INVALID_OR_OVERSIZED' END WHEN s.data#>'{timeline,shots}' IS NULL THEN 'UNAVAILABLE_OR_REDACTED' ELSE 'INVALID_OR_OVERSIZED' END AS snapshot_shots FROM orders o JOIN quotes q ON q.tenant_id=o.tenant_id AND q.id=o.quote_id AND q.owner_id=o.owner_id JOIN plan_versions p ON p.tenant_id=q.tenant_id AND p.id=q.plan_id AND p.owner_id=o.owner_id LEFT JOIN execution_snapshots s ON s.tenant_id=o.tenant_id AND s.order_id=o.id WHERE o.id=$1";
export async function readOrderTrace(db:Db,cfg:Config,admin:ManagementPrincipal,orderId:unknown,query:unknown,requestTrace:string):Promise<DTO<'OrderTrace'>>{
 requireThat(admin.permissions.has('support:read_order_trace')||admin.permissions.has('*'),'MANAGEMENT_FORBIDDEN','当前管理身份无此权限',403);
 requireThat(typeof orderId==='string'&&!!traceId(orderId),'INVALID_REQUEST','订单编号无效',400);
 requireThat(query!==null&&typeof query==='object'&&!Array.isArray(query),'INVALID_REQUEST','追踪查询参数无效',400);
 const q=query as Record<string,unknown>;requireThat(Object.keys(q).every(k=>['cursor','limit'].includes(k)),'INVALID_REQUEST','追踪查询仅接受分页参数',400);
 const size=traceLimit(q.limit),order=(await db.query<OrderScope>(scopeSql,[orderId])).rows[0]??notFound();
 requireThat(order.snapshot_shots!=='INVALID_OR_OVERSIZED','ORDER_TRACE_SOURCE_INVALID','冻结镜头记录不完整或超过追踪容量',503);
 const scope=hash({version:TRACE_VERSION,actor:admin.actor,tenant:order.tenant_id,owner:order.owner_id,order:orderId,plan:order.plan_id}),point=decodeTraceCursor(cfg,q.cursor,scope);
 const observed=(await db.query<{at:string}>("SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS at")).rows[0]!.at;
 const asOf=point?.as_of??observed;requireThat(asOf<=observed,'INVALID_CURSOR','分页上界无效，请重新查询',400);
 const rows=(await db.query<TraceRow>(ORDER_TRACE_SQL,[order.tenant_id,orderId,asOf,point?.at??null,point?.key??null,size+1])).rows;
 const selected=rows.slice(0,size),last=selected.at(-1),expires=point?.expires??Date.now()+900000;
 const next:TracePoint|undefined=last&&rows.length>size?{version:TRACE_VERSION,scope,as_of:asOf,at:last.at,key:last.key,expires}:undefined;
 const result:DTO<'OrderTrace'>={order_id:orderId,version:TRACE_VERSION,observed_at:observed,page_started_at:asOf,events:selected.map(projectTraceRow),next_cursor:next?encodeTraceCursor(cfg,next):null,
  coverage:{mode:'PERSISTED_RECORDS_AND_ORIGINAL_AUDIT',sources:[...TRACE_SOURCES],mutable_states:'OBSERVED_NOW_NOT_HISTORICAL_SNAPSHOT',history_complete:false,pagination:'CREATION_CUTOFF_MICROSECOND_KEYSET',redaction:'FIXED_METADATA_NO_PRIVATE_CONTENT',snapshot_shots:order.snapshot_shots}};
 await audit(db,order.tenant_id,admin.actor,'ORDER_TRACE_READ',orderId,{version:TRACE_VERSION,page_size:size,returned:selected.length,has_more:!!next,scope_hash:scope},requestTrace);
 return result;
}
