import type {Config} from '../config.js';
import {sha256} from '../lib/crypto.js';
import {admissionRequire,readAdmissionBytes,readAdmissionJson,exactAdmission} from './files.js';
/** The independently pinned deployment manifest selects the released file set.
 * We verify its exact bytes, not infer completeness or provenance from its name. */
export async function verifyAdmissionSource(cfg:Config):Promise<void>{
 const c=cfg.registryAdmission;admissionRequire(c&&/^[a-f0-9]{64}$/.test(c.sourceSha256),'ADMISSION_SOURCE_NOT_CONFIGURED');
 const raw=(await readAdmissionJson(cfg,c.sourcePath||'docs/delivery/current.json',2097152)).value;
 admissionRequire(raw&&typeof raw==='object'&&!Array.isArray(raw),'ADMISSION_SOURCE_INVALID');const doc=raw as {source_set_hash?:unknown;files?:unknown};
 admissionRequire(doc.source_set_hash===c.sourceSha256&&Array.isArray(doc.files)&&doc.files.length>0&&doc.files.length<=5000&&sha256(JSON.stringify(doc.files))===c.sourceSha256,'ADMISSION_SOURCE_CHANGED');
 const names=new Set<string>();let size=0;for(const entry of doc.files){exactAdmission(entry,['path','sha256']);
  admissionRequire(typeof entry.path==='string'&&entry.path.length<=512&&!entry.path.includes('\\')&&!entry.path.split('/').some(s=>!s||s==='..'||s==='.')&&!entry.path.includes(':')&&!entry.path.startsWith('/')&&typeof entry.sha256==='string'&&/^[a-f0-9]{64}$/.test(entry.sha256)&&!names.has(entry.path),'ADMISSION_SOURCE_INVALID');names.add(entry.path);
  const bytes=await readAdmissionBytes(cfg,entry.path,6000000);size+=bytes.length;admissionRequire(size<=128000000&&sha256(bytes)===entry.sha256,'ADMISSION_SOURCE_CHANGED');
 }
 for(const required of ['src/api/admission/service.ts','src/api/admission/inventory.ts','src/api/admission/signatures.ts','src/api/admission/certificate.ts','src/api/routes/management.ts','src/api/modules/commerce.ts'])admissionRequire(names.has(required),'ADMISSION_SOURCE_INCOMPLETE');
}
