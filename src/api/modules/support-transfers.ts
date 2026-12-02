import type {Db} from '../db/pool.js';
import type {Config} from '../config.js';
import type {DTO,ManagementPrincipal} from '../../shared/contracts/types.js';
import {id,hash} from '../lib/crypto.js';
import {audit,update} from '../db/store.js';
import {notFound,requireThat} from '../lib/errors.js';
import {validate} from '../lib/validation.js';
import {staffTicket} from './support-desk.js';
import {validStaffActor,verifyTransferTarget} from './support-transfer-policy.js';
interface Transfer{id:string;tenant_id:string;owner_id:string;order_id:string;ticket_id:string;from_actor:string;to_actor:string;from_revision:number;to_revision:number;previous_assigned_at:Date|null;transferred_at:Date;request_hash:string;reason_hash:string}
function dto(row:Transfer):DTO<'SupportTransferReceipt'>{return{transfer_id:row.id,ticket_id:row.ticket_id,order_id:row.order_id,from_actor:row.from_actor,to_actor:row.to_actor,from_ticket_revision:row.from_revision,to_ticket_revision:row.to_revision,previous_assigned_at:row.previous_assigned_at?.toISOString()??null,transferred_at:row.transferred_at.toISOString(),scope:'ORIGINAL_TICKET_ASSIGNMENT_ONLY_NO_NEW_WORK_AUTHORITY'};}
function permission(admin:ManagementPrincipal,...names:string[]){requireThat(validStaffActor(admin.actor)&&names.every(p=>admin.permissions.has(p)||admin.permissions.has('*')),'MANAGEMENT_FORBIDDEN','当前身份没有原工单转派权限',403);}
export async function transferSupportTicket(db:Db,cfg:Config,admin:ManagementPrincipal,ticketId:string,raw:DTO<'SupportTransferRequest'>,traceId:string):Promise<DTO<'SupportTransferReceipt'>>{
 permission(admin,'support:transfer','support:read','support:write');const request=validate('SupportTransferRequest',raw);
 requireThat(request.reason.trim()===request.reason&&request.reason.length>=10,'SUPPORT_TRANSFER_REASON_INVALID','请填写完整的转派核对理由',422);
 await db.query("SET LOCAL lock_timeout='5s'");const ticket=await staffTicket(db,ticketId,true);
 requireThat(ticket.content_available,'SUPPORT_CONTENT_REVOKED','工单私有内容已撤销，不能转派或重放私有回执',410);
 const digest=hash({ticket_id:ticket.id,actor:admin.actor,request}),prior=(await db.query<Transfer>('SELECT * FROM support_ticket_transfers WHERE tenant_id=$1 AND ticket_id=$2 AND from_actor=$3 AND request_hash=$4',[ticket.tenant_id,ticket.id,admin.actor,digest])).rows[0];
 if(prior)return dto(prior); // historical receipt only; never reassign on replay
 requireThat(ticket.private?.assigned_actor===admin.actor,'SUPPORT_ASSIGNEE_REQUIRED','仅原接手客服可以转派该工单',403);
 requireThat((ticket.data.revision??0)===request.expected_ticket_revision,'SUPPORT_REVISION_CHANGED','工单已更新，请重新核对接手状态',409);
 requireThat(['PROCESSING','RESOLVED'].includes(ticket.state)&&ticket.data.state===ticket.state,'SUPPORT_TRANSFER_STATE_INVALID','仅处理中或已解决但未关闭工单可以转派',422);
 requireThat(request.expected_ticket_revision<2147483647&&request.target_actor!==admin.actor,'SUPPORT_TRANSFER_TARGET_INVALID','不能转派给自己或超出原版本范围',422);verifyTransferTarget(cfg,request.target_actor);
 const previous=ticket.private?.assigned_at;
 requireThat(previous===undefined||typeof previous==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[.]\d{3}Z$/.test(previous)&&Number.isFinite(Date.parse(previous))&&new Date(previous).toISOString()===previous,'SUPPORT_ASSIGNMENT_INVALID','原接手时点无法核验，不能推测或刷新历史',503);
 const now=(await db.query<{now:Date}>("SELECT date_trunc('milliseconds',clock_timestamp()) AS now")).rows[0]!.now;
 requireThat(previous===undefined||Date.parse(previous)<=now.getTime(),'SUPPORT_ASSIGNMENT_INVALID','原接手时点晚于当前数据库时间',503);
 const transferId=id('transfer'),revision=request.expected_ticket_revision+1,at=now.toISOString();
 await db.query('INSERT INTO support_ticket_transfers(id,tenant_id,owner_id,order_id,ticket_id,from_actor,to_actor,from_revision,to_revision,previous_assigned_at,transferred_at,request_hash,reason_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',[transferId,ticket.tenant_id,ticket.owner_id,ticket.order_id,ticket.id,admin.actor,request.target_actor,request.expected_ticket_revision,revision,previous??null,at,digest,hash(request.reason)]);
 await update(db,'support_tickets',ticket.id,{data:{...ticket.data,revision,updated_at:at},private:{...ticket.private,assigned_actor:request.target_actor,assigned_at:at},updated_at:at},ticket.tenant_id);
 await audit(db,ticket.tenant_id,admin.actor,'SUPPORT_TICKET_TRANSFERRED',ticket.id,{transfer_id:transferId,to_actor:request.target_actor,from_revision:request.expected_ticket_revision,to_revision:revision,reason_sha256:hash(request.reason)},traceId);
 const row=(await db.query<Transfer>('SELECT * FROM support_ticket_transfers WHERE id=$1',[transferId])).rows[0]??notFound();return dto(row);
}
export async function readSupportTransfer(db:Db,admin:ManagementPrincipal,ticketId:string,transferId:string,traceId:string):Promise<DTO<'SupportTransferReceipt'>>{
 permission(admin,'support:read');const ticket=await staffTicket(db,ticketId);requireThat(ticket.content_available,'SUPPORT_CONTENT_REVOKED','工单私有内容已撤销，不能读取转派关联',410);
 const row=(await db.query<Transfer>('SELECT * FROM support_ticket_transfers WHERE tenant_id=$1 AND ticket_id=$2 AND id=$3',[ticket.tenant_id,ticket.id,transferId])).rows[0]??notFound();
 await audit(db,ticket.tenant_id,admin.actor,'SUPPORT_TRANSFER_READ',ticket.id,{transfer_id:row.id},traceId);return dto(row);
}
