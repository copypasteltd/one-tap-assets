import type pg from 'pg';
import type {Db} from '../../api/db/pool.js';
import type {Config} from '../../api/config.js';
import type {DTO} from '../../shared/contracts/types.js';
import type {StageCommit} from '../runtime.js';
import {id,hash} from '../../api/lib/crypto.js';
import {requireThat} from '../../api/lib/errors.js';
import {validate} from '../../api/lib/validation.js';
import {assertLease,type StageLease} from '../queue/leases.js';
import {validatePlanningResult} from '../tool-gateway/content-tools.js';
import {fallbackPlanRow,fallbackSourceEvidence} from './planning-fallback-evidence.js';
import {isPlatformPlanPolicy,platformPlanNotice,PLATFORM_PLAN_REASON,type PlatformPlanPolicy} from './planning-fallback-policy.js';
import {creativePlanHash} from '../compiler/plan.js';
import {checkAdmission} from './admission.js';
export interface PlanningProvenance{version:PlatformPlanPolicy;fallback_id:string;evidence_hash:string;failed_run_id:string;plan_id:string;plan_hash:string}
export async function platformFallbackCommit(pool:pg.Pool,cfg:Config,lease:StageLease):Promise<StageCommit>{
 const first=await fallbackPlanRow(pool,lease.tenant_id,lease.scope_id);requireThat(first.state==='PLANNING','PLAN_FALLBACK_STATE_INVALID','原计划已结束，不能另建回退',409);
 requireThat(cfg.codex.enabled,'CODEX_NOT_CONFIGURED','内容规划已暂停，不能开始平台回退',503);checkAdmission(cfg,first.private.runtime_admission);
 const prepared=await fallbackSourceEvidence(pool,cfg,first);await validatePlanningResult(pool,lease.tenant_id,lease.scope_id,prepared.creative);const expected=hash(prepared.evidence);
 return async db=>{
  await assertLease(db,lease);const row=await fallbackPlanRow(db,lease.tenant_id,lease.scope_id);requireThat(row.state==='PLANNING'&&row.private.plan_input_hash===lease.input_hash,'PLAN_FALLBACK_STATE_INVALID','原回退计划状态或输入已改变',409);
  requireThat(cfg.codex.enabled,'CODEX_NOT_CONFIGURED','内容规划已暂停，不能封存平台回退',503);checkAdmission(cfg,row.private.runtime_admission);
  const current=await fallbackSourceEvidence(db,cfg,row,prepared.failure.id);requireThat(hash(current.evidence)===expected,'PLAN_FALLBACK_SOURCE_CHANGED','提交前原回退来源发生变化',503);await validatePlanningResult(db,lease.tenant_id,lease.scope_id,current.creative);await assertLease(db,lease);
  const fallbackId=id('planfallback'),planHash=creativePlanHash(current.creative),data:DTO<'Plan'>={...row.data,state:'READY',plan_hash:planHash,summary:platformPlanNotice(current.evidence.version)+' '+current.creative.title+'。'+current.creative.copy,reason_codes:[PLATFORM_PLAN_REASON]};validate('Plan',data,true);
  await db.query('INSERT INTO platform_plan_fallbacks(id,tenant_id,owner_id,plan_id,stage_run_id,failure_id,run_id,input_hash,plan_hash,policy_version,evidence_hash,evidence) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[fallbackId,row.tenant_id,row.owner_id,row.id,lease.id,current.failure.id,current.failure.run_id,lease.input_hash,planHash,current.evidence.version,expected,JSON.stringify(current.evidence)]);
  const changed=await db.query("UPDATE plan_versions SET state='READY',plan_hash=$3,data=$4,private=private||jsonb_build_object('creative',$5::jsonb,'platform_fallback_id',$6::text,'platform_fallback_hash',$7::text),updated_at=now() WHERE tenant_id=$1 AND id=$2 AND state='PLANNING' AND NOT(private ? 'content_run_id')",[row.tenant_id,row.id,planHash,JSON.stringify(data),JSON.stringify(current.creative),fallbackId,expected]);requireThat(changed.rowCount===1,'PLAN_FALLBACK_STATE_INVALID','原计划未能原子封存回退，不重复生成',409);
 };
}
export async function verifyPlatformPlanProvenance(db:Db,cfg:Config,tenant:string,planId:string):Promise<PlanningProvenance|null>{
 const fallback=(await db.query<any>('SELECT * FROM platform_plan_fallbacks WHERE tenant_id=$1 AND plan_id=$2',[tenant,planId])).rows[0],row=await fallbackPlanRow(db,tenant,planId);
 if(!fallback){requireThat(!row.private.platform_fallback_id&&!row.private.platform_fallback_hash&&!row.data.reason_codes?.includes(PLATFORM_PLAN_REASON),'PLAN_FALLBACK_PROVENANCE_INVALID','缺少原平台回退凭证',503);return null;}
 requireThat(row.state==='READY'&&row.data.state==='READY'&&!row.private.content_run_id&&isPlatformPlanPolicy(fallback.policy_version)&&row.private.platform_fallback_policy===fallback.policy_version&&row.private.platform_fallback_id===fallback.id&&row.private.platform_fallback_hash===fallback.evidence_hash&&row.data.plan_hash===fallback.plan_hash&&creativePlanHash(row.private.creative)===fallback.plan_hash&&hash(fallback.evidence)===fallback.evidence_hash&&fallback.owner_id===row.owner_id&&row.data.reason_codes.includes(PLATFORM_PLAN_REASON)&&row.data.summary.startsWith(platformPlanNotice(fallback.policy_version)),'PLAN_FALLBACK_PROVENANCE_INVALID','原规则回退计划/披露或凭证不一致',503);
 const original=await fallbackSourceEvidence(db,cfg,row,fallback.failure_id);requireThat(hash(original.evidence)===fallback.evidence_hash&&creativePlanHash(original.creative)===fallback.plan_hash,'PLAN_FALLBACK_PROVENANCE_INVALID','原平台回退来源不能复验',503);
 return{version:fallback.policy_version,fallback_id:fallback.id,evidence_hash:fallback.evidence_hash,failed_run_id:fallback.run_id,plan_id:row.id,plan_hash:fallback.plan_hash};
}
