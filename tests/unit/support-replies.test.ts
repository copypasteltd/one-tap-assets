import {it,expect} from 'vitest';
import {hash} from '../../src/api/lib/crypto';
import {appendReplyHistory,retainedReplyHistory,initializeReplyHistory,REPLY_HISTORY_VERSION} from '../../src/api/modules/support-reply-history';
it('keeps the latest projection while appending exact prefixes and never invents overwritten legacy replies',()=>{
 const legacy={response:{message:'旧系统仅保留最后一条',updated_at:'2026-12-02T00:00:00.000Z'}};const retained=retainedReplyHistory(legacy,7);expect(retained.legacy_gap).toBe(true);expect(retained.entries).toEqual([{sequence:1,ticket_revision:null,action:'LEGACY_LAST_RESPONSE',...legacy.response}]);
 expect(legacy).not.toHaveProperty('reply_history');const next=appendReplyHistory(legacy,7,'REPLY','新回复','2026-12-02T00:00:01.000Z');expect(next.entries.slice(0,1)).toEqual(retained.entries);expect(next.entries[1]).toMatchObject({sequence:2,ticket_revision:8});
 expect(initializeReplyHistory({})).toEqual({version:REPLY_HISTORY_VERSION,legacy_gap:false,entries:[]});expect(retainedReplyHistory({},4)).toMatchObject({legacy_gap:true,entries:[]});
});
it('covers the full bounded sequence domain without thinning and refuses any changed prefix/latest projection',()=>{
 let privateData:Record<string,unknown>={reply_history:initializeReplyHistory({})};
 for(let revision=0;revision<100;revision++){const old=retainedReplyHistory(privateData,revision),prefix=hash(old.entries),time=new Date(Date.parse('2026-12-02T00:00:00.000Z')+revision).toISOString(),message='回复'+revision;
  const next=appendReplyHistory(privateData,revision,revision===99?'RESOLVE':'REPLY',message,time);expect(hash(next.entries.slice(0,revision))).toBe(prefix);expect(next.entries.at(-1)!.sequence).toBe(revision+1);privateData={response:{message,updated_at:time},reply_history:next};
 }
 expect(()=>appendReplyHistory(privateData,100,'REPLY','第101条不覆盖','2026-12-02T00:00:01.000Z')).toThrowError(expect.objectContaining({code:'SUPPORT_REPLY_HISTORY_LIMIT'}));
 const changed=structuredClone(privateData);(changed.reply_history as any).entries[20].sequence=1;expect(()=>retainedReplyHistory(changed,100)).toThrow();
 expect(()=>retainedReplyHistory({...privateData,response:{message:'改写最新',updated_at:'2026-12-02T00:00:00.099Z'}},100)).toThrowError(expect.objectContaining({code:'SUPPORT_REPLY_HISTORY_INVALID'}));
});
it('refuses byte capacity and invalid retained state without modifying the old value',()=>{
 let privateData:Record<string,unknown>={reply_history:initializeReplyHistory({})};let failed=false;
 for(let n=0;n<100;n++){const time=new Date(Date.parse('2026-12-02T00:00:00.000Z')+n).toISOString(),before=hash(privateData);try{const next=appendReplyHistory(privateData,n,'REPLY','中'.repeat(2000),time);privateData={response:{message:'中'.repeat(2000),updated_at:time},reply_history:next};}catch(e){expect(e).toMatchObject({code:'SUPPORT_REPLY_HISTORY_LIMIT'});expect(hash(privateData)).toBe(before);failed=true;break;}}expect(failed).toBe(true);
 for(const invalid of [{reply_history:null},{response:{message:'text',updated_at:'invalid'}},{reply_history:{version:REPLY_HISTORY_VERSION,legacy_gap:false,entries:[]},response:{message:'missing',updated_at:'2026-12-02T00:00:00.000Z'}}])expect(()=>retainedReplyHistory(invalid,4)).toThrow();
});
