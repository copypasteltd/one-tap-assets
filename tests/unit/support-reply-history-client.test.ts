import {it,expect,vi} from 'vitest';
import {ReplyHistoryReader,type ReplyHistoryPage,type ReplyHistoryState} from '../../src/shared/client/support-reply-history';
import {ClientError,ApiClient} from '../../src/shared/client/api';
import {SupportDeskClient} from '../../src/shared/client/support-desk';
const at='2026-12-02T12:00:00.000Z',ticket='ticket_original';
function makePage(total:number,before=total+1,legacy=false):ReplyHistoryPage{
 const first=before-1,items=Array.from({length:Math.min(10,first)},(_,i)=>{const sequence=first-i;return{sequence,ticket_revision:legacy&&sequence===1?null:sequence+1,action:legacy&&sequence===1?'LEGACY_LAST_RESPONSE' as const:'REPLY' as const,message:'私有回复'+sequence,updated_at:at};});
 return{ticket_id:ticket,items,next_cursor:first>10?'cursor_'+(first-9)+'.signature':null,as_of_sequence:total,retained_entries_total:total,legacy_gap:legacy,coverage:'RETAINED_STAFF_REPLIES_ONLY_NOT_FULL_TICKET_TRANSCRIPT'};
}
const deferred=<T>()=>{let resolve!:(v:T)=>void,reject!:(e:unknown)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
it('traverses every bounded count without gaps/duplicates, keeps legacy markers and starts refresh at current sequence',async()=>{
 for(let count=0;count<=100;count++)for(const legacy of [false,true]){let calls=0;const reader=new ReplyHistoryReader(ticket,async c=>{calls++;const before=c?Number(c.split('.')[0]!.split('_')[1]):count+1;return makePage(count,before,legacy);});
  await reader.refresh();while(reader.snapshot.next)await reader.more();expect(reader.snapshot.status).toBe('READY');expect(reader.snapshot.items.map(i=>i.sequence)).toEqual(Array.from({length:count},(_,i)=>count-i));expect(calls).toBe(Math.max(1,Math.ceil(count/10)));expect(reader.snapshot.legacyGap).toBe(legacy);reader.dispose();
 }
 const original=makePage(12);let total=12;const reader=new ReplyHistoryReader(ticket,async()=>makePage(total));await reader.refresh();total=2;await reader.refresh();expect(reader.snapshot.items).toHaveLength(2);expect(reader.snapshot.asOf).toBe(2);expect(original.items).toHaveLength(10);
});
it('shares pending load-more work, aborts refresh/collapse and never publishes old late data',async()=>{
 const slow=deferred<ReplyHistoryPage>();const calls:{cursor:string|undefined;signal:AbortSignal}[]=[];const reader=new ReplyHistoryReader(ticket,(cursor,signal)=>{calls.push({cursor,signal});return cursor?slow.promise:Promise.resolve(makePage(12));});await reader.refresh();const one=reader.more(),two=reader.more();expect(one).toBe(two);await Promise.resolve();expect(calls).toHaveLength(2);
 const latest=reader.refresh();await latest;expect(calls[1]!.signal.aborted).toBe(true);slow.resolve(makePage(12,3));await one;expect(reader.snapshot.items.map(i=>i.sequence)).toEqual(makePage(12).items.map(i=>i.sequence));
 const next=deferred<ReplyHistoryPage>(),hidden=new ReplyHistoryReader(ticket,()=>next.promise),waiting=hidden.refresh();await Promise.resolve();hidden.pause();next.resolve(makePage(2));await waiting;expect(hidden.snapshot).toMatchObject({status:'IDLE',items:[],next:null});await hidden.refresh();expect(hidden.snapshot.items).toEqual([]);hidden.resume();await hidden.refresh();expect(hidden.snapshot.items).toHaveLength(2);hidden.clear();expect(hidden.snapshot.items).toEqual([]);hidden.dispose();
});
it('clears every old body and cursor on any failure, including expiry, malformed pages, permission withdrawal and account change',async()=>{
 for(const error of [new ClientError('INVALID_CURSOR','raw private error',400),new ClientError('SUPPORT_CONTENT_REVOKED','raw private error',410),new ClientError('ACCOUNT_CHANGED','raw private error',409),new Error('private network body')]){
  const reader=new ReplyHistoryReader(ticket,async cursor=>{if(cursor)throw error;return makePage(12);});await reader.refresh();await reader.more();expect(reader.snapshot.items).toEqual([]);expect(reader.snapshot.next).toBeNull();expect(reader.snapshot.error).not.toContain('raw private');expect(reader.snapshot.status).toBe(error instanceof ClientError&&[410,409].includes(error.status)?'BLOCKED':'ERROR');reader.dispose();
 }
 for(const patch of [(p:ReplyHistoryPage)=>({...p,ticket_id:'foreign'}),(p:ReplyHistoryPage)=>({...p,as_of_sequence:13,retained_entries_total:13}),(p:ReplyHistoryPage)=>({...p,items:[...p.items].reverse()}),(p:ReplyHistoryPage)=>({...p,items:p.items.slice(1)}),(p:ReplyHistoryPage)=>({...p,next_cursor:null}),(p:ReplyHistoryPage)=>({...p,items:p.items.map((e,i)=>i?e:{...e,updated_at:'2026-02-30T12:00:00.000Z'})}),(p:ReplyHistoryPage)=>({...p,private:'not permitted'})]){
  const reader=new ReplyHistoryReader(ticket,async()=>patch(makePage(12)) as ReplyHistoryPage);await reader.refresh();expect(reader.snapshot.status).toBe('ERROR');expect(reader.snapshot.items).toEqual([]);
 }
});
it('refuses mixed page snapshots, wrong legacy versions and stops before sending when hidden or identity changes',async()=>{
 const reader=new ReplyHistoryReader(ticket,async c=>c?makePage(13,3):makePage(12));await reader.refresh();await reader.more();expect(reader.snapshot.items).toEqual([]);expect(reader.snapshot.status).toBe('ERROR');
 let actor='first',calls=0;const late=deferred<ReplyHistoryPage>(),bound=new ReplyHistoryReader(ticket,()=>{calls++;return late.promise;},()=>{if(actor!=='first')throw new ClientError('ACCOUNT_CHANGED','changed');});const pending=bound.refresh();await Promise.resolve();actor='second';late.resolve(makePage(1));await pending;expect(bound.snapshot.status).toBe('BLOCKED');expect(bound.snapshot.items).toEqual([]);bound.dispose();await bound.refresh();expect(calls).toBe(1);
 const never=vi.fn(async()=>makePage(1)),hidden=new ReplyHistoryReader(ticket,never);hidden.pause();await hidden.refresh();expect(never).not.toHaveBeenCalled();hidden.dispose();
});
it('uses read-only management GET with encoded signed cursor and propagates cancellation without changing uncertain writes',async()=>{
 const sent:{url:string;init:RequestInit}[]=[];let hold=false,finish!:(r:Response)=>void;
 const desk=new SupportDeskClient(async(url,init)=>{sent.push({url:String(url),init:init!});if(hold)return new Promise(done=>{finish=done;});return Response.json({data:makePage(12)});});desk.connect('synthetic-token');const result=await desk.replyHistory(ticket,'cursor_12.signature');expect(result.as_of_sequence).toBe(12);expect(sent[0]!.url).toContain('/reply-history?limit=10&cursor=cursor_12.signature');expect(sent[0]!.init).toMatchObject({method:'GET',credentials:'omit',redirect:'error',cache:'no-store'});expect(sent[0]!.init.body).toBeUndefined();expect(desk.pending).toBe(false);
 hold=true;const signal=new AbortController(),pending=desk.replyHistory(ticket,undefined,signal.signal);signal.abort();expect(sent[1]!.init.signal!.aborted).toBe(true);desk.disconnect();finish(Response.json({data:makePage(1)}));await expect(pending).rejects.toMatchObject({code:'MANAGEMENT_ACCOUNT_CHANGED'});
});
it('publishes no identity data and invalidates memory on logout or same-account reauthentication',async()=>{
 const api=new ApiClient('https://test.invalid',async()=>({status:200,headers:{},data:{data:makePage(1)}}));const session={user_id:'buyer',access_token:'synthetic-session',token_type:'Bearer' as const,expires_at:'2099-01-01T00:00:00.000Z'};api.setSession(session);const initial=api.identityVersion,reader=new ReplyHistoryReader(ticket,async()=>makePage(1));const notify=vi.fn(()=>reader.pause()),stop=api.observeIdentity(notify);await reader.refresh();api.setSession({...session});expect(api.identityVersion).toBe(initial+1);expect(reader.snapshot.items).toEqual([]);expect(notify).toHaveBeenCalledOnce();stop();api.setSession(null);expect(notify).toHaveBeenCalledOnce();reader.dispose();
});
