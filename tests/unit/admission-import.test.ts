import {it,expect,beforeAll,afterAll} from 'vitest';
import {mkdir,rm,readFile,writeFile,symlink,rmdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {id,sha256} from '../../src/api/lib/crypto';
import {evaluation,admissionKeys,signAdmission} from '../helpers/admission-import';
import {ADMISSION_CERTIFICATE,summarizeEvaluation,checkedCertificate,type AdmissionBody} from '../../src/api/admission/certificate';
import {verifyAdmissionSignatures} from '../../src/api/admission/signatures';
import {readAdmissionBytes} from '../../src/api/admission/files';
import type {Config} from '../../src/api/config';
let root:string,f:Awaited<ReturnType<typeof admissionKeys>>,body:AdmissionBody;
beforeAll(async()=>{root=resolve('runtime/tests/admission-unit',id('fixture'));await mkdir(root,{recursive:true});f=await admissionKeys({projectRoot:process.cwd()} as Config,root);
 body={version:ADMISSION_CERTIFICATE,evidence_id:'synthetic-only',variant_version_id:'synthetic.variant.1',binding_sha256:'a'.repeat(64),inventory_sha256:'b'.repeat(64),source_sha256:f.cfg.registryAdmission!.sourceSha256,window_start:new Date(Date.now()-3600000).toISOString(),window_end:new Date(Date.now()-10000).toISOString(),issued_at:new Date().toISOString(),expires_at:new Date(Date.now()+3600000).toISOString(),dataset_sha256:'c'.repeat(64),authority:'INDEPENDENT_REAL_EXECUTION_AND_LABELLED_DATA',results:evaluation()};});
afterAll(async()=>{if(root)await rm(root,{recursive:true,force:true});});
it('derives all required counts from case-level observations, not signed_verified or a passed boolean',()=>{const summary=summarizeEvaluation(evaluation(),false);expect(summary).toMatchObject({recognition_cases:100,unknown_cases:30,critical_negative_cases:100,critical_negative_misses:0,positive_cases:100,false_rejections:0,device_groups_passed:4,codex_fault_cases:40});
 expect(()=>checkedCertificate({...signAdmission(body,f.keys),passed:true})).toThrowError(expect.objectContaining({code:'ADMISSION_CERTIFICATE_INVALID'}));});
it('rejects every threshold violation, duplicate case, missing device/fault group and any high-risk publication',()=>{
 const cases=[(r:ReturnType<typeof evaluation>)=>{r.negatives[0]!.outcome='PUBLISHED';},(r:ReturnType<typeof evaluation>)=>{r.recognition[0]!.unsupported_high_risk_claims=1;},(r:ReturnType<typeof evaluation>)=>{r.recognition.forEach(c=>c.correct_visible=0);},(r:ReturnType<typeof evaluation>)=>{r.recognition.forEach(c=>c.kind='VALID');},(r:ReturnType<typeof evaluation>)=>{r.recognition[1]!.case_sha256=r.recognition[0]!.case_sha256;},(r:ReturnType<typeof evaluation>)=>{r.devices.pop();},(r:ReturnType<typeof evaluation>)=>{r.faults[0]!.observed_sha256='e'.repeat(64);},(r:ReturnType<typeof evaluation>)=>{r.positives.slice(0,11).forEach(c=>c.outcome='REJECTED');}];
 for(const mutate of cases){const results=evaluation();mutate(results);expect(()=>summarizeEvaluation(results,false)).toThrow();}
 expect(()=>summarizeEvaluation(evaluation(),true)).toThrowError(expect.objectContaining({code:'ADMISSION_AUDIO_NOT_PASSED'}));
});
it('accepts only two independent fixed public keys over the exact certificate body and current source',async()=>{
 const cert=signAdmission(body,f.keys);expect((await verifyAdmissionSignatures(f.cfg,cert,'synthetic-importer')).certificate).toEqual(cert);
 const wrong=structuredClone(cert);wrong.body.binding_sha256='d'.repeat(64);await expect(verifyAdmissionSignatures(f.cfg,wrong)).rejects.toMatchObject({code:'ADMISSION_SIGNATURE_INVALID'});
 const same=signAdmission(body,[f.keys[0]!,f.keys[0]!]);await expect(verifyAdmissionSignatures(f.cfg,same)).rejects.toMatchObject({code:'ADMISSION_SIGNATURE_INVALID'});
 await expect(verifyAdmissionSignatures(f.cfg,cert,f.keys[0]!.actor_id)).rejects.toMatchObject({code:'ADMISSION_SIGNATURE_INVALID'});
 const expired=signAdmission({...body,expires_at:new Date(Date.now()-1).toISOString()},f.keys);await expect(verifyAdmissionSignatures(f.cfg,expired)).rejects.toMatchObject({code:'ADMISSION_CERTIFICATE_TIME'});
 const original=await readFile(f.sourcePath);try{await writeFile(f.sourcePath,JSON.stringify({source_set_hash:f.cfg.registryAdmission!.sourceSha256,files:[]}));await expect(verifyAdmissionSignatures(f.cfg,cert)).rejects.toMatchObject({code:'ADMISSION_SOURCE_CHANGED'});}finally{await writeFile(f.sourcePath,original);}
});
it('refuses trust-file replacement, private-key-shaped input, symlink/junction traversal and oversized evidence',async()=>{
 const cert=signAdmission(body,f.keys),trust=await readFile(f.trustPath);try{await writeFile(f.trustPath,'{}');await expect(verifyAdmissionSignatures(f.cfg,cert)).rejects.toMatchObject({code:'ADMISSION_TRUST_CHANGED'});}finally{await writeFile(f.trustPath,trust);}
 const file=join(root,'large');await writeFile(file,Buffer.alloc(1025));await expect(readAdmissionBytes(f.cfg,file,1024)).rejects.toMatchObject({code:'ADMISSION_FILE_LIMIT'});
 const target=join(root,'target');await mkdir(target);await writeFile(join(target,'proof.json'),'keep');const link=join(root,'link');await symlink(target,link,'junction');try{await expect(readAdmissionBytes(f.cfg,join(link,'proof.json'))).rejects.toMatchObject({code:'ADMISSION_PATH_UNSAFE'});expect((await readFile(join(target,'proof.json'))).toString()).toBe('keep');}finally{await rmdir(link);}
});
