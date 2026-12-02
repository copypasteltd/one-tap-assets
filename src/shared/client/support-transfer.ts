import type {DTO} from '../contracts/types';
import {ClientError} from './api';
const actor=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const identifier=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const stamp=(value:unknown):value is string=>typeof value==='string'&&/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
export function transferInput(ticketId:string,orderId:string,fromActor:string,input:DTO<'SupportTransferRequest'>):DTO<'SupportTransferRequest'>{
 if(!identifier(ticketId)||!identifier(orderId)||!actor(fromActor)||!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).sort().join(',')!=='acknowledge_original_scope,expected_ticket_revision,reason,target_actor'||!Number.isInteger(input.expected_ticket_revision)||input.expected_ticket_revision<0||input.expected_ticket_revision>=2147483647||!actor(input.target_actor)||input.target_actor===fromActor||typeof input.reason!=='string'||input.reason!==input.reason.trim()||Array.from(input.reason).length<10||Array.from(input.reason).length>1000||input.acknowledge_original_scope!==true)throw new ClientError('SUPPORT_TRANSFER_INPUT_INVALID','请核对原工单版本、不同的目标客服标识、10至1000字完整理由和明确确认。');
 return{expected_ticket_revision:input.expected_ticket_revision,target_actor:input.target_actor,reason:input.reason,acknowledge_original_scope:true};
}
export function transferReceipt(raw:unknown,scope:{ticketId:string;orderId:string;fromActor:string;body:DTO<'SupportTransferRequest'>;transferId?:string}):DTO<'SupportTransferReceipt'>{
 const value=raw as DTO<'SupportTransferReceipt'>;
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='from_actor,from_ticket_revision,order_id,previous_assigned_at,scope,ticket_id,to_actor,to_ticket_revision,transfer_id,transferred_at'||!identifier(value.transfer_id)||scope.transferId!==undefined&&value.transfer_id!==scope.transferId||value.ticket_id!==scope.ticketId||value.order_id!==scope.orderId||value.from_actor!==scope.fromActor||value.to_actor!==scope.body.target_actor||value.from_ticket_revision!==scope.body.expected_ticket_revision||value.to_ticket_revision!==scope.body.expected_ticket_revision+1||value.scope!=='ORIGINAL_TICKET_ASSIGNMENT_ONLY_NO_NEW_WORK_AUTHORITY'||!stamp(value.transferred_at)||value.previous_assigned_at!==null&&(!stamp(value.previous_assigned_at)||Date.parse(value.previous_assigned_at)>Date.parse(value.transferred_at)))throw new ClientError('MANAGEMENT_RESPONSE_INVALID','转派回执未通过原工单核对，请继续原请求；不要另建转派。');
 return{...value};
}
