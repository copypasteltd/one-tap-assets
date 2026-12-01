import type {Db} from '../../api/db/pool.js';
import {requireThat} from '../../api/lib/errors.js';
import type {ExecutionContext} from '../compiler/order-context.js';
import {readEarlyQcSource} from './early-qc.js';
import {readEarlyReferenceSource} from './early-reference.js';
/** Dispatch on the observed original stage, never a caller-selected authority kind. */
export async function readEarlyRepairSource(db:Db,c:ExecutionContext,stageId:string,digest?:string){
 const row=(await db.query<{stage_name:string}>(`SELECT stage_name FROM stage_runs WHERE tenant_id=$1 AND id=$2
  AND scope_type='ORDER' AND scope_id=$3 AND input_hash=$4 AND attempt=1 AND state='FAILED'`,[c.tenantId,stageId,c.orderId,c.snapshotHash])).rows[0];
 requireThat(row,'EARLY_REPAIR_SOURCE_INVALID','早期修复缺少原失败阶段',409);
 if(row.stage_name==='QC')return readEarlyQcSource(db,c,stageId,digest);
 requireThat(row.stage_name==='PRODUCTION','EARLY_REPAIR_SOURCE_INVALID','该阶段不支持早期修复',409);
 return readEarlyReferenceSource(db,c,stageId,digest);
}
