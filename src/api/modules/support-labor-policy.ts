import type {Config} from '../config.js';
import {hash} from '../lib/crypto.js';
import {requireThat} from '../lib/errors.js';
import {readAdmissionJson} from '../admission/files.js';
export const LABOR_KINDS=['TICKET_SUPPORT','FACT_ERROR_REVIEW','PLATFORM_REPAIR_SUPPORT'] as const;
export function laborTimestamp(value:unknown):value is string{return typeof value==='string'&&/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;}
export function laborDuration(start:string,end:string,now=Date.now()):number{
 requireThat(laborTimestamp(start)&&laborTimestamp(end),'LABOR_TIME_INVALID','工时须使用完整UTC毫秒时间',400);
 const duration=Date.parse(end)-Date.parse(start);requireThat(duration>0&&duration<=28800000&&Date.parse(end)<=now&&now-Date.parse(end)<=7*86400000,'LABOR_TIME_INVALID','工时须为过去7天内、单次不超过8小时的实际申报区间',422);return duration;
}
export function laborCost(duration:number,hourly:string):string{
 requireThat(Number.isSafeInteger(duration)&&duration>0&&duration<=28800000&&/^[1-9][0-9]{0,12}$/.test(hourly)&&BigInt(hourly)<=1000000000000n,'LABOR_RATE_INVALID','人工费率或时长超出范围',422);
 return((BigInt(duration)*BigInt(hourly)+3599999n)/3600000n).toString();
}
export interface LaborRate{rate_id:string;work_kind:typeof LABOR_KINDS[number];hourly_rate_micro:string;effective_from:string;effective_until:string}
function exact(v:unknown,keys:string[]):asserts v is Record<string,unknown>{requireThat(v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k)),'LABOR_RATEBOOK_INVALID','人工费率表结构无效',503);}
export async function readLaborRatebook(cfg:Config){
 const c=cfg.laborRates;requireThat(c?.path&&/^[a-f0-9]{64}$/.test(c.sha256),'LABOR_RATEBOOK_UNAVAILABLE','人工费率尚未由独立配置固定',503);
 const file=await readAdmissionJson(cfg,c.path,65536);requireThat(file.sha256===c.sha256,'LABOR_RATEBOOK_CHANGED','人工费率表与固定摘要不一致',503);
 exact(file.value,['version','currency','rates']);const book=file.value;requireThat(book.version==='YPCC-SUPPORT-LABOR-RATES-1'&&book.currency==='CNY_MICRO'&&Array.isArray(book.rates)&&book.rates.length>0&&book.rates.length<=100,'LABOR_RATEBOOK_INVALID','人工费率表未配置有效版本',503);
 const ids=new Set<string>();for(const r of book.rates){exact(r,['rate_id','work_kind','hourly_rate_micro','effective_from','effective_until']);requireThat(typeof r.rate_id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(r.rate_id)&&!ids.has(r.rate_id)&&LABOR_KINDS.includes(r.work_kind as LaborRate['work_kind'])&&typeof r.hourly_rate_micro==='string'&&/^[1-9][0-9]{0,12}$/.test(r.hourly_rate_micro)&&BigInt(r.hourly_rate_micro)<=1000000000000n&&laborTimestamp(r.effective_from)&&laborTimestamp(r.effective_until)&&r.effective_from<r.effective_until,'LABOR_RATEBOOK_INVALID','费率编号、类型、金额或有效期无效',503);ids.add(r.rate_id);}
 return{rates:book.rates as LaborRate[],ratebook_sha256:file.sha256};
}
export async function laborRate(cfg:Config,rateId:string,kind:typeof LABOR_KINDS[number],start:string,end:string){
 const book=await readLaborRatebook(cfg);const rate=book.rates.find(r=>r.rate_id===rateId);requireThat(rate&&rate.work_kind===kind&&rate.effective_from<=start&&rate.effective_until>=end,'LABOR_RATE_UNAVAILABLE','所选费率不能覆盖该工时类型和完整区间',422);
 return{rate,ratebook_sha256:book.ratebook_sha256,snapshot_sha256:hash(rate)};
}
