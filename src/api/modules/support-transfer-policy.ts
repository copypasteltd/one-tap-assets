import type {Config} from '../config.js';
import {requireThat} from '../lib/errors.js';
export const validStaffActor=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
/** Resolve authority from the current credential configuration, never from a
 * user-supplied actor label. Token material and unrelated actor rows stay local. */
interface StaffRow{actor:string;token_hash:string;permissions:string[]}
function configuredStaff(cfg:Config):StaffRow[]{
 const raw=cfg.managementTokens;requireThat(typeof raw==='string'&&Buffer.byteLength(raw)<=131072,'MANAGEMENT_CONFIGURATION_ERROR','管理身份配置不可核验',503);
 let users:unknown;try{users=JSON.parse(raw||'[]');}catch{requireThat(false,'MANAGEMENT_CONFIGURATION_ERROR','管理身份配置不可核验',503);}
 requireThat(Array.isArray(users)&&users.length<=1000,'MANAGEMENT_CONFIGURATION_ERROR','管理身份配置不可核验',503);
 const rows=users as {actor:unknown;token_hash:unknown;permissions:unknown}[];
 for(const row of rows)requireThat(row&&typeof row==='object'&&!Array.isArray(row)&&validStaffActor(row.actor)&&typeof row.token_hash==='string'&&/^[a-f0-9]{64}$/.test(row.token_hash)&&Array.isArray(row.permissions)&&row.permissions.length<=100&&row.permissions.every(p=>typeof p==='string'&&(p==='*'||/^[a-z][a-z0-9:_-]{0,127}$/.test(p))),'MANAGEMENT_CONFIGURATION_ERROR','管理身份配置不可核验',503);
 return rows as StaffRow[];
}
function eligible(rows:StaffRow[],row:StaffRow):boolean{const permissions=new Set(row.permissions);return rows.filter(r=>r.actor===row.actor).length===1&&!rows.some(r=>r!==row&&r.token_hash===row.token_hash)&&['support:read','support:write'].every(p=>permissions.has(p)||permissions.has('*'));}
/** Current configured candidates only: never presence, consent or new authority. */
export function transferTargetActors(cfg:Config,excludeActor:string):string[]{const rows=configuredStaff(cfg);return rows.filter(r=>r.actor!==excludeActor&&eligible(rows,r)).map(r=>r.actor).sort();}
export function verifyTransferTarget(cfg:Config,target:string):void{
 requireThat(validStaffActor(target),'SUPPORT_TRANSFER_TARGET_INVALID','转派目标标识无效',422);const rows=configuredStaff(cfg);
 const matches=rows.filter(r=>r.actor===target);requireThat(matches.length===1,'SUPPORT_TRANSFER_TARGET_UNAVAILABLE','目标客服身份不存在或不唯一，请核对独立管理配置',422);
 const row=matches[0]!;requireThat(eligible(rows,row),'SUPPORT_TRANSFER_TARGET_UNAVAILABLE','目标客服身份缺少独立读取及处理权限',422);
}
