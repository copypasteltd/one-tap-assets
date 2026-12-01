/** Fixed SQL projections only; the sole content extraction is whitelisted
 * frozen shot IDs/frame numbers. Never select request/response/private bodies. */
import type {TraceSource} from './order-trace-values.js';
export const TRACE_SCOPE_SQL="WITH chosen AS (SELECT o.id,o.tenant_id,o.owner_id,o.quote_id,q.plan_id FROM orders o JOIN quotes q ON q.tenant_id=o.tenant_id AND q.id=o.quote_id AND q.owner_id=o.owner_id WHERE o.tenant_id=$1 AND o.id=$2), revisions AS (SELECT r.id FROM revision_requests r JOIN chosen o ON r.tenant_id=o.tenant_id AND r.order_id=o.id AND r.owner_id=o.owner_id), stages AS (SELECT s.id,s.scope_type,s.scope_id FROM stage_runs s JOIN chosen o ON s.tenant_id=o.tenant_id WHERE (s.scope_type='ORDER' AND s.scope_id=o.id) OR (s.scope_type='PLAN' AND s.scope_id=o.plan_id) OR (s.scope_type='REVISION' AND s.scope_id IN(SELECT id FROM revisions))), instances AS (SELECT i.id FROM agent_instances i JOIN chosen o ON i.tenant_id=o.tenant_id WHERE i.order_id=o.id OR (i.order_id IS NULL AND (i.preview_session_id=o.plan_id OR i.preview_session_id IN(SELECT id FROM revisions)))), runs AS (SELECT r.id FROM agent_runs r JOIN instances i ON i.id=r.instance_id WHERE r.tenant_id=$1) ";
interface TraceDescriptor{source:TraceSource;from:string;at?:string;updated?:string;state?:string;phase?:string;parent?:string;parentSource?:string;amount?:string;unit?:'FEN'|'MICRO';attempt?:string;shotId?:string;startFrame?:string;endFrame?:string;basis?:'RECORD_CREATED'|'INHERITED_PARENT'|'AUDIT_OCCURRED';audit?:boolean}
export const TRACE_DESCRIPTORS:readonly TraceDescriptor[]=[
{
  "source": "SNAPSHOT_SHOT",
  "from": "execution_snapshots p JOIN chosen o ON p.order_id=o.id AND p.tenant_id=o.tenant_id CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.data#>'{timeline,shots}')='array' THEN CASE WHEN jsonb_array_length(p.data#>'{timeline,shots}')<=100 THEN p.data#>'{timeline,shots}' ELSE '[]'::jsonb END ELSE '[]'::jsonb END) WITH ORDINALITY AS j(shot,n) CROSS JOIN LATERAL (SELECT p.id||'_shot_'||j.n::text AS id,p.created_at,j.shot->>'shot_id' AS shot_id,CASE WHEN j.shot->>'start_frame' ~ '^[0-9]{1,7}$' THEN (j.shot->>'start_frame')::int END AS start_frame,CASE WHEN j.shot->>'end_frame' ~ '^[0-9]{1,7}$' THEN (j.shot->>'end_frame')::int END AS end_frame,p.id AS snapshot_id) r",
  "state": "'RECORDED'",
  "parent": "r.snapshot_id",
  "parentSource": "SNAPSHOT",
  "basis": "INHERITED_PARENT",
  "shotId": "r.shot_id",
  "startFrame": "r.start_frame",
  "endFrame": "r.end_frame"
},
  {
    "source": "ORDER",
    "from": "orders r JOIN chosen o ON r.id=o.id AND r.tenant_id=o.tenant_id",
    "state": "r.fulfillment_state",
    "phase": "'ORDER'",
    "amount": "r.amount_fen",
    "unit": "FEN",
    "updated": "r.updated_at"
  },
  {
    "source": "PLAN",
    "from": "plan_versions r JOIN chosen o ON r.id=o.plan_id AND r.tenant_id=o.tenant_id AND r.owner_id=o.owner_id",
    "state": "r.state",
    "phase": "'PLAN'",
    "updated": "r.updated_at"
  },
  {
    "source": "QUOTE",
    "from": "quotes r JOIN chosen o ON r.id=o.quote_id AND r.tenant_id=o.tenant_id",
    "state": "r.state",
    "parent": "r.plan_id",
    "parentSource": "PLAN",
    "amount": "r.amount_fen",
    "unit": "FEN"
  },
  {
    "source": "SNAPSHOT",
    "from": "execution_snapshots r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id",
    "state": "'RECORDED'",
    "parent": "r.order_id",
    "parentSource": "ORDER"
  },
  {
    "source": "SHOT",
    "from": "shot_plans r JOIN chosen o ON r.plan_id=o.plan_id AND r.tenant_id=o.tenant_id JOIN plan_versions p ON p.id=o.plan_id AND p.tenant_id=o.tenant_id",
    "at": "p.created_at",
    "state": "'RECORDED'",
    "parent": "r.plan_id",
    "parentSource": "PLAN",
    "basis": "INHERITED_PARENT"
  },
  {
    "source": "SCENE",
    "from": "scene_locks r JOIN chosen o ON r.plan_id=o.plan_id AND r.tenant_id=o.tenant_id JOIN plan_versions p ON p.id=o.plan_id AND p.tenant_id=o.tenant_id",
    "at": "p.created_at",
    "state": "'RECORDED'",
    "parent": "r.plan_id",
    "parentSource": "PLAN",
    "basis": "INHERITED_PARENT"
  },
  {
    "source": "REFERENCE",
    "from": "reference_frame_sets r JOIN chosen o ON r.plan_id=o.plan_id AND r.tenant_id=o.tenant_id JOIN plan_versions p ON p.id=o.plan_id AND p.tenant_id=o.tenant_id",
    "at": "p.created_at",
    "state": "r.quality_decision",
    "parent": "r.plan_id",
    "parentSource": "PLAN",
    "basis": "INHERITED_PARENT"
  },
  {
    "source": "JOB",
    "from": "render_jobs r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id AND r.owner_id=o.owner_id",
    "state": "r.state",
    "updated": "r.updated_at",
    "parent": "r.execution_snapshot_id",
    "parentSource": "SNAPSHOT"
  },
  {
    "source": "REVISION",
    "from": "revision_requests r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id AND r.owner_id=o.owner_id",
    "state": "r.state",
    "phase": "r.kind",
    "updated": "r.updated_at",
    "parent": "r.order_id",
    "parentSource": "ORDER"
  },
  {
    "source": "STAGE",
    "from": "stage_runs r JOIN stages s ON r.id=s.id AND r.tenant_id=$1",
    "state": "r.state",
    "phase": "r.stage_name",
    "updated": "r.updated_at",
    "attempt": "r.attempt",
    "parent": "r.scope_id",
    "parentSource": "CASE r.scope_type WHEN 'PLAN' THEN 'PLAN' WHEN 'REVISION' THEN 'REVISION' ELSE 'ORDER' END"
  },
  {
    "source": "PROVIDER",
    "from": "provider_submissions r JOIN stages s ON s.id=r.stage_run_id AND r.tenant_id=$1 WHERE (r.order_id IS NULL OR r.order_id=$2) AND r.sample_id IS NULL",
    "state": "r.state",
    "phase": "r.generation_kind",
    "shotId": "(SELECT j.shot->>'shot_id' FROM execution_snapshots snap CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(snap.data#>'{timeline,shots}')='array' THEN snap.data#>'{timeline,shots}' ELSE '[]'::jsonb END) AS j(shot) WHERE snap.tenant_id=$1 AND snap.order_id=$2 AND (r.operation_key='video:'||(j.shot->>'shot_id') OR r.operation_key='reference:'||(j.shot->>'shot_id')) LIMIT 1)",
    "updated": "r.updated_at",
    "parent": "r.stage_run_id",
    "parentSource": "STAGE"
  },
  {
    "source": "RESERVATION",
    "from": "budget_reservations r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id",
    "state": "r.state",
    "phase": "r.purpose",
    "amount": "r.amount_micro",
    "unit": "MICRO",
    "parent": "r.submission_id",
    "parentSource": "PROVIDER"
  },
  {
    "source": "REVISION_BUDGET",
    "from": "revision_budgets r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id AND r.owner_id=o.owner_id",
    "state": "'RECORDED'",
    "amount": "r.ceiling_micro",
    "unit": "MICRO",
    "parent": "r.order_id",
    "parentSource": "ORDER"
  },
  {
    "source": "REVISION_RESERVATION",
    "from": "revision_cost_reservations r JOIN revisions v ON r.revision_id=v.id AND r.tenant_id=$1",
    "state": "r.state",
    "amount": "r.amount_micro",
    "unit": "MICRO",
    "parent": "r.revision_id",
    "parentSource": "REVISION"
  },
  {
    "source": "INFERENCE",
    "from": "inference_requests r JOIN runs a ON a.id=r.run_id AND r.tenant_id=$1 JOIN stages s ON s.id=r.stage_run_id WHERE (s.scope_type='ORDER' AND r.scope_type='ORDER' AND r.scope_id=$2) OR (s.scope_type='REVISION' AND r.scope_type='REVISION' AND r.scope_id=s.scope_id) OR (s.scope_type='PLAN' AND r.scope_type='PLATFORM' AND r.scope_id=s.scope_id)",
    "state": "r.state",
    "updated": "r.updated_at",
    "amount": "r.reserved_micro",
    "unit": "MICRO",
    "parent": "r.run_id",
    "parentSource": "RUN"
  },
  {
    "source": "INSTANCE",
    "from": "agent_instances r JOIN instances a ON a.id=r.id AND r.tenant_id=$1",
    "state": "r.state",
    "updated": "r.updated_at",
    "parent": "COALESCE(r.order_id,r.preview_session_id)",
    "parentSource": "CASE WHEN r.order_id IS NOT NULL THEN 'ORDER' WHEN r.preview_session_id IN(SELECT id FROM revisions) THEN 'REVISION' ELSE 'PLAN' END"
  },
  {
    "source": "RUN",
    "from": "agent_runs r JOIN runs a ON a.id=r.id AND r.tenant_id=$1",
    "state": "r.state",
    "phase": "r.role",
    "updated": "r.updated_at",
    "amount": "r.spent_micro",
    "unit": "MICRO",
    "parent": "r.instance_id",
    "parentSource": "INSTANCE"
  },
  {
    "source": "TOOL",
    "from": "agent_tool_intents r JOIN runs a ON a.id=r.run_id AND r.tenant_id=$1 WHERE r.order_id IS NULL OR r.order_id=$2",
    "state": "r.state",
    "updated": "r.updated_at",
    "parent": "r.run_id",
    "parentSource": "RUN"
  },
  {
    "source": "MEDIA",
    "from": "media_operations r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id JOIN stages s ON s.id=r.stage_run_id",
    "state": "r.state",
    "phase": "r.phase",
    "updated": "r.updated_at",
    "parent": "r.stage_run_id",
    "parentSource": "STAGE"
  },
  {
    "source": "ARTIFACT",
    "from": "artifacts r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id JOIN stages s ON s.id=r.stage_run_id",
    "state": "'RECORDED'",
    "parent": "r.media_operation_id",
    "parentSource": "MEDIA"
  },
  {
    "source": "QC",
    "from": "qc_decisions r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id",
    "state": "r.decision",
    "parent": "r.artifact_id",
    "parentSource": "ARTIFACT"
  },
  {
    "source": "REVIEW_PACKET",
    "from": "review_packets r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id",
    "state": "r.state",
    "parent": "r.order_id",
    "parentSource": "ORDER"
  },
  {
    "source": "REVIEW_REPORT",
    "from": "review_reports r JOIN review_packets p ON p.tenant_id=r.tenant_id AND p.id=r.packet_id JOIN chosen o ON p.order_id=o.id AND p.tenant_id=o.tenant_id",
    "state": "r.verdict",
    "phase": "r.role",
    "parent": "r.packet_id",
    "parentSource": "REVIEW_PACKET"
  },
  {
    "source": "MANIFEST",
    "from": "delivery_manifests r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id AND r.owner_id=o.owner_id",
    "at": "r.delivered_at",
    "state": "'DELIVERED'",
    "parent": "r.order_id",
    "parentSource": "ORDER",
    "attempt": "r.revision"
  },
  {
    "source": "PAYMENT",
    "from": "payments r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id",
    "state": "r.state",
    "updated": "r.updated_at",
    "amount": "r.amount_fen",
    "unit": "FEN",
    "parent": "r.order_id",
    "parentSource": "ORDER"
  },
  {
    "source": "PAYMENT_EVENT",
    "from": "payment_events r JOIN payments p ON p.id=r.payment_id JOIN chosen o ON p.order_id=o.id AND p.tenant_id=o.tenant_id",
    "at": "r.verified_at",
    "state": "'VERIFIED'",
    "parent": "r.payment_id",
    "parentSource": "PAYMENT"
  },
  {
    "source": "REFUND",
    "from": "refunds r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id",
    "state": "r.state",
    "updated": "r.updated_at",
    "amount": "r.amount_fen",
    "unit": "FEN",
    "parent": "r.payment_id",
    "parentSource": "PAYMENT"
  },
  {
    "source": "LEDGER",
    "from": "ledger_entries r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id",
    "state": "'RECORDED'",
    "phase": "r.entry_type",
    "amount": "r.amount_fen",
    "unit": "FEN",
    "parent": "r.order_id",
    "parentSource": "ORDER"
  },
  {
    "source": "REPAIR",
    "from": "repair_cost_authorizations r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id",
    "state": "'RECORDED'",
    "amount": "r.ceiling_micro",
    "unit": "MICRO",
    "parent": "r.job_id",
    "parentSource": "JOB"
  },
  {
    "source": "STORAGE_WRITE",
    "from": "private_object_writes r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id AND r.owner_id=o.owner_id",
    "state": "r.state",
    "phase": "r.kind",
    "updated": "r.updated_at",
    "parent": "r.run_id",
    "parentSource": "RUN"
  },
  {
    "source": "ERASURE",
    "from": "object_erasure_receipts r JOIN private_object_writes w ON w.id=r.object_id AND w.tenant_id=r.tenant_id JOIN chosen o ON w.order_id=o.id AND w.tenant_id=o.tenant_id AND w.owner_id=o.owner_id",
    "state": "r.state",
    "parent": "r.object_id",
    "parentSource": "STORAGE_WRITE"
  },
  {
    "source": "CLEANUP",
    "from": "cleanup_receipts r JOIN instances a ON a.id=r.instance_id AND r.tenant_id=$1",
    "at": "r.verified_at",
    "state": "r.state",
    "parent": "r.instance_id",
    "parentSource": "INSTANCE"
  },
  {
    "source": "SUPPORT",
    "from": "support_tickets r JOIN chosen o ON r.order_id=o.id AND r.tenant_id=o.tenant_id AND r.owner_id=o.owner_id",
    "state": "r.state",
    "updated": "r.updated_at",
    "parent": "r.order_id",
    "parentSource": "ORDER"
  },
  {
    "source": "AUDIT",
    "from": "audit_events r JOIN chosen o ON (r.tenant_id=o.tenant_id OR r.tenant_id IS NULL) AND r.target=o.id WHERE r.action<>'ORDER_TRACE_READ'",
    "at": "r.occurred_at",
    "state": "'RECORDED'",
    "basis": "AUDIT_OCCURRED",
    "audit": true
  },
  {
    "source": "OUTBOX",
    "from": "outbox_events r JOIN chosen o ON r.tenant_id=o.tenant_id WHERE r.aggregate_id=o.id OR r.aggregate_id IN(SELECT id FROM revisions) OR r.aggregate_id IN(SELECT id FROM instances) OR r.aggregate_id IN(SELECT id FROM stages) OR r.aggregate_id IN(SELECT p.id FROM payments p WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id) OR r.aggregate_id IN(SELECT p.id FROM refunds p WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id) OR r.aggregate_id IN(SELECT p.id FROM provider_submissions p JOIN stages s ON s.id=p.stage_run_id WHERE p.tenant_id=o.tenant_id)",
    "state": "CASE WHEN r.delivered_at IS NOT NULL THEN 'DELIVERED' ELSE 'PENDING' END",
    "updated": "r.delivered_at",
    "parent": "r.aggregate_id",
    "parentSource": "AGGREGATE"
  }
];

