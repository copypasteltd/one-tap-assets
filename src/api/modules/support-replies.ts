import type {Db} from '../db/pool.js';
import type {Config} from '../config.js';
import type {DTO,Principal,ManagementPrincipal} from '../../shared/contracts/types.js';
import {hmac,equalSecret,hash,id} from '../lib/crypto.js';
import {audit} from '../db/store.js';
import {AppError,requireThat} from '../lib/errors.js';
import {staffTicket,getBuyerTicket} from './support-desk.js';
import {retainedReplyHistory,type ReplyHistory} from './support-reply-history.js';
interface Point{v:1;scope:string;as_of:number;before:number;expires:number}
function page(cfg:Config,ticketId:string,history:ReplyHistory,raw:unknown,scope:string):DTO<'SupportReplyHistory'>{
 requireThat(raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw).every(k=>['limit','cursor'].includes(k)),'INVALID_REQUEST','回复历史仅接受分页参数',400);const q=raw as Record<string,unknown>;
 requireThat(q.limit===undefined||typeof q.limit==='string'&&/^[1-9][0-9]?$/.test(q.limit)&&Number(q.limit)<=20,'INVALID_LIMIT','每页回复数量须1至20',400);const size=q.limit===undefined?10:Number(q.limit),now=Date.now();
 let point:Point={v:1,scope,as_of:history.entries.length,before:history.entries.length+1,expires:now+15*60000};
 if(q.cursor!==undefined){try{if(typeof q.cursor!=='string'||!q.cursor||q.cursor.length>2048||q.cursor.split('.').length!==2)throw new Error('format');const[data,sig]=q.cursor.split('.');if(!data||!sig||!equalSecret(hmac(cfg.signingKey,data),sig))throw new Error('signature');const p=JSON.parse(Buffer.from(data,'base64url').toString('utf8')) as Point;
  if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).sort().join(',')!=='as_of,before,expires,scope,v'||p.v!==1||p.scope!==scope||!Number.isInteger(p.as_of)||!Number.isInteger(p.before)||p.as_of<0||p.as_of>history.entries.length||p.before<1||p.before>p.as_of+1||!Number.isSafeInteger(p.expires)||p.expires<=now||p.expires>now+15*60000)throw new Error('scope');point=p;
 }catch{throw new AppError('INVALID_CURSOR','回复历史分页无效或过期，请从当前工单重新查询',400);}}
 const selected=history.entries.filter(e=>e.sequence<=point.as_of&&e.sequence<point.before).reverse(),items=selected.slice(0,size).map(e=>({...e})),last=items.at(-1);let next:null|string=null;
 if(last&&selected.length>size){const data=Buffer.from(JSON.stringify({...point,before:last.sequence})).toString('base64url');next=data+'.'+hmac(cfg.signingKey,data);}
 return{ticket_id:ticketId,items,next_cursor:next,as_of_sequence:point.as_of,retained_entries_total:point.as_of,legacy_gap:history.legacy_gap,coverage:'RETAINED_STAFF_REPLIES_ONLY_NOT_FULL_TICKET_TRANSCRIPT'};
}
export async function buyerReplyHistory(db:Db,cfg:Config,p:Principal,ticketId:string,query:unknown,traceId=id('trace')):Promise<DTO<'SupportReplyHistory'>>{
 await getBuyerTicket(db,p,ticketId); // owner lock and exact original ownership
 const row=await staffTicket(db,ticketId);requireThat(row.tenant_id===p.tenantId&&row.owner_id===p.userId,'NOT_FOUND','工单不存在',404);
 requireThat(row.content_available,'SUPPORT_CONTENT_REVOKED','原工单私有回复已撤销，不能读取历史正文',410);
 const result=page(cfg,row.id,retainedReplyHistory(row.private??{},row.data.revision??0),query,hash({kind:'buyer',tenant:p.tenantId,owner:p.userId,ticket:row.id}));
 await audit(db,p.tenantId,p.userId,'SUPPORT_REPLY_HISTORY_OWNER_READ',row.id,{as_of_sequence:result.as_of_sequence,returned:result.items.length},traceId);return result;
}
export async function managedReplyHistory(db:Db,cfg:Config,admin:ManagementPrincipal,ticketId:string,query:unknown,traceId=id('trace')):Promise<DTO<'SupportReplyHistory'>>{
 requireThat(admin.permissions.has('support:read')||admin.permissions.has('*'),'MANAGEMENT_FORBIDDEN','没有工单只读权限',403);const row=await staffTicket(db,ticketId);
 requireThat(row.content_available,'SUPPORT_CONTENT_REVOKED','原工单私有回复已撤销，不能读取历史正文',410);
 const result=page(cfg,row.id,retainedReplyHistory(row.private??{},row.data.revision??0),query,hash({kind:'staff',actor:admin.actor,tenant:row.tenant_id,owner:row.owner_id,ticket:row.id}));
 await audit(db,row.tenant_id,admin.actor,'SUPPORT_REPLY_HISTORY_STAFF_READ',row.id,{as_of_sequence:result.as_of_sequence,returned:result.items.length},traceId);return result;
}
