import type {DTO} from '../contracts/types';
import {ClientError} from './api';
import type {MetricsRange} from './metrics';
export type LaborTrafficGroup=DTO<'SupportLaborSummary'>['traffic_group'];
const counts=['recorded_entries','pending_entries','approved_entries','rejected_entries','voided_entries','approved_orders'] as const;
const amount=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(v);
export function supportLaborSummary(raw:unknown,range:MetricsRange,group:LaborTrafficGroup):DTO<'SupportLaborSummary'>{
 const v=raw as DTO<'SupportLaborSummary'>,keys=['window_start','window_end','traffic_group','currency','coverage',...counts,'approved_duration_ms','approved_cost_micro','complete_cost_micro','automatic_success_ratio'];
 const fail=()=>{throw new ClientError('MANAGEMENT_RESPONSE_INVALID','已记录支持成本与原窗口、分组或统计口径不一致，请重新读取。');};
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==keys.length||Object.keys(v).some(k=>!keys.includes(k))||v.window_start!==range.window_start||v.window_end!==range.window_end||v.traffic_group!==group||v.currency!=='CNY_MICRO'||v.coverage!=='RECORDED_SUPPORT_LABOR_SUBSET_NOT_COMPLETE'||v.complete_cost_micro!==null||v.automatic_success_ratio!==null||counts.some(k=>!Number.isSafeInteger(v[k])||v[k]<0||v[k]>2147483647)||!amount(v.approved_duration_ms)||!amount(v.approved_cost_micro))fail();
 if(v.pending_entries+v.approved_entries+v.rejected_entries+v.voided_entries!==v.recorded_entries||v.approved_orders>v.approved_entries||(v.approved_entries===0?(v.approved_orders!==0||v.approved_duration_ms!=='0'||v.approved_cost_micro!=='0'):(v.approved_orders===0||BigInt(v.approved_duration_ms)<BigInt(v.approved_entries)||BigInt(v.approved_duration_ms)>BigInt(v.approved_entries)*28800000n||BigInt(v.approved_cost_micro)<BigInt(v.approved_entries))))fail();
 return {...v};
}
/** Exact text formatting of 19-digit micro amounts; never route through Number. */
export function laborMoney(micro:string):string{
 if(!amount(micro))throw new ClientError('MANAGEMENT_RESPONSE_INVALID','支持成本金额超出可显示范围。');
 const value=BigInt(micro),whole=(value/1000000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g,','),fraction=(value%1000000n).toString().padStart(6,'0');return whole+'.'+fraction;
}
export function laborDurationText(milliseconds:string):string{
 if(!amount(milliseconds))throw new ClientError('MANAGEMENT_RESPONSE_INVALID','支持工时时长超出可显示范围。');
 const value=BigInt(milliseconds);return (value/3600000n).toString()+'小时 '+((value%3600000n)/60000n).toString()+'分 '+((value%60000n)/1000n).toString()+'.'+(value%1000n).toString().padStart(3,'0')+'秒';
}
