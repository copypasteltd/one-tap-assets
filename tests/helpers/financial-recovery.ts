import {generateKeyPairSync,sign} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {Config} from '../../src/api/config';
import {hash,sha256} from '../../src/api/lib/crypto';
import {FINANCIAL_CERTIFICATE_VERSION,type FinancialCertificate,type FinancialCertificateBody} from '../../src/api/privacy/financial-proof';
import type {FinancialRecoveryInspection} from '../../src/worker/lifecycle/financial-restore';
/** Test-only identities: ephemeral private keys never serialized or product-configured. */
export async function financialSigners(cfg:Config,root:string){
 const reconciler=generateKeyPairSync('ed25519'),approver=generateKeyPairSync('ed25519');
 const actors=[{actor_id:'synthetic-reconciler',role:'RECONCILER',key:reconciler},{actor_id:'synthetic-approver',role:'APPROVER',key:approver}];
 const trust={version:'YPCC-FINANCIAL-TRUST-1',keyset_id:'synthetic-only',signers:actors.map(a=>({actor_id:a.actor_id,role:a.role,public_key_pem:a.key.publicKey.export({type:'spki',format:'pem'}).toString()}))};
 const bytes=Buffer.from(JSON.stringify(trust)),trustPath=join(root,'public-trust.json');await writeFile(trustPath,bytes,{flag:'wx'});
 const bound={...cfg,financialRecovery:{trustPath,trustSha256:sha256(bytes)}};
 const signing=(body:FinancialCertificateBody):FinancialCertificate=>({body,signatures:actors.map(a=>({actor_id:a.actor_id,signature:sign(null,Buffer.from(FINANCIAL_CERTIFICATE_VERSION+'\n'+hash(body)),a.key.privateKey).toString('base64')}))});
 async function evidence(i:FinancialRecoveryInspection,name='certificate'){
  const cutoff=new Date().toISOString(),external={version:'YPCC-FINANCIAL-EXTERNAL-1',source_id:i.anchor.source_id,recovery_id:i.anchor.recovery_id,
   backup_sha256:i.anchor.backup_sha256,backup_at:i.anchor.backup_at,inventory_sha256:i.audit.inventory_sha256,from_at:i.anchor.backup_at,cutoff_at:cutoff,
   account_scopes:['PAYMENT','REFUND','MODEL'].map(kind=>({kind,account_count:i.audit.local_account_counts[kind as keyof typeof i.audit.local_account_counts],accounts_sha256:hash({kind,accounts:[]}),original_requests_sha256:hash({kind,requests:[]}),statements_sha256:hash({kind,statements:[]})})),
   unresolved_count:0,missing_count:0,delta_count:0};
  const externalBytes=Buffer.from(JSON.stringify(external)),externalPath=join(root,name+'-external.json');await writeFile(externalPath,externalBytes);
  const body:FinancialCertificateBody={version:FINANCIAL_CERTIFICATE_VERSION,source_id:i.anchor.source_id,recovery_id:i.anchor.recovery_id,anchor_sha256:i.anchor_sha256,
   backup_sha256:i.anchor.backup_sha256,privacy_head_sha256:i.anchor.privacy_head_sha256,inventory_sha256:i.audit.inventory_sha256,external_manifest_sha256:sha256(externalBytes),
   coverage:'ALL_ORIGINAL_PAYMENT_REFUND_MODEL_ACCOUNTS_BACKUP_TO_CUTOFF',cutoff_at:cutoff,verified_at:cutoff,expires_at:new Date(Date.now()+3600000).toISOString(),unresolved_count:0,missing_count:0,delta_count:0};
  const certificate=signing(body),certificatePath=join(root,name+'.json');await writeFile(certificatePath,JSON.stringify(certificate));return {certificate,certificatePath,externalPath,external,signing};
 }
 return {cfg:bound,evidence,signing,trust,actors};
}
