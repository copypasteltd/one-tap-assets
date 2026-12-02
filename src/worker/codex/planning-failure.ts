import type {Db} from '../../api/db/pool.js';
import {id,hash} from '../../api/lib/crypto.js';
import type {StageLease} from '../queue/leases.js';
export const PLANNING_OUTPUT_ERRORS=['CODEX_OUTPUT_MISSING','CODEX_OUTPUT_INVALID'] as const;
export async function recordPlanningOutputFailure(db:Db,lease:StageLease,runId:string,instanceId:string,code:typeof PLANNING_OUTPUT_ERRORS[number],diagnostic:unknown):Promise<void>{
 if(lease.scope_type!=='PLAN'||lease.stage_name!=='PLAN')return;
 if(!(await db.query("SELECT r.id FROM agent_runs r JOIN plan_versions p ON p.tenant_id=r.tenant_id AND p.id=$3 WHERE r.tenant_id=$1 AND r.id=$2 AND r.state='FAILED' AND p.private->>'platform_fallback_policy' IN ('YPCC-PLATFORM-PHOTO-TEXT-FALLBACK-1','YPCC-PLATFORM-SILENT-GENERATED-TEXT-FALLBACK-1')",[lease.tenant_id,runId,lease.scope_id])).rowCount)return;
 await db.query('INSERT INTO planning_output_failures(id,tenant_id,plan_id,stage_run_id,run_id,instance_id,input_hash,reason_code,diagnostic_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(tenant_id,run_id) DO NOTHING',[id('planfailure'),lease.tenant_id,lease.scope_id,lease.id,runId,instanceId,lease.input_hash,code,hash(diagnostic)]);
}
