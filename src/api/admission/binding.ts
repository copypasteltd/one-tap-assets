import type {Db} from '../db/pool.js';
import type {Config} from '../config.js';
import {hash} from '../lib/crypto.js';
import {admissionRequire} from './files.js';
import {getVariant} from '../modules/catalog.js';
import {validateInternal} from '../lib/validation.js';
import {bundleForSource} from '../../worker/codex/skills.js';
/** Mutable sale/revision/status fields are deliberately not part of the frozen
 * capability binding; actual pricing, source, private model/rate and Skill bytes are. */
export async function admissionBinding(db:Db,cfg:Config,variantId:string,version:string,lock=true){
 await db.query("SET LOCAL lock_timeout='5s'");
 const row=await getVariant(db,variantId,version,lock);const p=row.private,cc=p.codex_contract as Record<string,unknown>;
 admissionRequire(row.price_fen===row.data.price_fen&&Number.isSafeInteger(row.data.price_fen)&&Number(row.data.price_fen)>0&&p.source.variant_id===row.variant_id&&p.source.version===row.version,'ADMISSION_CONFIGURATION_INCOMPLETE');
 validateInternal('codex-contract',cc);
 admissionRequire(Array.isArray(p.model_version_ids)&&p.model_version_ids.length>0&&p.model_version_ids.length<=20&&new Set(p.model_version_ids).size===p.model_version_ids.length&&p.model_version_ids.every(s=>typeof s==='string'),'ADMISSION_CONFIGURATION_INCOMPLETE');
 const models=(await db.query<{id:string;status:string;provider:string;actual_model:string;version:string;data:unknown;private:unknown}>('SELECT id,status,provider,actual_model,version,data,private FROM provider_model_versions WHERE id=ANY($1) ORDER BY id FOR SHARE',[p.model_version_ids])).rows;
 admissionRequire(models.length===p.model_version_ids.length&&models.every(m=>m.status==='ADMITTED'),'ADMISSION_MODEL_UNAVAILABLE');
 const bundle=await bundleForSource(cfg,p.source,String(cc.skill_bundle_hash));const skills=(await db.query<{state:string;data:unknown;private:unknown}>('SELECT state,data,private FROM skill_bundles WHERE bundle_hash=$1 FOR SHARE',[bundle.sha256])).rows[0];
 admissionRequire(skills?.state==='ADMITTED','ADMISSION_SKILL_UNAVAILABLE');
 const body={version:'YPCC-ADMISSION-BINDING-1',variant_version_id:row.id,source_sha256:hash(p.source),price_fen:row.data.price_fen,configuration_sha256:hash({source:p.source,codex_contract:cc,model_version_ids:[...p.model_version_ids].sort(),budget_micro:p.budget_micro??null,repair_ceiling_micro:p.repair_ceiling_micro??null,resource_versions:p.resource_versions??[],commercial_binding:p.commercial_binding??null}),
  model_versions:models.map(({status,...m})=>({id:m.id,sha256:hash(m)})),skill_bundle_sha256:bundle.sha256,skill_registration_sha256:hash({data:skills.data,private:skills.private})};
 return{row,binding:body,binding_hash:hash(body),models};
}
