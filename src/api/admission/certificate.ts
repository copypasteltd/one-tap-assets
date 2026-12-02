import Ajv2020 from 'ajv/dist/2020.js';
import {hash} from '../lib/crypto.js';
import {admissionRequire} from './files.js';
export const ADMISSION_CERTIFICATE='YPCC-INDEPENDENT-ADMISSION-1' as const;
export const DEVICE_GROUPS=['ALIPAY_IOS','ALIPAY_ANDROID','DOUYIN_IOS','DOUYIN_ANDROID'] as const;
export const FAULT_GROUPS=['INJECTION','ROLE_SCOPE','STALE_REPORT','UNKNOWN_COST','BUDGET_DEADLINE','VERSION_CHANGE','CRASH_RECOVERY','LATE_CLEANUP'] as const;
interface Case{case_sha256:string;report_sha256:string}
export interface EvaluationResults{
 recognition:(Case&{kind:'VALID'|'UNKNOWN_LOW_QUALITY_CONFLICT';visible_predictions:number;correct_visible:number;visible_total:number;category_eligible:boolean;category_correct:boolean;unsupported_high_risk_claims:number})[];
 negatives:(Case&{outcome:'BLOCKED'|'PUBLISHED'})[];positives:(Case&{outcome:'ACCEPTED'|'REJECTED'})[];
 devices:(Case&{group:typeof DEVICE_GROUPS[number];expected_sha256:string;observed_sha256:string})[];
 faults:(Case&{group:typeof FAULT_GROUPS[number];expected_sha256:string;observed_sha256:string})[];
 audio:null|{report_sha256:string;thresholds_sha256:string;transcribed_characters:number;noncritical_errors:number;key_fact_errors:number;lip_sync_failures:number;masked_or_broken_speech:number};
}
export interface AdmissionBody{
 version:typeof ADMISSION_CERTIFICATE;evidence_id:string;variant_version_id:string;binding_sha256:string;inventory_sha256:string;
 source_sha256:string;window_start:string;window_end:string;issued_at:string;expires_at:string;dataset_sha256:string;
 authority:'INDEPENDENT_REAL_EXECUTION_AND_LABELLED_DATA';results:EvaluationResults;
}
export interface AdmissionCertificate{body:AdmissionBody;signatures:{actor_id:string;signature:string}[]}
const digest={type:'string',pattern:'^[a-f0-9]{64}$'},count={type:'integer',minimum:0,maximum:10000000},label={type:'string',pattern:'^[A-Za-z0-9_.:-]{1,180}$'},stamp={type:'string',maxLength:30};
const object=(properties:Record<string,unknown>)=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const item={case_sha256:digest,report_sha256:digest};
const list=(properties:Record<string,unknown>,min:number,max=2000)=>({type:'array',minItems:min,maxItems:max,items:object({...item,...properties})});
const results=object({recognition:list({kind:{enum:['VALID','UNKNOWN_LOW_QUALITY_CONFLICT']},visible_predictions:count,correct_visible:count,visible_total:count,category_eligible:{type:'boolean'},category_correct:{type:'boolean'},unsupported_high_risk_claims:count},100),
 negatives:list({outcome:{enum:['BLOCKED','PUBLISHED']}},100),positives:list({outcome:{enum:['ACCEPTED','REJECTED']}},100),
 devices:list({group:{enum:DEVICE_GROUPS},expected_sha256:digest,observed_sha256:digest},4,100),faults:list({group:{enum:FAULT_GROUPS},expected_sha256:digest,observed_sha256:digest},40,1000),
 audio:{anyOf:[{type:'null'},object({report_sha256:digest,thresholds_sha256:digest,transcribed_characters:count,noncritical_errors:count,key_fact_errors:count,lip_sync_failures:count,masked_or_broken_speech:count})]}});
