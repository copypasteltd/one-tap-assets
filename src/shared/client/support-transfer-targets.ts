import type {DTO} from '../contracts/types';
import {ClientError} from './api';
const actor=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const stamp=(v:unknown):v is string=>typeof v==='string'&&/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
export interface TransferTargetScope{ticketId:string;orderId:string;fromActor:string;revision:number}
export function transferTargets(raw:unknown,scope:TransferTargetScope,previous?:DTO<'SupportTransferTargets'>,now=Date.now()):DTO<'SupportTransferTargets'>{
 const v=raw as DTO<'SupportTransferTargets'>,bad=()=>{throw new ClientError('MANAGEMENT_RESPONSE_INVALID','转派候选未通过原工单核对，请重新读取候选。');};
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='directory_version,expires_at,from_actor,items,next_cursor,observed_at,order_id,scope,ticket_id,ticket_revision'||v.ticket_id!==scope.ticketId||v.order_id!==scope.orderId||v.from_actor!==scope.fromActor||!actor(v.from_actor)||v.ticket_revision!==scope.revision||!Number.isInteger(v.ticket_revision)||v.ticket_revision<0||v.ticket_revision>=2147483647||v.scope!=='CONFIGURED_ELIGIBLE_ACTORS_ONLY_NOT_PRESENCE_OR_CONSENT'||typeof v.directory_version!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(v.directory_version)||!stamp(v.observed_at)||!stamp(v.expires_at)||Date.parse(v.expires_at)-Date.parse(v.observed_at)!==300000||Date.parse(v.observed_at)>now||Date.parse(v.expires_at)<=now||!Array.isArray(v.items)||v.items.length>20||v.next_cursor!==null&&(typeof v.next_cursor!=='string'||v.next_cursor.length===0||v.next_cursor.length>2048)||v.next_cursor!==null&&v.items.length===0)bad();
 const known=new Set(previous?.items.map(i=>i.actor)??[]);let last=previous?.items.at(-1)?.actor??'';
 for(const row of v.items){if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).join(',')!=='actor'||!actor(row.actor)||row.actor===scope.fromActor||known.has(row.actor)||last&&row.actor<=last)bad();known.add(row.actor);last=row.actor;}
 if(previous&&(previous.ticket_id!==v.ticket_id||previous.order_id!==v.order_id||previous.from_actor!==v.from_actor||previous.ticket_revision!==v.ticket_revision||previous.directory_version!==v.directory_version||previous.observed_at!==v.observed_at||previous.expires_at!==v.expires_at||previous.next_cursor===null||previous.next_cursor===v.next_cursor||!v.items.length||known.size>1000))bad();
 return{...v,items:v.items.map(row=>({actor:row.actor}))};
}
