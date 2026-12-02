import {useEffect,useMemo,useRef,useState} from 'react';
import {ReplyHistoryReader,type ReplyHistoryLoader,type ReplyHistoryState} from '../client/support-reply-history';
export function useReplyHistory(ticketId:string,scope:string,load:ReplyHistoryLoader,live:()=>void=()=>{}){
 const source=useRef(load),access=useRef(live);source.current=load;access.current=live;
 const reader=useMemo(()=>new ReplyHistoryReader(ticketId,(cursor,signal)=>source.current(cursor,signal),()=>access.current()),[ticketId,scope]);
 const [value,setValue]=useState<{reader:ReplyHistoryReader;state:ReplyHistoryState}>(()=>({reader,state:reader.snapshot}));
 useEffect(()=>{reader.resume();const update=()=>setValue({reader,state:reader.snapshot});const unsubscribe=reader.subscribe(update);update();
  const visibility=()=>{if(document.visibilityState==='hidden')reader.pause();else reader.resume();};
  if(typeof document!=='undefined'){document.addEventListener('visibilitychange',visibility);visibility();}
  return()=>{unsubscribe();reader.pause();if(typeof document!=='undefined')document.removeEventListener('visibilitychange',visibility);};
 },[reader]);
 return{reader,state:value.reader===reader?value.state:reader.snapshot};
}
export const replyActionText={REPLY:'客服回复',RESOLVE:'标记已处理时的回复',LEGACY_LAST_RESPONSE:'旧系统保留的最后回复'};
export const replyCoverageText='仅展示已保留的客服回复；退款和素材结果以原订单为准。';
export const replyLegacyText='旧记录存在缺口，只展示仍保留的消息，不代表完整沟通历史。';
