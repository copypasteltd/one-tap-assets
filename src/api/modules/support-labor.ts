import type {Db} from '../db/pool.js';
import type {Config} from '../config.js';
import type {DTO,ManagementPrincipal} from '../../shared/contracts/types.js';
import {id,hash} from '../lib/crypto.js';
import {audit} from '../db/store.js';
import {requireThat,notFound} from '../lib/errors.js';
import {validate} from '../lib/validation.js';
import {staffTicket} from './support-desk.js';
import {laborDuration,laborCost,laborRate,laborTimestamp} from './support-labor-policy.js';
import {cursor} from '../lib/pagination.js';
interface LaborRow{id:string;tenant_id:string;owner_id:string;order_id:string;ticket_id:string;actor:string;work_kind:DTO<'SupportLaborRecord'>['work_kind'];started_at:Date;ended_at:Date;duration_ms:string;rate_id:string;ratebook_sha256:string;hourly_rate_micro:string;cost_micro:string;rate_snapshot:unknown;activity_evidence:unknown;evidence_hash:string;request_hash:string;created_at:Date;review_decision:'APPROVE'|'REJECT'|null;review_reason_hash:string|null;voided:boolean}
const selection="SELECT r.*,v.decision AS review_decision,v.reason_hash AS review_reason_hash,(x.labor_id IS NOT NULL) AS voided FROM support_labor_records r LEFT JOIN support_labor_reviews v ON v.labor_id=r.id LEFT JOIN support_labor_voids x ON x.labor_id=r.id ";
function permission(admin:ManagementPrincipal,...names:string[]){requireThat(names.every(n=>admin.permissions.has(n)||admin.permissions.has('*')),'MANAGEMENT_FORBIDDEN','当前管理身份无该人工工时操作权限',403);requireThat(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(admin.actor),'LABOR_ACTOR_INVALID','工时身份标识无效',403);}
function dto(r:LaborRow):DTO<'SupportLaborRecord'>{
 const snapshot=r.rate_snapshot as {rate_id?:unknown;work_kind?:unknown;hourly_rate_micro?:unknown;effective_from?:unknown;effective_until?:unknown},proof=r.activity_evidence as {rate_snapshot_sha256?:unknown;ratebook_sha256?:unknown;ticket_id?:unknown;order_id?:unknown;actor?:unknown};
 requireThat(snapshot&&proof&&hash(snapshot)===proof.rate_snapshot_sha256&&proof.ratebook_sha256===r.ratebook_sha256&&proof.ticket_id===r.ticket_id&&proof.order_id===r.order_id&&proof.actor===r.actor
  &&snapshot.rate_id===r.rate_id&&snapshot.work_kind===r.work_kind&&snapshot.hourly_rate_micro===r.hourly_rate_micro&&laborTimestamp(snapshot.effective_from)&&laborTimestamp(snapshot.effective_until)
  &&snapshot.effective_from<=r.started_at.toISOString()&&snapshot.effective_until>=r.ended_at.toISOString(),'LABOR_RECORD_CHANGED','原费率快照与工时证据绑定不一致',503);
 const duration=Number(r.duration_ms);requireThat(laborCost(duration,r.hourly_rate_micro)===r.cost_micro&&r.ended_at.getTime()-r.started_at.getTime()===duration&&hash(r.activity_evidence)===r.evidence_hash,'LABOR_RECORD_CHANGED','原工时费率时长或证据摘要不一致',503);
 return{labor_id:r.id,ticket_id:r.ticket_id,order_id:r.order_id,work_kind:r.work_kind,started_at:r.started_at.toISOString(),ended_at:r.ended_at.toISOString(),duration_ms:duration,rate_id:r.rate_id,ratebook_sha256:r.ratebook_sha256,hourly_rate_micro:r.hourly_rate_micro,cost_micro:r.cost_micro,currency:'CNY_MICRO',state:r.voided?'VOIDED':r.review_decision==='APPROVE'?'APPROVED':r.review_decision==='REJECT'?'REJECTED':'PENDING',evidence_basis:'STAFF_REPORTED_REVIEWED_NOT_AUTOMATICALLY_OBSERVED',created_at:r.created_at.toISOString()};
}
async function laborRow(db:Db,laborId:string){return(await db.query<LaborRow>(selection+'WHERE r.id=$1',[laborId])).rows[0]??notFound();}
export async function recordSupportLabor(db:Db,cfg:Config,admin:ManagementPrincipal,ticketId:string,raw:DTO<'SupportLaborRecordRequest'>,traceId:string):Promise<DTO<'SupportLaborRecord'>>{
 permission(admin,'support:labor_record','support:write');await db.query("SET LOCAL lock_timeout='5s'");const request=validate('SupportLaborRecordRequest',raw),ticket=await staffTicket(db,ticketId,true);
 requireThat(ticket.content_available,'SUPPORT_CONTENT_REVOKED','原工单已撤权，不能新登记人工工作',410);
 requireThat(ticket.private?.assigned_actor===admin.actor,'SUPPORT_ASSIGNEE_REQUIRED','仅原接手人可申报该工单工作',403);
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended('support-labor-actor:'||$1,0))",[admin.actor]);
 const digest=hash({actor:admin.actor,ticket_id:ticket.id,request}),prior=(await db.query<{id:string}>('SELECT id FROM support_labor_records WHERE actor=$1 AND request_hash=$2',[admin.actor,digest])).rows[0];
 if(prior)return dto(await laborRow(db,prior.id));
 requireThat((ticket.data.revision??0)===request.expected_ticket_revision,'SUPPORT_REVISION_CHANGED','工单已变化，请核对原工作后登记',409);
 requireThat(['PROCESSING','RESOLVED'].includes(ticket.state),'LABOR_TICKET_STATE_INVALID','仅处理中或已解决的原工单可登记工作',422);
 if(request.work_kind==='FACT_ERROR_REVIEW')requireThat(['PRODUCT_ERROR','GENERATION','OTHER'].includes(ticket.data.category),'LABOR_WORK_SCOPE_INVALID','事实错误工时须绑定原素材问题工单',422);
 if(request.work_kind==='PLATFORM_REPAIR_SUPPORT')requireThat(typeof (ticket.private?.platform_repair as {revision_id?:unknown}|undefined)?.revision_id==='string','LABOR_WORK_SCOPE_INVALID','纠错工时须绑定原工单已关联的纠错请求',422);
 const now=(await db.query<{now:Date}>('SELECT clock_timestamp() AS now')).rows[0]!.now.getTime(),duration=laborDuration(request.started_at,request.ended_at,now),assigned=ticket.private?.assigned_at;
 requireThat(laborTimestamp(assigned)&&request.started_at>=assigned&&Date.parse(request.started_at)>=ticket.created_at.getTime(),'LABOR_ASSIGNMENT_UNVERIFIED','工时不得早于原接手记录，历史缺少接手时点不能推测补记',422);
 const activity=(await db.query<{id:string;action:string;payload_hash:string}>("SELECT id,action,payload_hash FROM audit_events WHERE actor=$1 AND target=$2 AND (tenant_id=$3 OR tenant_id IS NULL) AND action=ANY($4::text[]) AND occurred_at>=$5::timestamptz AND occurred_at<=$6::timestamptz ORDER BY occurred_at,id LIMIT 101",
 [admin.actor,ticket.id,ticket.tenant_id,['processSupportTicket','SUPPORT_DETAIL_READ','SUPPORT_EVIDENCE_READ','SUPPORT_REPAIR_CONTEXT_READ','SUPPORT_REPAIR_IMAGE_READ'],request.started_at,request.ended_at])).rows;
 requireThat(activity.length>0&&activity.length<=100,'LABOR_ACTIVITY_UNVERIFIED','该完整区间内须有原工单处理审计，不能仅凭工时自报',422);
 const overlap=await db.query("SELECT r.id FROM support_labor_records r WHERE actor=$1 AND started_at<$3::timestamptz AND ended_at>$2::timestamptz AND NOT EXISTS(SELECT 1 FROM support_labor_reviews v WHERE v.labor_id=r.id AND v.decision='REJECT') AND NOT EXISTS(SELECT 1 FROM support_labor_voids v WHERE v.labor_id=r.id) LIMIT 1",[admin.actor,request.started_at,request.ended_at]);
 requireThat(!overlap.rowCount,'LABOR_INTERVAL_OVERLAP','同一人员已有待审或批准工时覆盖该时段，不能跨工单重复计费',409);
 const rate=await laborRate(cfg,request.rate_id,request.work_kind,request.started_at,request.ended_at),cost=laborCost(duration,rate.rate.hourly_rate_micro),laborId=id('labor');
 requireThat(request.expected_ratebook_sha256===undefined||request.expected_ratebook_sha256===rate.ratebook_sha256,'LABOR_RATEBOOK_CHANGED','费率表已变化，请重新核对原工时再登记',409);
 const evidence={version:'YPCC-SUPPORT-LABOR-EVIDENCE-1',basis:'STAFF_REPORTED_WITH_ORIGINAL_AUDIT_NOT_WORK_OBSERVATION',ticket_id:ticket.id,ticket_revision:request.expected_ticket_revision,order_id:ticket.order_id,assigned_at:assigned,actor:admin.actor,activity:activity.map(a=>({id:a.id,action:a.action,payload_sha256:a.payload_hash})),rate_snapshot_sha256:rate.snapshot_sha256,ratebook_sha256:rate.ratebook_sha256};
 await db.query('INSERT INTO support_labor_records(id,tenant_id,owner_id,order_id,ticket_id,actor,work_kind,started_at,ended_at,duration_ms,rate_id,ratebook_sha256,hourly_rate_micro,cost_micro,rate_snapshot,activity_evidence,evidence_hash,request_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)',
 [laborId,ticket.tenant_id,ticket.owner_id,ticket.order_id,ticket.id,admin.actor,request.work_kind,request.started_at,request.ended_at,duration,rate.rate.rate_id,rate.ratebook_sha256,rate.rate.hourly_rate_micro,cost,JSON.stringify(rate.rate),JSON.stringify(evidence),hash(evidence),digest]);
 await audit(db,ticket.tenant_id,admin.actor,'SUPPORT_LABOR_RECORDED',ticket.id,{labor_id:laborId,evidence_sha256:hash(evidence),cost_micro:cost},traceId);return dto(await laborRow(db,laborId));
}
export async function reviewSupportLabor(db:Db,admin:ManagementPrincipal,laborId:string,raw:DTO<'SupportLaborReviewRequest'>,traceId:string):Promise<DTO<'SupportLaborRecord'>>{
 permission(admin,'support:labor_review','support:read');await db.query("SET LOCAL lock_timeout='5s'");const request=validate('SupportLaborReviewRequest',raw),hint=await laborRow(db,laborId),ticket=await staffTicket(db,hint.ticket_id,true);
 requireThat(ticket.content_available,'SUPPORT_CONTENT_REVOKED','原工单已撤权，不能重新审批或读取原内容',410);
 requireThat(hint.actor!==admin.actor,'LABOR_INDEPENDENT_REVIEW_REQUIRED','申报人不能自行审批或作废自己的工时',403);
 requireThat(request.reason===request.reason.trim()&&request.reason.length>=4,'LABOR_REVIEW_REASON_INVALID','请填写完整复核理由',422);
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended('support-labor-actor:'||$1,0))",[hint.actor]);await db.query('SELECT id FROM support_labor_records WHERE id=$1 FOR UPDATE',[laborId]);
 const row=await laborRow(db,laborId);dto(row);const reason=hash(request.reason);
 if(request.action==='VOID'){
  requireThat(row.review_decision==='APPROVE','LABOR_REVIEW_TRANSITION_INVALID','只有已批准工时可作废',409);
  const old=(await db.query<{reason_hash:string;actor:string}>('SELECT actor,reason_hash FROM support_labor_voids WHERE labor_id=$1',[laborId])).rows[0];
  if(old)requireThat(old.actor===admin.actor&&old.reason_hash===reason,'LABOR_REVIEW_ALREADY_DECIDED','该工时已作废，请查询原记录',409);
  else{await db.query('INSERT INTO support_labor_voids(labor_id,actor,reason_hash) VALUES($1,$2,$3)',[laborId,admin.actor,reason]);await audit(db,ticket.tenant_id,admin.actor,'SUPPORT_LABOR_VOIDED',ticket.id,{labor_id:laborId,reason_sha256:reason},traceId);}
 }else{
  if(row.review_decision){const old=(await db.query<{actor:string;decision:string;reason_hash:string}>('SELECT actor,decision,reason_hash FROM support_labor_reviews WHERE labor_id=$1',[laborId])).rows[0]!;requireThat(old.actor===admin.actor&&old.decision===request.action&&old.reason_hash===reason,'LABOR_REVIEW_ALREADY_DECIDED','原审批已提交，不可覆盖；批准后纠错请另行作废',409);}
  else{await db.query('INSERT INTO support_labor_reviews(labor_id,actor,decision,reason_hash) VALUES($1,$2,$3,$4)',[laborId,admin.actor,request.action,reason]);await audit(db,ticket.tenant_id,admin.actor,'SUPPORT_LABOR_REVIEWED',ticket.id,{labor_id:laborId,decision:request.action,reason_sha256:reason},traceId);}
 }
 return dto(await laborRow(db,laborId));
}
export async function listSupportLabor(db:Db,cfg:Config,admin:ManagementPrincipal,ticketId:string,raw:unknown):Promise<DTO<'SupportLaborList'>>{
 permission(admin,'support:labor_read','support:read');const ticket=await staffTicket(db,ticketId);requireThat(ticket.content_available,'SUPPORT_CONTENT_REVOKED','原工单已撤权，不能读取工时关联详情',410);
 requireThat(raw!==null&&typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw).every(k=>['limit','cursor'].includes(k)),'INVALID_REQUEST','工时列表仅接受原分页参数',400);const q=raw as Record<string,unknown>;
 requireThat(q.limit===undefined||typeof q.limit==='string'&&/^[1-9][0-9]?$/.test(q.limit)&&Number(q.limit)<=50,'INVALID_LIMIT','工时每页数量须1至50',400);const size=q.limit===undefined?20:Number(q.limit);
 requireThat(q.cursor===undefined||typeof q.cursor==='string'&&q.cursor.length>0,'INVALID_CURSOR','工时分页无效',400);
 const scope='support-labor:'+hash({actor:admin.actor,ticket:ticket.id,tenant:ticket.tenant_id,owner:ticket.owner_id}),point=cursor.decode(cfg,q.cursor as string|undefined,scope);
 const records=(await db.query<LaborRow>(selection+'WHERE r.tenant_id=$1 AND r.ticket_id=$2 AND ($3::timestamptz IS NULL OR (r.created_at,r.id)<($3,$4)) ORDER BY r.created_at DESC,r.id DESC LIMIT $5',[ticket.tenant_id,ticket.id,point?.createdAt??null,point?.id??null,size+1])).rows;
 const slice=records.slice(0,size),last=slice.at(-1);await audit(db,ticket.tenant_id,admin.actor,'SUPPORT_LABOR_LIST_READ',ticket.id,{returned:slice.length},id('trace'));
 return{items:slice.map(dto),next_cursor:last&&records.length>size?cursor.encode(cfg,{id:last.id,createdAt:last.created_at.toISOString()},scope):null};
}
export {dto as laborRecordDto,laborRow as readLaborRow};
export async function supportLaborSummary(db:Db,query:{window_start?:unknown;window_end?:unknown;traffic_group?:unknown}):Promise<DTO<'SupportLaborSummary'>>{
 requireThat(Object.keys(query).every(k=>['window_start','window_end','traffic_group'].includes(k)),'INVALID_REQUEST','工时统计仅接受时间和流量分组',400);const start=query.window_start,end=query.window_end;requireThat(laborTimestamp(start)&&laborTimestamp(end)&&Date.parse(end)>Date.parse(start)&&Date.parse(end)-Date.parse(start)<=90*86400000,'METRICS_WINDOW_INVALID','工时统计须使用有效UTC毫秒起止时间，单次最多90天',400);const window={window_start:start,window_end:end},group=query.traffic_group??'ALL';
 requireThat(typeof group==='string'&&['ALL','UNCLASSIFIED','INTERNAL_TEST','EXTERNAL'].includes(group),'METRICS_GROUP_INVALID','流量分组无效',400);
 const data=(await db.query<{recorded:string;pending:string;approved:string;rejected:string;voided:string;orders:string;duration:string;cost:string}>(
 "WITH chosen AS MATERIALIZED (SELECT r.*,v.decision,x.labor_id AS void_id FROM support_labor_records r LEFT JOIN support_labor_reviews v ON v.labor_id=r.id LEFT JOIN support_labor_voids x ON x.labor_id=r.id LEFT JOIN metrics_traffic_classifications c ON c.tenant_id=r.tenant_id AND c.owner_id=r.owner_id WHERE r.ended_at>=$1::timestamptz AND r.ended_at<$2::timestamptz AND ($3='ALL' OR COALESCE(c.traffic_group,'UNCLASSIFIED')=$3)) "+
 "SELECT count(*)::text AS recorded,count(*) FILTER(WHERE decision IS NULL)::text AS pending,count(*) FILTER(WHERE decision='APPROVE' AND void_id IS NULL)::text AS approved,count(*) FILTER(WHERE decision='REJECT')::text AS rejected,count(*) FILTER(WHERE void_id IS NOT NULL)::text AS voided,count(DISTINCT (tenant_id,order_id)) FILTER(WHERE decision='APPROVE' AND void_id IS NULL)::text AS orders,COALESCE(sum(duration_ms) FILTER(WHERE decision='APPROVE' AND void_id IS NULL),0)::text AS duration,COALESCE(sum(cost_micro) FILTER(WHERE decision='APPROVE' AND void_id IS NULL),0)::text AS cost FROM chosen",[window.window_start,window.window_end,group])).rows[0]!;
 const count=(s:string)=>{const n=BigInt(s);requireThat(n>=0n&&n<=2147483647n,'METRICS_RANGE_EXCEEDED','记录数量过大，请缩小窗口',503);return Number(n);};
 for(const s of [data.duration,data.cost])requireThat(/^[0-9]{1,19}$/.test(s)&&BigInt(s)<=9999999999999999999n,'METRICS_RANGE_EXCEEDED','工时或成本总计超出展示容量',503);
 return{...window,traffic_group:group as DTO<'SupportLaborSummary'>['traffic_group'],currency:'CNY_MICRO',coverage:'RECORDED_SUPPORT_LABOR_SUBSET_NOT_COMPLETE',recorded_entries:count(data.recorded),pending_entries:count(data.pending),approved_entries:count(data.approved),rejected_entries:count(data.rejected),voided_entries:count(data.voided),approved_orders:count(data.orders),approved_duration_ms:data.duration,approved_cost_micro:data.cost,complete_cost_micro:null,automatic_success_ratio:null};
}
