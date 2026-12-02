import React,{useEffect} from 'react';
import type {SupportDeskClient} from '../shared/client/support-desk';
import {useReplyHistory,replyActionText,replyCoverageText,replyLegacyText} from '../shared/ui/use-reply-history';
import '../shared/ui/support-history.css';
export function ManagedReplyHistory({desk,ticketId,locked,onUnavailable}:{desk:SupportDeskClient;ticketId:string;locked:boolean;onUnavailable:()=>void}){
 const {reader,state}=useReplyHistory(ticketId,ticketId,(cursor,signal)=>desk.replyHistory(ticketId,cursor,signal));const busy=locked||state.status==='LOADING';
 useEffect(()=>{if(state.status==='BLOCKED')onUnavailable();},[state.status,onUnavailable]);
 return <section className='support-history' aria-label='已保留的客服回复'><div className='support-history-heading'><h3>已保留的客服回复</h3><span className='support-history-badge'>只读记录</span></div><p>{replyCoverageText}</p>
  <button className='quiet' disabled={busy} onClick={()=>void reader.refresh()}>{state.status==='LOADING'?'正在读取回复…':state.asOf===null?'查看回复记录':'刷新回复记录'}</button>
  {state.error&&<p className='support-history-error' role='alert'>{state.error}</p>}
  {state.status==='READY'&&<><p className='support-history-caption'>已载入 {state.items.length} / {state.asOf} 条；新回复请刷新查看。</p>{state.legacyGap&&<p className='support-history-gap' role='status'>{replyLegacyText}</p>}
   {!state.items.length&&<p>当前没有已保留的客服回复。</p>}
   <ol className='support-history-list'>{state.items.map(item=><li className='support-history-item' key={item.sequence}><div className='support-history-meta'><strong>{replyActionText[item.action]}</strong><span>第 {item.sequence} 条</span></div><p className='support-history-body'>{item.message}</p><small>{new Date(item.updated_at).toLocaleString()}{item.ticket_revision===null?' · 原回复版本未记录':' · 工单版本 '+item.ticket_revision}</small></li>)}</ol>
   {state.next&&<button className='quiet' disabled={busy} onClick={()=>void reader.more()}>加载更早回复</button>}
  </>}
  {state.asOf!==null&&<button className='quiet' disabled={busy} onClick={()=>reader.clear()}>收起回复记录</button>}
 </section>;
}
