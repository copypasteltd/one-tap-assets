import type {Db} from '../../api/db/pool.js';
import type {FrozenContract} from './snapshot.js';
import {frozenSceneReferences} from './scene-reference-lock.js';
import {hash,id} from '../../api/lib/crypto.js';
import {requireThat} from '../../api/lib/errors.js';
export async function sealSceneReferences(db:Db,tenantId:string,planId:string,quoteId:string,c:FrozenContract):Promise<void>{
 const lock=frozenSceneReferences(c);if(!lock)return;
 await db.query('INSERT INTO scene_locks(id,tenant_id,plan_id,quote_id,hash,data) VALUES($1,$2,$3,$4,$5,$6)',[id('scene'),tenantId,planId,quoteId,lock.content_hash,JSON.stringify(lock)]);
}
export async function verifySceneReferences(db:Db,tenantId:string,quoteId:string,c:FrozenContract):Promise<void>{
 const rows=(await db.query<{hash:string;data:unknown;plan_id:string;quote_plan_id:string;quote_plan_hash:string;quote_lock:unknown}>("SELECT s.hash,s.data,s.plan_id,q.plan_id AS quote_plan_id,q.plan_hash AS quote_plan_hash,q.private->'contract'->'scene_reference_lock' AS quote_lock FROM scene_locks s JOIN quotes q ON q.tenant_id=s.tenant_id AND q.id=s.quote_id WHERE s.tenant_id=$1 AND s.quote_id=$2",[tenantId,quoteId])).rows,lock=frozenSceneReferences(c);
 requireThat(lock?rows.length===1&&rows[0]!.plan_id===rows[0]!.quote_plan_id&&rows[0]!.quote_plan_hash===lock.plan_hash&&rows[0]!.hash===lock.content_hash&&hash(rows[0]!.data)===hash(lock)&&hash(rows[0]!.quote_lock)===hash(lock):rows.length===0,'SCENE_REFERENCE_BINDING_INVALID','原报价的场景参考锁缺失、变化或被移除',503);
}
