import type {Db} from '../../api/db/pool.js';
import {createHash} from 'node:crypto';
import {hash} from '../../api/lib/crypto.js';
import {requireThat} from '../../api/lib/errors.js';
/** Fixed allowlist. Full-row hashes include private financial bindings without returning them. */
export const FINANCIAL_TABLES=['schema_migrations','orders','payments','payment_events','refunds','ledger_entries',
 'budget_reservations','platform_cost_accounts','platform_budget_reservations','revision_budgets','revision_cost_reservations','agent_cost_reservations',
 'repair_cost_authorizations','resource_licenses','provider_model_versions',
 'provider_submissions','inference_requests','execution_snapshots','render_jobs','stage_runs','agent_runs','agent_instances','agent_capabilities',
 'agent_tool_intents','outbox_events','delivery_manifests','revision_requests','private_object_writes','privacy_replay_receipts','privacy_journal_receipts','privacy_redactions','deletion_markers','privacy_deletions'] as const;
const checks:[string,string][]=[
 ['ORDER_PAYMENT_MISSING',`SELECT o.id FROM orders o WHERE NOT EXISTS(SELECT 1 FROM payments p WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id)`],
 ['PAYMENT_UNRESOLVED',`SELECT id FROM payments WHERE state NOT IN ('CONFIRMED','CANCELLED','FAILED')`],
 ['PAYMENT_BINDING_MISMATCH',`SELECT p.id FROM payments p JOIN orders o ON o.tenant_id=p.tenant_id AND o.id=p.order_id
  WHERE p.provider<>o.channel OR p.amount_fen<>o.amount_fen OR p.state<>o.payment_state OR p.merchant_id='' OR p.intent_key<>'payment:'||o.id
   OR (p.state='CONFIRMED' AND (p.provider_order_id IS NULL OR p.provider_order_id=''))`],
 ['PAYMENT_EVENT_MISSING',`SELECT p.id FROM payments p WHERE p.state='CONFIRMED' AND NOT EXISTS(SELECT 1 FROM payment_events e
  WHERE e.payment_id=p.id AND e.provider=p.provider AND e.merchant_id=p.merchant_id AND e.raw_hash ~ '^[a-f0-9]{64}$')`],
 ['PAYMENT_LEDGER_MISMATCH',`SELECT p.id FROM payments p WHERE
  (SELECT count(*) FROM ledger_entries l WHERE l.tenant_id=p.tenant_id AND l.order_id=p.order_id AND l.entry_type='PAYMENT')<>CASE WHEN p.state='CONFIRMED' THEN 1 ELSE 0 END
  OR (p.state='CONFIRMED' AND NOT EXISTS(SELECT 1 FROM ledger_entries l WHERE l.tenant_id=p.tenant_id AND l.order_id=p.order_id
    AND l.event_key='paid:'||p.id AND l.entry_type='PAYMENT' AND l.amount_fen=p.amount_fen AND l.currency='CNY'))`],
 ['REFUND_UNRESOLVED',`SELECT id FROM refunds WHERE state NOT IN ('REFUNDED','FAILED')`],
 ['REFUND_BINDING_MISMATCH',`SELECT r.id FROM refunds r JOIN payments p ON p.tenant_id=r.tenant_id AND p.id=r.payment_id
  WHERE r.order_id<>p.order_id OR r.provider<>p.provider OR r.merchant_id<>p.merchant_id OR p.state<>'CONFIRMED'
    OR r.amount_fen>p.amount_fen OR r.refund_intent_key<>'refund:'||r.order_id`],
 ['REFUND_LEDGER_MISMATCH',`SELECT r.id FROM refunds r WHERE
  (SELECT count(*) FROM ledger_entries l WHERE l.tenant_id=r.tenant_id AND l.order_id=r.order_id AND l.entry_type='REFUND')<>CASE WHEN r.state='REFUNDED' THEN 1 ELSE 0 END
  OR(r.state='REFUNDED' AND NOT EXISTS(SELECT 1 FROM ledger_entries l WHERE l.tenant_id=r.tenant_id AND l.order_id=r.order_id
   AND l.event_key='refunded:'||r.id AND l.entry_type='REFUND' AND l.amount_fen=r.amount_fen AND l.currency='CNY'))`],
 ['LEDGER_ORIGINAL_MISSING',`SELECT l.id FROM ledger_entries l WHERE l.currency<>'CNY' OR
  (l.entry_type='PAYMENT' AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.tenant_id=l.tenant_id AND p.order_id=l.order_id AND p.state='CONFIRMED' AND l.event_key='paid:'||p.id AND l.amount_fen=p.amount_fen)) OR
  (l.entry_type='REFUND' AND NOT EXISTS(SELECT 1 FROM refunds r WHERE r.tenant_id=l.tenant_id AND r.order_id=l.order_id AND r.state='REFUNDED' AND l.event_key='refunded:'||r.id AND l.amount_fen=r.amount_fen))`],
 ['ORDER_COST_BALANCE_MISMATCH',`SELECT o.id FROM orders o WHERE o.spent_micro<>(SELECT COALESCE(sum(b.settled_micro) FILTER(WHERE b.state='SETTLED'),0) FROM budget_reservations b WHERE b.tenant_id=o.tenant_id AND b.order_id=o.id)
  OR o.reserved_micro<>(SELECT COALESCE(sum(b.amount_micro) FILTER(WHERE b.state IN ('RESERVED','UNKNOWN')),0) FROM budget_reservations b WHERE b.tenant_id=o.tenant_id AND b.order_id=o.id)`],
 ['PLATFORM_COST_BALANCE_MISMATCH',`SELECT a.id FROM platform_cost_accounts a WHERE a.spent_micro<>(SELECT COALESCE(sum(b.settled_micro) FILTER(WHERE b.state='SETTLED'),0) FROM platform_budget_reservations b WHERE b.tenant_id=a.tenant_id AND b.account_id=a.id)
  OR a.reserved_micro<>(SELECT COALESCE(sum(b.amount_micro) FILTER(WHERE b.state IN ('RESERVED','UNKNOWN')),0) FROM platform_budget_reservations b WHERE b.tenant_id=a.tenant_id AND b.account_id=a.id)`],
 ['REVISION_COST_BALANCE_MISMATCH',`SELECT a.id FROM revision_budgets a WHERE a.spent_micro<>(SELECT COALESCE(sum(b.settled_micro) FILTER(WHERE b.state='SETTLED'),0) FROM revision_cost_reservations b WHERE b.tenant_id=a.tenant_id AND b.budget_id=a.id)
  OR a.reserved_micro<>(SELECT COALESCE(sum(b.amount_micro) FILTER(WHERE b.state IN ('RESERVED','UNKNOWN')),0) FROM revision_cost_reservations b WHERE b.tenant_id=a.tenant_id AND b.budget_id=a.id)`],
 ['PROVIDER_OUTCOME_UNRESOLVED',`SELECT p.id FROM provider_submissions p WHERE p.state NOT IN ('SUCCEEDED','FAILED') OR
  (p.private->>'billing_valid' IS DISTINCT FROM 'true' AND NOT EXISTS(SELECT 1 FROM privacy_redactions r WHERE r.tenant_id=p.tenant_id AND r.target_table='provider_submissions' AND r.target_id=p.id))`],
 ['PROVIDER_COST_BINDING_MISMATCH',`SELECT p.id FROM provider_submissions p WHERE NOT EXISTS(
  SELECT 1 FROM budget_reservations b WHERE p.order_id IS NOT NULL AND b.tenant_id=p.tenant_id AND b.order_id=p.order_id AND b.id=p.reservation_id AND b.submission_id=p.id AND b.intent_key=p.intent_key AND b.state IN ('SETTLED','RELEASED'))
  AND NOT EXISTS(SELECT 1 FROM platform_budget_reservations b WHERE p.order_id IS NULL AND b.tenant_id=p.tenant_id AND b.id=p.reservation_id AND b.intent_key=p.intent_key AND b.state IN ('SETTLED','RELEASED'))`],
 ['INFERENCE_OUTCOME_UNRESOLVED',`SELECT id FROM inference_requests WHERE state NOT IN ('SUCCEEDED','FAILED') OR actual_micro IS NULL OR actual_micro<0 OR actual_micro>reserved_micro`],
 ['INFERENCE_COST_BINDING_MISMATCH',`SELECT i.id FROM inference_requests i WHERE NOT EXISTS(SELECT 1 FROM budget_reservations b WHERE i.scope_type='ORDER' AND b.tenant_id=i.tenant_id AND b.order_id=i.scope_id AND b.intent_key=i.intent_key AND b.amount_micro=i.reserved_micro AND b.settled_micro=i.actual_micro AND b.state IN ('SETTLED','RELEASED'))
  AND NOT EXISTS(SELECT 1 FROM platform_budget_reservations b WHERE i.scope_type='PLATFORM' AND b.tenant_id=i.tenant_id AND b.intent_key=i.intent_key AND b.amount_micro=i.reserved_micro AND b.settled_micro=i.actual_micro AND b.state IN ('SETTLED','RELEASED'))
  AND NOT EXISTS(SELECT 1 FROM revision_cost_reservations b WHERE i.scope_type='REVISION' AND b.tenant_id=i.tenant_id AND b.revision_id=i.scope_id AND b.intent_key=i.intent_key AND b.amount_micro=i.reserved_micro AND b.settled_micro=i.actual_micro AND b.state IN ('SETTLED','RELEASED'))`],
 ['AGENT_SPEND_MISMATCH',`SELECT r.id FROM agent_runs r WHERE r.spent_micro<>(SELECT COALESCE(sum(i.actual_micro),0) FROM inference_requests i WHERE i.tenant_id=r.tenant_id AND i.run_id=r.id)`],
 ['ORDER_FULFILLMENT_PENDING',`SELECT id FROM orders WHERE payment_state='CONFIRMED' AND fulfillment_state NOT IN ('DELIVERED','FAILED','CANCELLED','EXPIRED')`],
 ['STOPPED_ORDER_REFUND_MISSING',`SELECT o.id FROM orders o WHERE o.payment_state='CONFIRMED' AND o.fulfillment_state IN ('FAILED','CANCELLED')
  AND NOT EXISTS(SELECT 1 FROM refunds r WHERE r.tenant_id=o.tenant_id AND r.order_id=o.id AND r.state='REFUNDED' AND r.amount_fen=o.amount_fen)`],
 ['DELIVERY_ORIGINAL_MISSING',`SELECT o.id FROM orders o WHERE o.fulfillment_state='DELIVERED' AND(o.payment_state<>'CONFIRMED'
  OR NOT EXISTS(SELECT 1 FROM delivery_manifests m WHERE m.tenant_id=o.tenant_id AND m.order_id=o.id)
  OR NOT EXISTS(SELECT 1 FROM execution_snapshots s WHERE s.tenant_id=o.tenant_id AND s.order_id=o.id))`],
 ['STAGE_PENDING',`SELECT id FROM stage_runs WHERE state NOT IN ('SUCCEEDED','FAILED','CANCELLED')`],
 ['ROLE_PENDING',`SELECT id FROM agent_runs WHERE state NOT IN ('SUCCEEDED','FAILED','CANCELLED')`],
 ['INSTANCE_NOT_RELEASED',`SELECT id FROM agent_instances WHERE state<>'RELEASED'`],
 ['TOOL_OUTCOME_PENDING',`SELECT id FROM agent_tool_intents WHERE state NOT IN ('SUCCEEDED','FAILED','CANCELLED')`],
 ['REVISION_PENDING',`SELECT id FROM revision_requests WHERE state NOT IN ('COMPLETED','FAILED','CANCELLED')`],
 ['OUTBOX_PENDING',`SELECT id FROM outbox_events WHERE delivered_at IS NULL OR lease_expires_at>clock_timestamp()`],
 ['AGENT_LEGACY_COST_UNRESOLVED',`SELECT id FROM agent_cost_reservations WHERE state NOT IN ('SETTLED','RELEASED')`],
 ['ORDER_COST_ORIGINAL_MISSING',`SELECT b.id FROM budget_reservations b WHERE NOT EXISTS(SELECT 1 FROM provider_submissions p WHERE p.tenant_id=b.tenant_id AND p.order_id=b.order_id AND p.id=b.submission_id AND p.reservation_id=b.id AND p.intent_key=b.intent_key)
  AND NOT EXISTS(SELECT 1 FROM inference_requests i WHERE i.tenant_id=b.tenant_id AND i.scope_type='ORDER' AND i.scope_id=b.order_id AND i.intent_key=b.intent_key)
  AND NOT COALESCE((b.rate_snapshot->>'type'='PREPAID_ORDER_ALLOCATION' AND b.intent_key LIKE 'audio-license:'||b.tenant_id||':'||b.order_id||':%' AND b.state='SETTLED'
    AND b.settled_micro=b.amount_micro AND b.rate_snapshot->>'audio_contract_hash' ~ '^[a-f0-9]{64}$'),false)`],
 ['PLATFORM_COST_ORIGINAL_MISSING',`SELECT b.id FROM platform_budget_reservations b WHERE NOT EXISTS(SELECT 1 FROM provider_submissions p WHERE p.tenant_id=b.tenant_id AND p.reservation_id=b.id AND p.intent_key=b.intent_key AND p.order_id IS NULL)
  AND NOT EXISTS(SELECT 1 FROM inference_requests i WHERE i.tenant_id=b.tenant_id AND i.scope_type='PLATFORM' AND i.intent_key=b.intent_key)
  AND NOT COALESCE((b.rate_snapshot->>'type'='PREPAID_PLATFORM_SAMPLE_ALLOCATION' AND b.state='SETTLED' AND b.settled_micro=b.amount_micro),false)`],
 ['REVISION_COST_ORIGINAL_MISSING',`SELECT b.id FROM revision_cost_reservations b WHERE NOT EXISTS(SELECT 1 FROM inference_requests i WHERE i.tenant_id=b.tenant_id AND i.scope_type='REVISION' AND i.scope_id=b.revision_id AND i.intent_key=b.intent_key)`],
 ['WORKER_STILL_ACTIVE',`SELECT id FROM worker_heartbeats WHERE last_seen_at>clock_timestamp()-interval '45 seconds' AND data->>'state' IS DISTINCT FROM 'STOPPED'`],
 ['CAPABILITY_STILL_ACTIVE',`SELECT run_id AS id FROM agent_capabilities WHERE revoked_at IS NULL AND expires_at>clock_timestamp()`],
];
export interface FinancialAudit {version:'YPCC-FINANCIAL-INVENTORY-1';tables:{table:string;rows:number;sha256:string}[];inventory_sha256:string;blockers:{code:string;count:number}[];ready_for_external_verification:boolean;local_account_counts:{PAYMENT:number;REFUND:number;MODEL:number}}
/** Caller owns a transaction; SHARE locks freeze all inspected business rows. */
export async function financialAudit(db:Db):Promise<FinancialAudit>{
 await db.query("SET LOCAL TIME ZONE 'UTC'");
 await db.query(`SET LOCAL lock_timeout='5s'`);
 await db.query('LOCK TABLE '+[...FINANCIAL_TABLES,'worker_heartbeats'].join(',')+' IN SHARE MODE');
 const tables:FinancialAudit['tables']=[];let total=0;
 for(const table of FINANCIAL_TABLES){const key=table==='schema_migrations'?'version':table==='privacy_replay_receipts'||table==='privacy_journal_receipts'?"source_id||':'||sequence::text":'id';
  const rows=(await db.query<{digest:string}>(`SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS digest FROM `+table+' t ORDER BY '+key+' LIMIT 20001')).rows;
  total+=rows.length;requireThat(rows.length<=20000&&total<=200000,'FINANCIAL_INVENTORY_LIMIT','恢复清单超过当前有界核验容量，不能按部分数据完成',503);
  const digest=createHash('sha256');for(const row of rows)digest.update(row.digest+'\n');tables.push({table,rows:rows.length,sha256:digest.digest('hex')});
 }
 const blockers:FinancialAudit['blockers']=[];
 for(const [code,sql] of checks){const count=Number((await db.query<{n:string}>('SELECT count(*) AS n FROM ('+sql+') findings')).rows[0]!.n);
  if(count)blockers.push({code,count});}
 for(const table of ['budget_reservations','platform_budget_reservations','revision_cost_reservations']){
  const rows=(await db.query<{pending:string;invalid:string}>(`SELECT count(*) FILTER(WHERE state IN ('RESERVED','UNKNOWN')) AS pending,
    count(*) FILTER(WHERE state IN ('SETTLED','RELEASED') AND(settled_micro IS NULL OR settled_micro<0 OR settled_micro>amount_micro OR(state='RELEASED' AND settled_micro<>0))) AS invalid FROM `+table)).rows[0]!;
  if(Number(rows.pending))blockers.push({code:table.toUpperCase()+'_UNRESOLVED',count:Number(rows.pending)});
  if(Number(rows.invalid))blockers.push({code:table.toUpperCase()+'_INVALID_SETTLEMENT',count:Number(rows.invalid)});
 }
 const counts=(await db.query<{payment:string;refund:string;model:string}>(`SELECT
  (SELECT count(*) FROM (SELECT DISTINCT provider,merchant_id FROM payments) p) AS payment,
  (SELECT count(*) FROM (SELECT DISTINCT provider,merchant_id FROM refunds) r) AS refund,
  (SELECT count(*) FROM (SELECT DISTINCT COALESCE(private->'wire_contract'->>'provider',data->>'provider','LEGACY_OR_REDACTED'),COALESCE(model_version_id,'LEGACY_OR_REDACTED') FROM provider_submissions UNION
    SELECT 'CODEX',COALESCE(private->'admission'->>'model_version_id','UNRESOLVED') FROM inference_requests) m) AS model`)).rows[0]!;
 return {version:'YPCC-FINANCIAL-INVENTORY-1',tables,inventory_sha256:hash({version:'YPCC-FINANCIAL-INVENTORY-1',tables}),blockers,ready_for_external_verification:blockers.length===0,
  local_account_counts:{PAYMENT:Number(counts.payment),REFUND:Number(counts.refund),MODEL:Number(counts.model)}};
}
