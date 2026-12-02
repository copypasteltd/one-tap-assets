import {it,expect} from 'vitest';
import {SupportDeskClient} from '../../src/shared/client/support-desk';
import {transferInput,transferReceipt} from '../../src/shared/client/support-transfer';
import type {DTO} from '../../src/shared/contracts/types';
const body:DTO<'SupportTransferRequest'>={expected_ticket_revision:2,target_actor:'staff-beta',reason:'请由指定客服继续核对这个原工单。',acknowledge_original_scope:true};
const receipt:DTO<'SupportTransferReceipt'>={transfer_id:'transfer_original',ticket_id:'ticket_original',order_id:'order_original',from_actor:'staff-alpha',to_actor:'staff-beta',from_ticket_revision:2,to_ticket_revision:3,previous_assigned_at:'2026-12-02T00:00:00.000Z',transferred_at:'2026-12-02T01:00:00.000Z',scope:'ORIGINAL_TICKET_ASSIGNMENT_ONLY_NO_NEW_WORK_AUTHORITY'};
const scope={ticketId:receipt.ticket_id,orderId:receipt.order_id,fromActor:receipt.from_actor,body};
const deferred=<T>()=>{let resolve!:(v:T)=>void;const promise=new Promise<T>(yes=>{resolve=yes;});return{resolve,promise};};
it('freezes an original transfer, shares concurrent sends and recovers ACK loss using exactly the original key/body',async()=>{
 const sent:{url:string;init:RequestInit}[]=[],late=deferred<Response>();let count=0;
 const desk=new SupportDeskClient(async(url,init)=>{sent.push({url:String(url),init:init!});if(count++===0)return late.promise;return Response.json({data:receipt});});desk.connect('synthetic-alpha');
 const original={...body},one=desk.transfer(scope.ticketId,scope.orderId,scope.fromActor,original),two=desk.transfer(scope.ticketId,scope.orderId,scope.fromActor,body);expect(one).toBe(two);expect(sent).toHaveLength(1);original.reason='外部调用后改写不应改变已发送内容。';
 const pending=expect(one).rejects.toMatchObject({code:'NETWORK_UNKNOWN'});late.resolve(new Response('invalid reply',{status:200}));await pending;expect(desk.pending).toBe(true);expect(desk.pendingKind).toBe('TRANSFER');
 await expect(desk.process(scope.ticketId,{action:'REPLY',expected_revision:2,message:'不能绕过原转派'})).rejects.toMatchObject({code:'MANAGEMENT_ORIGINAL_PENDING'});await expect(desk.repair(scope.orderId,scope.ticketId,{ticket_id:scope.ticketId,expected_ticket_revision:2,change:{kind:'DISPLAY_TEXT',display_text:'不能旁路'} as never})).rejects.toMatchObject({code:'MANAGEMENT_ORIGINAL_PENDING'});
 await expect(desk.transfer(scope.ticketId,scope.orderId,scope.fromActor,{...body,target_actor:'staff-gamma'})).rejects.toMatchObject({code:'MANAGEMENT_ORIGINAL_PENDING'});
 expect(await desk.retryTransfer()).toEqual(receipt);expect(desk.pending).toBe(false);expect(sent).toHaveLength(2);expect(sent[1]!.init.body).toBe(sent[0]!.init.body);expect(sent[1]!.init.headers).toEqual(sent[0]!.init.headers);expect(sent[0]!.init.method).toBe('POST');expect(sent[0]!.init).toMatchObject({cache:'no-store',credentials:'omit',redirect:'error'});desk.disconnect();
});
it('keeps mismatched or malformed success pending and clears only definitive original 4xx failures',async()=>{
 for(const patch of [{ticket_id:'foreign'},{order_id:'foreign'},{from_actor:'other'},{to_actor:'other'},{to_ticket_revision:9},{scope:'NEW_AUTHORITY'},{transferred_at:'2026-02-30T01:00:00.000Z'},{reason:'must-not-return'}]){
  const desk=new SupportDeskClient(async()=>Response.json({data:{...receipt,...patch}}));desk.connect('synthetic');await expect(desk.transfer(scope.ticketId,scope.orderId,scope.fromActor,body)).rejects.toMatchObject({code:'MANAGEMENT_RESPONSE_INVALID'});expect(desk.pending).toBe(true);desk.disconnect();
 }
 for(const status of [401,403,404,409,410,422]){const desk=new SupportDeskClient(async()=>Response.json({code:'EXPECTED_REFUSAL',message:'synthetic control'},{status}));desk.connect('synthetic');await expect(desk.transfer(scope.ticketId,scope.orderId,scope.fromActor,body)).rejects.toMatchObject({status});expect(desk.pending).toBe(false);desk.disconnect();}
 const desk=new SupportDeskClient(async()=>Response.json({code:'INTERNAL_ERROR',message:'unknown'},{status:500}));desk.connect('synthetic');await expect(desk.transfer(scope.ticketId,scope.orderId,scope.fromActor,body)).rejects.toMatchObject({status:500});expect(desk.pending).toBe(true);desk.disconnect();
});
it('discards old transfer replies after disconnect or new connection and never clears the newer original request',async()=>{
 const first=deferred<Response>(),second=deferred<Response>();let count=0;const desk=new SupportDeskClient(async()=>count++===0?first.promise:second.promise);desk.connect('synthetic-one');
 const stale=desk.transfer(scope.ticketId,scope.orderId,scope.fromActor,body),rejected=expect(stale).rejects.toMatchObject({code:'MANAGEMENT_ACCOUNT_CHANGED'});desk.disconnect();desk.connect('synthetic-two');const current=desk.transfer(scope.ticketId,scope.orderId,scope.fromActor,body);
 first.resolve(Response.json({data:receipt}));await rejected;expect(desk.pending).toBe(true);second.resolve(Response.json({data:receipt}));expect(await current).toEqual(receipt);expect(desk.pending).toBe(false);desk.disconnect();
});
it('covers the full actor-length domain and refuses implicit confirmation, arbitrary money/ownership, stale limits and self-handoff',()=>{
 for(let n=1;n<=128;n++){const actor='b'+'x'.repeat(n-1),input={...body,target_actor:actor};expect(transferInput(scope.ticketId,scope.orderId,scope.fromActor,input)).toEqual(input);expect(transferReceipt({...receipt,to_actor:actor},{...scope,body:input})).toEqual({...receipt,to_actor:actor});}
 for(const patch of [{acknowledge_original_scope:false},{target_actor:'staff-alpha'},{target_actor:'foreign/actor'},{reason:'短'},{reason:' padded reason long '},{expected_ticket_revision:-1},{expected_ticket_revision:2147483647},{amount_fen:1},{owner_id:'foreign'}])expect(()=>transferInput(scope.ticketId,scope.orderId,scope.fromActor,{...body,...patch} as DTO<'SupportTransferRequest'>)).toThrow();
});
