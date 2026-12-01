import {it,expect,afterEach} from 'vitest';
import {mkdir,rm,writeFile,symlink} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {id,hash,sha256} from '../../src/api/lib/crypto';
import type {Config} from '../../src/api/config';
import {financialSigners} from '../helpers/financial-recovery';
import {readFinancialJson,verifyFinancialCertificate,type FinancialCertificateExpected} from '../../src/api/privacy/financial-proof';
import type {FinancialRecoveryInspection} from '../../src/worker/lifecycle/financial-restore';
const roots:string[]=[];afterEach(async()=>{for(const path of roots.splice(0))await rm(path,{recursive:true,force:true});});
async function fixture(){
 const projectRoot=process.cwd(),root=resolve('runtime/tests/financial-proof',id('unit'));await mkdir(root,{recursive:true});roots.push(root);
 const cfg={projectRoot} as Config,keys=await financialSigners(cfg,root),now=Date.now();
 const anchor={version:'YPCC-FINANCIAL-ANCHOR-1',source_id:'synthetic_source',recovery_id:id('recovery'),privacy_head_sha256:hash('head'),backup_sha256:hash('backup'),
  backup_at:new Date(now-120000).toISOString(),opened_at:new Date(now-60000).toISOString(),sequence:1,previous_anchor_sha256:'0'.repeat(64)} as const;
 const inspection={anchor,anchor_sha256:hash(anchor),audit:{inventory_sha256:hash('inventory'),local_account_counts:{PAYMENT:0,REFUND:0,MODEL:0}}} as FinancialRecoveryInspection;
 const proof=await keys.evidence(inspection);const expected:FinancialCertificateExpected={source_id:anchor.source_id,recovery_id:anchor.recovery_id,anchor_sha256:hash(anchor),
  backup_sha256:anchor.backup_sha256,privacy_head_sha256:anchor.privacy_head_sha256,inventory_sha256:inspection.audit.inventory_sha256,opened_at:anchor.opened_at};
 return {root,keys,proof,expected};
}
it('verifies exact Ed25519 signatures from distinct pinned reconciler and approver public keys',async()=>{
 const f=await fixture(),r=await verifyFinancialCertificate(f.keys.cfg,f.proof.certificate,f.expected);expect(r.certificate_sha256).toBe(hash(f.proof.certificate));
 expect(r.trust_sha256).toBe(f.keys.cfg.financialRecovery.trustSha256);
});
it.each(['SAME_KEY','SAME_ACTOR','PRIVATE_KEY','WRONG_PIN','ONE_ROLE'] as const)('rejects non-independent or unsafe trust: %s',async mode=>{
 const f=await fixture(),trust=structuredClone(f.keys.trust);let cfg=f.keys.cfg;
 if(mode==='SAME_KEY')trust.signers[1]!.public_key_pem=trust.signers[0]!.public_key_pem;
 if(mode==='SAME_ACTOR')trust.signers[1]!.actor_id=trust.signers[0]!.actor_id;
 if(mode==='PRIVATE_KEY')trust.signers[0]!.public_key_pem=f.keys.actors[0]!.key.privateKey.export({format:'pem',type:'pkcs8'}).toString();
 if(mode==='ONE_ROLE')trust.signers[1]!.role='RECONCILER';
 const bytes=Buffer.from(JSON.stringify(trust));await writeFile(cfg.financialRecovery.trustPath,bytes);cfg={...cfg,financialRecovery:{...cfg.financialRecovery,trustSha256:mode==='WRONG_PIN'?hash('wrong-pin'):sha256(bytes)}};
 const expected={SAME_KEY:'FINANCIAL_TRUST_NOT_INDEPENDENT',SAME_ACTOR:'FINANCIAL_TRUST_NOT_INDEPENDENT',PRIVATE_KEY:'FINANCIAL_TRUST_INVALID',WRONG_PIN:'FINANCIAL_TRUST_CHANGED',ONE_ROLE:'FINANCIAL_SIGNATURE_INVALID'};
 await expect(verifyFinancialCertificate(cfg,f.proof.certificate,f.expected)).rejects.toMatchObject({code:expected[mode]});
});
it('refuses linked, oversized, malformed and outside-project evidence without reading arbitrary paths',async()=>{
 const f=await fixture(),outside=resolve(process.cwd(),'..','unselected-financial.json');
 await expect(readFinancialJson(f.keys.cfg,outside)).rejects.toMatchObject({code:'PATH_OUTSIDE_WORKSPACE'});
 const bad=join(f.root,'bad.json');await writeFile(bad,'not json');await expect(readFinancialJson(f.keys.cfg,bad)).rejects.toMatchObject({code:'FINANCIAL_EVIDENCE_INVALID'});
 const large=join(f.root,'large.json');await writeFile(large,'x'.repeat(100));await expect(readFinancialJson(f.keys.cfg,large,64)).rejects.toMatchObject({code:'FINANCIAL_EVIDENCE_INVALID'});
 const target=join(f.root,'target');await mkdir(target);await writeFile(join(target,'proof.json'),'{}');const link=join(f.root,'linked');await symlink(target,link,'junction');
 await expect(readFinancialJson(f.keys.cfg,join(link,'proof.json'))).rejects.toMatchObject({code:'FINANCIAL_EVIDENCE_PATH_UNSAFE'});
});
