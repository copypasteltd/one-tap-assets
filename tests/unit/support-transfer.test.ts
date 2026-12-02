import {it,expect} from 'vitest';
import type {Config} from '../../src/api/config';
import {verifyTransferTarget,validStaffActor} from '../../src/api/modules/support-transfer-policy';
import {validate,apiDocument,managementDocument} from '../../src/api/lib/validation';
const row=(actor='staff-target',permissions=['support:read','support:write'],token_hash='a'.repeat(64))=>({actor,permissions,token_hash});
const cfg=(value:unknown)=>({managementTokens:JSON.stringify(value)} as Config);
it('resolves only a current unique independently keyed configured read/write target without combining partial identities',()=>{
 for(const permissions of [['support:read','support:write'],['*'],['support:read','support:write','support:repair']])expect(()=>verifyTransferTarget(cfg([row('staff-target',permissions)]),'staff-target')).not.toThrow();
 for(const value of [[],[row('staff-target',['support:read'])],[row('staff-target',['support:write'])],[row(),row('staff-target',['support:write'],'b'.repeat(64))],[row(),row('different',['support:read','support:write'])]])expect(()=>verifyTransferTarget(cfg(value),'staff-target')).toThrow();
 expect(()=>verifyTransferTarget(cfg([row('staff-target',['support:read'],'a'.repeat(64)),row('staff-target',['support:write'],'b'.repeat(64))]),'staff-target')).toThrow();
 for(const raw of ['{}','null','{','x'.repeat(131073),JSON.stringify([null]),JSON.stringify([row('staff-target',['support:read','support:write'],'not-a-sha')])])expect(()=>verifyTransferTarget({managementTokens:raw} as Config,'staff-target')).toThrow();
});
it('accepts bounded stable actor identifiers across their complete length domain and rejects delimiters/control/unicode',()=>{
 for(let n=1;n<=128;n++){const actor='a'+Array.from({length:n-1},(_,i)=>'aZ09._:-'[i%8]).join('');expect(validStaffActor(actor)).toBe(true);expect(()=>verifyTransferTarget(cfg([row(actor)]),actor)).not.toThrow();}
 for(const actor of ['',':first',' actor','staff/other','staff\nother','中文客服','a'.repeat(129)])expect(validStaffActor(actor)).toBe(false);
});
it('keeps transfer strictly management-only, explicit assignment-only acknowledgement and no actor/fee/ownership override',()=>{
 const request={expected_ticket_revision:2,target_actor:'staff-target',reason:'请由指定客服继续处理原工单。',acknowledge_original_scope:true};expect(validate('SupportTransferRequest',request)).toEqual(request);
 for(const patch of [{reason:' '},{acknowledge_original_scope:false},{from_actor:'someone'},{amount_fen:1},{tenant_id:'foreign'},{order_id:'foreign'},{deadline_at:'later'}])expect(()=>validate('SupportTransferRequest',{...request,...patch})).toThrow();
 expect(apiDocument.components.schemas.SupportTransferRequest).toEqual(managementDocument.components.schemas.SupportTransferRequest);expect(apiDocument.paths['/support-tickets/{ticket_id}/transfers']).toBeUndefined();
 expect(managementDocument.paths['/support-tickets/{ticket_id}/transfers']!.post!['x-required-permission']).toBe('support:transfer');expect(managementDocument.paths['/support-tickets/{ticket_id}/process']!.post!.operationId).toBe('processSupportTicket');
});
