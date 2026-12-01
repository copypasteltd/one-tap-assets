import {it,expect} from 'vitest';
import {PrivacyDeletionTracker} from '../../src/shared/client/privacy-deletion';
import {ClientSession} from '../../src/shared/client/session';
import type {HostPort} from '../../src/shared/platform/ports';
import type {DTO} from '../../src/shared/contracts/types';
function fixture(){
 const records=new Map<string,unknown>(),calls:{method:string;key:string;url:string}[]=[];let lose=false;let state:DTO<'PrivacyDeletionState'>='REQUESTED';let hold:(()=>Promise<void>)|undefined;
 const reply=():DTO<'PrivacyDeletion'>=>({deletion_id:'deletion_'+'a'.repeat(32),state,created_at:'2026-12-01T00:00:00Z',retained_categories:['交易'],limitations:['备份边界']});
 const host={platform:'alipay',storage:{get:<T,>(k:string)=>structuredClone(records.get(k)??null) as T|null,set:(k:string,v:unknown)=>{records.set(k,structuredClone(v));},remove:(k:string)=>{records.delete(k);}},
 transport:async(r:{url:string;method:string;headers:Record<string,string>})=>{calls.push({method:r.method,key:r.headers['Idempotency-Key']??'',url:r.url});await hold?.();if(lose&&r.method==='POST'){lose=false;throw new Error('synthetic lost response');}return {status:200,headers:{},data:{data:reply()}};}} as HostPort;
 const client=new ClientSession(host,'https://api.example.test');const attach=(user:string)=>client.attach({user_id:user,access_token:'fixture-'+user,token_type:'Bearer',expires_at:'2099-01-01T00:00:00Z'});attach('buyer-1');
 return {client,calls,records,attach,lose:()=>{lose=true;},set:(v:DTO<'PrivacyDeletionState'>)=>{state=v;},hold:(fn:()=>Promise<void>)=>{hold=fn;}};
}
it('persists the original intent before uncertain submission and replays the identical key after reopening',async()=>{
 const f=fixture();f.lose();await expect(new PrivacyDeletionTracker(f.client).request()).rejects.toThrow();
 expect(f.calls).toHaveLength(1);expect(f.records.get('ypcc:alipay:buyer-1:privacy-deletion')).toMatchObject({version:1,deletion_id:null});
 const tracker=new PrivacyDeletionTracker(f.client);expect((await tracker.restore())?.state).toBe('REQUESTED');
 expect(f.calls[0]!.key).toBe(f.calls[1]!.key);expect(f.calls[1]!.method).toBe('POST');
 f.set('PARTIAL_BLOCKED');expect((await tracker.restore())?.state).toBe('PARTIAL_BLOCKED');expect(f.calls.at(-1)!.method).toBe('GET');
 expect(JSON.stringify(f.records.get('ypcc:alipay:buyer-1:privacy-deletion'))).not.toContain('备份边界');
});
it('keeps the old request until explicit completion and confirmation before a later account request',async()=>{
 const f=fixture(),tracker=new PrivacyDeletionTracker(f.client);await tracker.request();
 await expect(tracker.requestNew()).rejects.toMatchObject({code:'PRIVACY_REQUEST_PENDING'});
 const first=f.calls.find(c=>c.method==='POST')!.key;f.set('COMPLETED');await tracker.requestNew();
 expect(f.calls.filter(c=>c.method==='POST')).toHaveLength(2);expect(f.calls.at(-1)!.key).not.toBe(first);
});
it('rejects stale account responses and never sends another account the old deletion ID',async()=>{
 const f=fixture();let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});f.hold(()=>gate);
 const pending=new PrivacyDeletionTracker(f.client).request();f.attach('buyer-2');release();
 await expect(pending).rejects.toMatchObject({code:'ACCOUNT_CHANGED'});
 const before=f.calls.length;expect(await new PrivacyDeletionTracker(f.client).restore()).toBeNull();expect(f.calls).toHaveLength(before);
});
it('fails closed on malformed local records instead of silently creating a different deletion',async()=>{
 const f=fixture();f.records.set('ypcc:alipay:buyer-1:privacy-deletion',{version:1,request_id:'bad',deletion_id:null});
 await expect(new PrivacyDeletionTracker(f.client).request()).rejects.toMatchObject({code:'PRIVACY_RECORD_INVALID'});expect(f.calls).toHaveLength(0);
});
it('accepts concurrent replay responses only for the identical original request and result ID',async()=>{
 const f=fixture();let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});f.hold(()=>gate);
 const first=new PrivacyDeletionTracker(f.client).request(),second=new PrivacyDeletionTracker(f.client).restore();release();
 const results=await Promise.all([first,second]);expect(results[0]!.deletion_id).toBe(results[1]!.deletion_id);expect(f.calls[0]!.key).toBe(f.calls[1]!.key);
});