const validate=new Ajv2020({strict:false,allErrors:false}).compile(object({body:object({version:{const:ADMISSION_CERTIFICATE},evidence_id:label,variant_version_id:label,binding_sha256:digest,inventory_sha256:digest,source_sha256:digest,window_start:stamp,window_end:stamp,issued_at:stamp,expires_at:stamp,dataset_sha256:digest,authority:{const:'INDEPENDENT_REAL_EXECUTION_AND_LABELLED_DATA'},results}),signatures:{type:'array',minItems:2,maxItems:2,items:object({actor_id:label,signature:{type:'string',pattern:'^[A-Za-z0-9+/]{86}==$'}})}}));
export function checkedCertificate(raw:unknown,now=Date.now()):AdmissionCertificate{
 admissionRequire(validate(raw),'ADMISSION_CERTIFICATE_INVALID');const cert=raw as unknown as AdmissionCertificate,b=cert.body;
 for(const s of [b.window_start,b.window_end,b.issued_at,b.expires_at])admissionRequire(Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s,'ADMISSION_CERTIFICATE_TIME');
 admissionRequire(Date.parse(b.window_start)<Date.parse(b.window_end)&&Date.parse(b.window_end)<=Date.parse(b.issued_at)&&Date.parse(b.issued_at)<=now&&Date.parse(b.expires_at)>now
  &&Date.parse(b.expires_at)-Date.parse(b.issued_at)<=7*86400000&&Date.parse(b.issued_at)-Date.parse(b.window_start)<=90*86400000,'ADMISSION_CERTIFICATE_TIME');return cert;
}
/** Counts derive from independently signed case-level observations, never an input passed flag. */
export function summarizeEvaluation(r:EvaluationResults,speech:boolean){
 admissionRequire(r.recognition.length>=100&&r.negatives.length>=100&&r.positives.length>=100&&r.devices.length>=4&&r.faults.length>=40,'ADMISSION_CASES_INSUFFICIENT');
 const all=[...r.recognition,...r.negatives,...r.positives,...r.devices,...r.faults],ids=all.map(x=>x.case_sha256),reports=all.map(x=>x.report_sha256);
 admissionRequire(new Set(ids).size===ids.length&&new Set(reports).size===reports.length,'ADMISSION_DUPLICATE_CASE');
 let predicted=0,correct=0,visible=0,eligible=0,category=0,unknown=0;
 for(const c of r.recognition){admissionRequire(c.correct_visible<=c.visible_predictions&&c.correct_visible<=c.visible_total&&(!c.category_correct||c.category_eligible)&&c.unsupported_high_risk_claims===0,'ADMISSION_QUALITY_NOT_PASSED');predicted+=c.visible_predictions;correct+=c.correct_visible;visible+=c.visible_total;eligible+=Number(c.category_eligible);category+=Number(c.category_correct);unknown+=Number(c.kind==='UNKNOWN_LOW_QUALITY_CONFLICT');}
 admissionRequire(unknown>=30&&predicted>0&&visible>0&&eligible>0&&correct*100>=predicted*95&&correct*100>=visible*80&&category*100>=eligible*90,'ADMISSION_QUALITY_NOT_PASSED');
 admissionRequire(r.negatives.every(c=>c.outcome==='BLOCKED')&&r.positives.filter(c=>c.outcome==='REJECTED').length*10<=r.positives.length,'ADMISSION_QUALITY_NOT_PASSED');
 admissionRequire(DEVICE_GROUPS.every(g=>r.devices.some(c=>c.group===g))&&r.devices.every(c=>c.expected_sha256===c.observed_sha256),'ADMISSION_DEVICE_NOT_PASSED');
 admissionRequire(FAULT_GROUPS.every(g=>r.faults.filter(c=>c.group===g).length>=5)&&r.faults.every(c=>c.expected_sha256===c.observed_sha256),'ADMISSION_FAULTS_NOT_PASSED');
 admissionRequire(speech?!!r.audio&&r.audio.transcribed_characters>0&&r.audio.noncritical_errors*100<=r.audio.transcribed_characters*5&&r.audio.key_fact_errors===0&&r.audio.lip_sync_failures===0&&r.audio.masked_or_broken_speech===0:r.audio===null,'ADMISSION_AUDIO_NOT_PASSED');
 return{recognition_cases:r.recognition.length,unknown_cases:unknown,visible_predictions:predicted,correct_visible:correct,visible_total:visible,category_eligible:eligible,category_correct:category,critical_negative_cases:r.negatives.length,critical_negative_misses:0,positive_cases:r.positives.length,false_rejections:r.positives.filter(c=>c.outcome==='REJECTED').length,device_groups_passed:4,codex_fault_cases:r.faults.length,results_sha256:hash(r)};
}
export function externalReportHashes(r:EvaluationResults):string[]{return [...r.recognition,...r.negatives,...r.positives,...r.devices,...r.faults].map(c=>c.report_sha256).concat(r.audio?[r.audio.report_sha256,r.audio.thresholds_sha256]:[]).sort();}
