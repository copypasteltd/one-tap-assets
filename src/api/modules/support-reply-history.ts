import type {DTO} from '../../shared/contracts/types.js';
import {requireThat} from '../lib/errors.js';
import {validate} from '../lib/validation.js';
export const REPLY_HISTORY_VERSION='YPCC-PRIVATE-STAFF-REPLY-HISTORY-1' as const;
export const REPLY_HISTORY_LIMIT=100,REPLY_HISTORY_BYTES=128000;
export interface ReplyHistory{version:typeof REPLY_HISTORY_VERSION;legacy_gap:boolean;entries:DTO<'SupportReplyHistoryEntry'>[]}
const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
function validateHistory(history:ReplyHistory,latest:unknown,revision:number):ReplyHistory{
 requireThat(plain(history)&&Object.keys(history).length===3&&history.version===REPLY_HISTORY_VERSION&&typeof history.legacy_gap==='boolean'&&Array.isArray(history.entries)&&history.entries.length<=REPLY_HISTORY_LIMIT&&Buffer.byteLength(JSON.stringify(history))<=REPLY_HISTORY_BYTES,'SUPPORT_REPLY_HISTORY_INVALID','原回复历史结构或容量无效，不能覆盖或抽稀',503);
 for(const[i,e]of history.entries.entries()){
  validate('SupportReplyHistoryEntry',e,true);requireThat(e.sequence===i+1&&new Date(e.updated_at).toISOString()===e.updated_at&&(e.action==='LEGACY_LAST_RESPONSE'?i===0&&e.ticket_revision===null&&history.legacy_gap:e.ticket_revision!==null&&e.ticket_revision>0&&e.ticket_revision<=revision&&(!i||history.entries[i-1]!.ticket_revision===null||e.ticket_revision>history.entries[i-1]!.ticket_revision!)),
   'SUPPORT_REPLY_HISTORY_INVALID','原回复历史序号、版本或时间不一致',503);
 }
 if(history.entries.length){const last=history.entries.at(-1)!;requireThat(plain(latest)&&latest.message===last.message&&latest.updated_at===last.updated_at,'SUPPORT_REPLY_HISTORY_INVALID','最新回复与已保留历史不一致',503);}
 else requireThat(latest===undefined||latest===null,'SUPPORT_REPLY_HISTORY_INVALID','回复历史缺少当前正文',503);
 return history;
}
/** No backfill. When old history was never captured, only the surviving latest
 * response can be projected, explicitly labelled as a legacy fragment. */
export function retainedReplyHistory(privateData:Record<string,unknown>,revision:number):ReplyHistory{
 if(privateData.reply_history!==undefined)return validateHistory(privateData.reply_history as ReplyHistory,privateData.response,revision);
 const latest=privateData.response;if(latest===undefined||latest===null)return{version:REPLY_HISTORY_VERSION,legacy_gap:revision>0,entries:[]};
 requireThat(plain(latest)&&typeof latest.message==='string'&&typeof latest.updated_at==='string','SUPPORT_REPLY_HISTORY_INVALID','原最后回复无效，不能重建历史',503);
 return validateHistory({version:REPLY_HISTORY_VERSION,legacy_gap:true,entries:[{sequence:1,ticket_revision:null,action:'LEGACY_LAST_RESPONSE',message:latest.message,updated_at:latest.updated_at}]},latest,revision);
}
export function initializeReplyHistory(privateData:Record<string,unknown>):ReplyHistory{
 return privateData.reply_history===undefined&&privateData.response===undefined?{version:REPLY_HISTORY_VERSION,legacy_gap:false,entries:[]}:retainedReplyHistory(privateData,0);
}
export function appendReplyHistory(privateData:Record<string,unknown>,revision:number,action:'REPLY'|'RESOLVE',message:string,now:string):ReplyHistory{
 const old=retainedReplyHistory(privateData,revision);requireThat(old.entries.length<REPLY_HISTORY_LIMIT,'SUPPORT_REPLY_HISTORY_LIMIT','原工单回复历史已达100条安全容量，不能覆盖旧消息继续追加',422);
 const history={...old,entries:[...old.entries,{sequence:old.entries.length+1,ticket_revision:revision+1,action,message,updated_at:now}]};
 requireThat(Buffer.byteLength(JSON.stringify(history))<=REPLY_HISTORY_BYTES,'SUPPORT_REPLY_HISTORY_LIMIT','原工单回复历史超过安全字节容量，不能丢弃旧消息',422);
 return validateHistory(history,{message,updated_at:now},revision+1);
}
