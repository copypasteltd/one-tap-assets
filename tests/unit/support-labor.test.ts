import {beforeAll,afterAll,it,expect} from 'vitest';
import {mkdir,writeFile,readFile,rm,symlink,rmdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import type {Config} from '../../src/api/config';
import {id,sha256} from '../../src/api/lib/crypto';
import {laborCost,laborDuration,laborRate,laborTimestamp} from '../../src/api/modules/support-labor-policy';
import {validate,apiDocument,managementDocument} from '../../src/api/lib/validation';
let root:string,path:string,cfg:Config;
const book={version:'YPCC-SUPPORT-LABOR-RATES-1',currency:'CNY_MICRO',rates:[{rate_id:'synthetic-hour',work_kind:'TICKET_SUPPORT',hourly_rate_micro:'100000003',effective_from:'2026-01-01T00:00:00.000Z',effective_until:'2027-01-01T00:00:00.000Z'}]};
beforeAll(async()=>{root=resolve('runtime/tests/support-labor',id('case'));await mkdir(root,{recursive:true});path=join(root,'rates.json');const bytes=Buffer.from(JSON.stringify(book));await writeFile(path,bytes,{flag:'wx'});cfg={projectRoot:process.cwd(),laborRates:{path,sha256:sha256(bytes)}} as Config;});
afterAll(async()=>{if(root)await rm(root,{recursive:true,force:true});});
it('calculates exact ceiling micro-CNY throughout the bounded millisecond/rate domain without floating money',()=>{
 let seed=19;for(let n=0;n<2000;n++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const duration=seed%28800000+1;seed=(Math.imul(seed,1664525)+1013904223)>>>0;const hourly=(BigInt(seed)*233n)%1000000000000n+1n,actual=BigInt(laborCost(duration,hourly.toString())),product=BigInt(duration)*hourly;
  expect(actual*3600000n>=product).toBe(true);expect((actual-1n)*3600000n<product).toBe(true);expect(BigInt(laborCost(Math.min(28800000,duration+1),hourly.toString()))>=actual).toBe(true);
 }expect(laborCost(1,'1')).toBe('1');expect(laborCost(3600000,'100000003')).toBe('100000003');expect(laborCost(28800000,'1000000000000')).toBe('8000000000000');
 for(const[d,r]of [[0,'1'],[28800001,'1'],[1,'0'],[1,'01'],[1,'1.5'],[1,'1000000000001']] as const)expect(()=>laborCost(d,r)).toThrow();
});
it('accepts only bounded past UTC milliseconds and never infers a duration from future/invalid/overlong intervals',()=>{
 const now=Date.parse('2026-12-02T10:00:00.000Z');expect(laborDuration('2026-12-02T09:00:00.000Z','2026-12-02T09:01:00.000Z',now)).toBe(60000);
 for(const stamp of ['2026-02-30T00:00:00.000Z','2026-12-02T09:00:00Z','2026-12-02T17:00:00.000+08:00'])expect(laborTimestamp(stamp)).toBe(false);
 for(const[start,end]of [['2026-12-02T10:00:00.000Z','2026-12-02T10:00:00.001Z'],['2026-12-02T09:00:00.000Z','2026-12-02T09:00:00.000Z'],['2026-12-01T23:00:00.000Z','2026-12-02T09:00:00.000Z'],['2026-11-24T09:00:00.000Z','2026-11-24T10:00:00.000Z']])expect(()=>laborDuration(start!,end!,now)).toThrow();
});
it('requires the independently pinned exact ratebook and a matching kind/full effective interval',async()=>{
 const result=await laborRate(cfg,'synthetic-hour','TICKET_SUPPORT','2026-12-02T09:00:00.000Z','2026-12-02T10:00:00.000Z');expect(result.rate.hourly_rate_micro).toBe('100000003');
 await expect(laborRate(cfg,'synthetic-hour','FACT_ERROR_REVIEW','2026-12-02T09:00:00.000Z','2026-12-02T10:00:00.000Z')).rejects.toMatchObject({code:'LABOR_RATE_UNAVAILABLE'});
 await expect(laborRate(cfg,'synthetic-hour','TICKET_SUPPORT','2025-12-31T23:00:00.000Z','2026-01-01T00:00:00.000Z')).rejects.toMatchObject({code:'LABOR_RATE_UNAVAILABLE'});
 const original=await readFile(path);try{await writeFile(path,'{}');await expect(laborRate(cfg,'synthetic-hour','TICKET_SUPPORT','2026-12-02T09:00:00.000Z','2026-12-02T10:00:00.000Z')).rejects.toMatchObject({code:'LABOR_RATEBOOK_CHANGED'});}finally{await writeFile(path,original);}
 const malformed={...book,rates:[book.rates[0],book.rates[0]]},bytes=Buffer.from(JSON.stringify(malformed));const duplicate=join(root,'duplicates.json');await writeFile(duplicate,bytes);await expect(laborRate({...cfg,laborRates:{path:duplicate,sha256:sha256(bytes)}},'synthetic-hour','TICKET_SUPPORT','2026-12-02T09:00:00.000Z','2026-12-02T10:00:00.000Z')).rejects.toMatchObject({code:'LABOR_RATEBOOK_INVALID'});
 const link=join(root,'link');await symlink(root,link,'junction');try{await expect(laborRate({...cfg,laborRates:{...cfg.laborRates!,path:join(link,'rates.json')}},'synthetic-hour','TICKET_SUPPORT','2026-12-02T09:00:00.000Z','2026-12-02T10:00:00.000Z')).rejects.toMatchObject({code:'ADMISSION_PATH_UNSAFE'});}finally{await rmdir(link);}
});
it('does not accept a caller money/actor field or turn a subset into complete metrics',()=>{
 const request={expected_ticket_revision:1,rate_id:'synthetic-hour',work_kind:'TICKET_SUPPORT',started_at:'2026-12-02T09:00:00.000Z',ended_at:'2026-12-02T10:00:00.000Z'};expect(validate('SupportLaborRecordRequest',request)).toEqual(request);
 for(const patch of [{cost_micro:'0'},{hourly_rate_micro:'1'},{actor:'other'},{tenant_id:'foreign'},{work_kind:'BUYER_BILL'}])expect(()=>validate('SupportLaborRecordRequest',{...request,...patch})).toThrow();
 for(const name of ['SupportLaborRecordRequest','SupportLaborReviewRequest','SupportLaborRecord','SupportLaborList','SupportLaborSummary'])expect(apiDocument.components.schemas[name]).toEqual(managementDocument.components.schemas[name]);
 expect((apiDocument.components.schemas.ProductInsights as any).properties.costs.properties.complete_cost_micro).toEqual({type:'null'});
});