function recordSql(d:TraceDescriptor):string{
 const at=d.at??'r.created_at',source=d.source,key="'"+source+".'||encode(sha256(convert_to(r.id,'UTF8')),'hex')";
 const parentSource=d.parentSource?.startsWith('CASE ')?d.parentSource:"'"+(d.parentSource??'ORDER')+"'";
 return ["(SELECT * FROM(SELECT '"+source+"'::text AS source,r.id AS record_id,"+key+' AS key,'+at+' AS position_at,',
  "to_char("+at+" AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS at,",
  (d.updated?"to_char("+d.updated+" AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')":'NULL::text')+' AS updated_at,',
  "'"+(d.basis??'RECORD_CREATED')+"'::text AS time_basis,"+(d.state??'NULL::text')+' AS state,'+(d.phase??'NULL::text')+' AS phase,',
  (d.parent??'$2::text')+' AS parent_id,'+parentSource+' AS parent_source,'+(d.attempt??'NULL::int')+' AS attempt,',
  (d.amount?'('+d.amount+')::text':'NULL::text')+" AS amount,'"+(d.unit??'NONE')+"'::text AS amount_unit,",
  (d.audit?'r.trace_id':'NULL::text')+' AS audit_trace,'+(d.audit?'r.action':'NULL::text')+' AS audit_action,'+(d.shotId??'NULL::text')+' AS shot_id,'+(d.startFrame??'NULL::int')+' AS start_frame,'+(d.endFrame??'NULL::int')+' AS end_frame FROM '+d.from,
  ') projection WHERE position_at<=$3::timestamptz AND ($4::timestamptz IS NULL OR (position_at,key)<($4::timestamptz,$5::text)) ORDER BY position_at DESC,key DESC LIMIT $6)'].join('\n');
}
export const ORDER_TRACE_SQL=TRACE_SCOPE_SQL+'SELECT * FROM('+TRACE_DESCRIPTORS.map(recordSql).join(' UNION ALL ')+') all_records ORDER BY position_at DESC,key DESC LIMIT $6';
