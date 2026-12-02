import type {DTO} from '../contracts/types';
import {ClientError} from './api';
export type ReplyHistoryPage=DTO<'SupportReplyHistory'>;
export interface ReplyHistoryState{status:'IDLE'|'LOADING'|'READY'|'ERROR'|'BLOCKED';items:DTO<'SupportReplyHistoryEntry'>[];asOf:number|null;legacyGap:boolean;next:string|null;error:string}
export type ReplyHistoryLoader=(cursor:string|undefined,signal:AbortSignal)=>Promise<ReplyHistoryPage>;
const empty=(status:ReplyHistoryState['status']='IDLE',error=''):ReplyHistoryState=>({status,items:[],asOf:null,legacyGap:false,next:null,error});
const keys=(value:unknown,names:string[]):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join('|')===[...names].sort().join('|');
const invalid=()=>new ClientError('SUPPORT_HISTORY_INVALID','回复记录不完整，请从原工单重新查询');
const utf8=(text:string)=>{let n=0;for(const c of text){const point=c.codePointAt(0)!;n+=point<128?1:point<2048?2:point<65536?3:4;}return n;};
export function validateReplyHistoryPage(raw:unknown,ticketId:string,before:ReplyHistoryState):ReplyHistoryPage{
 if(!keys(raw,['ticket_id','items','next_cursor','as_of_sequence','retained_entries_total','legacy_gap','coverage'])||raw.ticket_id!==ticketId||raw.coverage!=='RETAINED_STAFF_REPLIES_ONLY_NOT_FULL_TICKET_TRANSCRIPT'||typeof raw.legacy_gap!=='boolean'||!Number.isInteger(raw.as_of_sequence)||Number(raw.as_of_sequence)<0||Number(raw.as_of_sequence)>100||raw.retained_entries_total!==raw.as_of_sequence||!Array.isArray(raw.items)||raw.items.length>10||!(raw.next_cursor===null||typeof raw.next_cursor==='string'&&raw.next_cursor.length<=2048&&/^[A-Za-z0-9_-]+[.][A-Za-z0-9_-]+$/.test(raw.next_cursor)))throw invalid();
 const asOf=Number(raw.as_of_sequence),prior=before.items,continuing=before.asOf!==null;
 if(continuing&&(asOf!==before.asOf||raw.legacy_gap!==before.legacyGap))throw invalid();
 const first=continuing?(prior.at(-1)?.sequence??1)-1:asOf;
 if(raw.items.length!==Math.min(10,first))throw invalid();
 let previousRevision=continuing?prior.at(-1)?.ticket_revision:undefined;
 for(const [i,entry]of raw.items.entries()){
  if(!keys(entry,['sequence','ticket_revision','action','message','updated_at'])||entry.sequence!==first-i||typeof entry.message!=='string'||Array.from(entry.message).length<1||Array.from(entry.message).length>2000||typeof entry.updated_at!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$/.test(entry.updated_at)||!Number.isFinite(Date.parse(entry.updated_at))||new Date(entry.updated_at).toISOString()!==entry.updated_at)throw invalid();
  if(entry.action==='LEGACY_LAST_RESPONSE'){if(entry.sequence!==1||entry.ticket_revision!==null||raw.legacy_gap!==true)throw invalid();}
  else{if(!['REPLY','RESOLVE'].includes(String(entry.action))||!Number.isInteger(entry.ticket_revision)||Number(entry.ticket_revision)<1||Number(entry.ticket_revision)>2147483647||previousRevision!==undefined&&(previousRevision===null||Number(entry.ticket_revision)>=previousRevision))throw invalid();}
  previousRevision=entry.ticket_revision as number|null;
 }
 const last=raw.items.at(-1) as DTO<'SupportReplyHistoryEntry'>|undefined;
 if(Boolean(raw.next_cursor)!==Boolean(last&&last.sequence>1)||continuing&&raw.next_cursor===before.next||utf8(JSON.stringify([...prior,...raw.items]))>128000)throw invalid();
 return raw as unknown as ReplyHistoryPage;
}
/** Read-only, memory-only pages. Failed reads erase private bodies; refresh
 * restarts the original signed sequence rather than mixing snapshots. */
export class ReplyHistoryReader{
 private state=empty();private generation=0;private active=true;private disposed=false;private request:AbortController|undefined;private flight:Promise<void>|undefined;
 private listeners=new Set<()=>void>();
 constructor(readonly ticketId:string,private readonly load:ReplyHistoryLoader,private readonly live:()=>void=()=>{}){}
 get snapshot():ReplyHistoryState{return {...this.state,items:this.state.items.map(i=>({...i}))};}
 subscribe(listener:()=>void){this.listeners.add(listener);return()=>{this.listeners.delete(listener);};}
 private emit(){for(const listener of this.listeners)listener();}
 private erase(status:ReplyHistoryState['status']='IDLE',error=''){this.generation++;this.request?.abort();this.request=undefined;this.flight=undefined;this.state=empty(status,error);this.emit();}
 pause(){this.active=false;this.erase();}
 resume(){if(!this.disposed)this.active=true;}
 clear(){this.erase();}
 dispose(){this.active=false;this.disposed=true;this.erase();this.listeners.clear();}
 refresh():Promise<void>{if(!this.active||this.disposed)return Promise.resolve();this.erase();return this.read(undefined);}
 more():Promise<void>{if(!this.active||this.disposed)return Promise.resolve();if(this.flight)return this.flight;if(!this.state.next||this.state.status!=='READY')return Promise.resolve();return this.read(this.state.next);}
 private read(cursor:string|undefined):Promise<void>{
  const current=this.generation,before=this.snapshot,controller=new AbortController();this.request=controller;this.state={...this.state,status:'LOADING',error:''};this.emit();
  const work=Promise.resolve().then(async()=>{try{
   if(!this.active||this.disposed||current!==this.generation)return;this.live();const response=await this.load(cursor,controller.signal);if(!this.active||this.disposed||current!==this.generation)return;this.live();const page=validateReplyHistoryPage(response,this.ticketId,cursor?before:empty());
   this.state={status:'READY',items:[...(cursor?before.items:[]),...page.items.map(i=>({...i}))],asOf:page.as_of_sequence,legacyGap:page.legacy_gap,next:page.next_cursor,error:''};
  }catch(error){if(!this.active||this.disposed||current!==this.generation)return;const code=error instanceof ClientError?error.code:'',status=error instanceof ClientError?error.status:0,blocked=[401,403,404,410].includes(status)||['ACCOUNT_CHANGED','MANAGEMENT_ACCOUNT_CHANGED','SESSION_REQUIRED','MANAGEMENT_LOGIN_REQUIRED','PAGE_HIDDEN'].includes(code);
   this.state=empty(blocked?'BLOCKED':'ERROR',blocked?'当前回复已不可查看，请返回原工单核对账户或隐私状态。':code==='INVALID_CURSOR'?'本次分页已失效，请重新查看回复；已加载内容已清空。':code==='SUPPORT_HISTORY_INVALID'?'回复记录未通过完整性核对，请重新查看原工单。':'暂时无法读取回复，已清空本次内容。请重新查看，不会提交或改写工单。');
  }finally{if(current===this.generation){this.request=undefined;this.flight=undefined;this.emit();}}});
  this.flight=work;return work;
 }
}
