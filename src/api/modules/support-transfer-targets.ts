import type {Db} from '../db/pool.js';
import type {Config} from '../config.js';
import type {DTO,ManagementPrincipal} from '../../shared/contracts/types.js';
import {hmac,equalSecret,hash} from '../lib/crypto.js';
import {audit} from '../db/store.js';
import {AppError,requireThat} from '../lib/errors.js';
import {staffTicket} from './support-desk.js';
import {validStaffActor,transferTargetActors,verifyTransferTarget} from './support-transfer-policy.js';
const TTL=5*60000;
interface Point{v:1;scope:string;version:string;after:string;observed:number;expires:number}
export async function listSupportTransferTargets(db:Db,cfg:Config,admin:ManagementPrincipal,ticketId:string,raw:unknown,traceId:string):Promise<DTO<'SupportTransferTargets'>>{
 requireThat(validStaffActor(admin.actor)&&['support:transfer','support:read','support:write'].every(p=>admin.permissions.has(p)||admin.permissions.has('*')),'MANAGEMENT_FORBIDDEN','当前身份没有读取原工单转派候选的权限',403);
 const row=await staffTicket(db,ticketId);requireThat(row.content_available,'SUPPORT_CONTENT_REVOKED','工单私有内容已撤销，不能读取转派候选',410);
 requireThat(row.private?.assigned_actor===admin.actor,'SUPPORT_ASSIGNEE_REQUIRED','仅当前接手客服可以读取原工单转派候选',403);
 const revision=row.data.revision??0;requireThat(['PROCESSING','RESOLVED'].includes(row.state)&&row.data.state===row.state&&Number.isInteger(revision)&&revision>=0&&revision<2147483647,'SUPPORT_TRANSFER_STATE_INVALID','仅处理中或已解决的原工单可以读取转派候选',422);
 requireThat(raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw).every(k=>['limit','cursor'].includes(k)),'INVALID_REQUEST','转派候选仅接受分页参数',400);const query=raw as Record<string,unknown>;
 requireThat(query.limit===undefined||typeof query.limit==='string'&&/^[1-9][0-9]?$/.test(query.limit)&&Number(query.limit)<=20,'INVALID_LIMIT','每页转派候选须1至20项',400);const size=query.limit===undefined?10:Number(query.limit);
 verifyTransferTarget(cfg,admin.actor);const actors=transferTargetActors(cfg,admin.actor),version=hmac(cfg.signingKey,'support-transfer-targets:v1:'+cfg.managementTokens),scope=hash({actor:admin.actor,tenant:row.tenant_id,owner:row.owner_id,ticket:row.id,order:row.order_id,revision,assigned:row.private.assigned_actor});
 const now=(await db.query<{at:Date}>('SELECT clock_timestamp() AS at')).rows[0]!.at.getTime();let point:Point={v:1,scope,version,after:'',observed:now,expires:now+TTL};
 if(query.cursor!==undefined){try{if(typeof query.cursor!=='string'||!query.cursor||query.cursor.length>2048)throw new Error('format');const parts=query.cursor.split('.');if(parts.length!==2||!parts[0]||!parts[1]||!equalSecret(hmac(cfg.signingKey,parts[0]),parts[1]))throw new Error('signature');const p=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8')) as Point;
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).sort().join(',')!=='after,expires,observed,scope,v,version'||p.v!==1||p.scope!==scope||p.version!==version||!validStaffActor(p.after)||!actors.includes(p.after)||!Number.isSafeInteger(p.observed)||!Number.isSafeInteger(p.expires)||p.expires-p.observed!==TTL||p.observed>now||p.expires<=now)throw new Error('scope');point=p;
 }catch{throw new AppError('INVALID_CURSOR','原转派候选已更新或过期，请重新读取当前工单候选',400);}}
 const remaining=actors.filter(a=>!point.after||a>point.after),selected=remaining.slice(0,size),last=selected.at(-1);let next:string|null=null;
 if(last&&remaining.length>size){const data=Buffer.from(JSON.stringify({...point,after:last})).toString('base64url');next=data+'.'+hmac(cfg.signingKey,data);}
 const result:DTO<'SupportTransferTargets'>={ticket_id:row.id,order_id:row.order_id,from_actor:admin.actor,ticket_revision:revision,directory_version:version,observed_at:new Date(point.observed).toISOString(),expires_at:new Date(point.expires).toISOString(),items:selected.map(actor=>({actor})),next_cursor:next,scope:'CONFIGURED_ELIGIBLE_ACTORS_ONLY_NOT_PRESENCE_OR_CONSENT'};
 await audit(db,row.tenant_id,admin.actor,'SUPPORT_TRANSFER_TARGETS_READ',row.id,{revision,returned:result.items.length},traceId);return result;
}
