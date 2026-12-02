import {createPublicKey,verify} from 'node:crypto';
import type {Config} from '../config.js';
import {hash,sha256} from '../lib/crypto.js';
import {admissionRequire,exactAdmission,readAdmissionJson} from './files.js';
import {verifyAdmissionSource} from './source.js';
import {ADMISSION_CERTIFICATE,checkedCertificate,type AdmissionCertificate} from './certificate.js';
/** Verification only: no signing/private-key input in the production path. */
export async function verifyAdmissionSignatures(cfg:Config,raw:unknown,operator?:string,now=Date.now()):Promise<{certificate:AdmissionCertificate;trust_hash:string;evidence_hash:string}>{
 const c=cfg.registryAdmission;admissionRequire(c?.trustPath&&/^[a-f0-9]{64}$/.test(c.trustSha256)&&/^[a-f0-9]{64}$/.test(c.sourceSha256),'ADMISSION_TRUST_NOT_CONFIGURED');
 await verifyAdmissionSource(cfg);
 const file=await readAdmissionJson(cfg,c.trustPath,65536);admissionRequire(file.sha256===c.trustSha256,'ADMISSION_TRUST_CHANGED');
 exactAdmission(file.value,['version','keyset_id','signers']);const t=file.value;
 admissionRequire(t.version==='YPCC-ADMISSION-TRUST-1'&&typeof t.keyset_id==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(t.keyset_id)&&Array.isArray(t.signers)&&t.signers.length>=2&&t.signers.length<=20,'ADMISSION_TRUST_INVALID');
 const actors=new Set<string>(),keys=new Set<string>();
 const signers=t.signers.map(v=>{exactAdmission(v,['actor_id','role','public_key_pem']);admissionRequire(typeof v.actor_id==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(v.actor_id)&&['EVALUATOR','APPROVER'].includes(String(v.role))&&typeof v.public_key_pem==='string'&&v.public_key_pem.startsWith('-----BEGIN PUBLIC KEY-----')&&v.public_key_pem.length<4096&&!v.public_key_pem.includes('PRIVATE KEY'),'ADMISSION_TRUST_INVALID');
  const key=createPublicKey(v.public_key_pem);admissionRequire(key.asymmetricKeyType==='ed25519','ADMISSION_TRUST_INVALID');const digest=sha256(key.export({format:'der',type:'spki'}));
  admissionRequire(!actors.has(v.actor_id)&&!keys.has(digest),'ADMISSION_SIGNERS_NOT_INDEPENDENT');actors.add(v.actor_id);keys.add(digest);return{actor_id:v.actor_id,role:v.role,key};});
 const certificate=checkedCertificate(raw,now);admissionRequire(certificate.body.source_sha256===c.sourceSha256,'ADMISSION_SOURCE_CHANGED');
 const message=Buffer.from(ADMISSION_CERTIFICATE+'\n'+hash(certificate.body)),used=new Set<string>(),roles=new Set<unknown>();
 for(const signature of certificate.signatures){const signer=signers.find(s=>s.actor_id===signature.actor_id);admissionRequire(signer&&!used.has(signer.actor_id)&&!roles.has(signer.role)&&signer.actor_id!==operator&&Buffer.from(signature.signature,'base64').toString('base64')===signature.signature&&verify(null,message,signer.key,Buffer.from(signature.signature,'base64')),'ADMISSION_SIGNATURE_INVALID');used.add(signer.actor_id);roles.add(signer.role);}
 admissionRequire(roles.has('EVALUATOR')&&roles.has('APPROVER'),'ADMISSION_SIGNATURE_INVALID');return{certificate,trust_hash:file.sha256,evidence_hash:hash(certificate)};
}
