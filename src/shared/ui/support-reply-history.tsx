import React,{useEffect,useRef} from 'react';
import {useDidHide,useDidShow} from '@tarojs/taro';
import {View,Text} from '@tarojs/components';
import {Action,Notice} from './base';
import {client} from './runtime';
import {useReplyHistory,replyActionText,replyCoverageText,replyLegacyText} from './use-reply-history';
import {ClientError} from '../client/api';
import './support-history.css';
export function BuyerReplyHistory({ticketId,buyer,onUnavailable}:{ticketId:string;buyer:string;onUnavailable:()=>void}){
 const api=client().api,version=useRef(api.identityVersion),unavailable=useRef(onUnavailable);unavailable.current=onUnavailable;
 const {reader,state}=useReplyHistory(ticketId,buyer,(cursor,signal)=>client().api.call('getSupportReplyHistory',{params:{ticket_id:ticketId},query:{limit:10,...(cursor?{cursor}:{})},signal}),()=>{if(client().api.userId!==buyer||api.identityVersion!==version.current)throw new ClientError('ACCOUNT_CHANGED','账户已变化');});
 useEffect(()=>api.observeIdentity(()=>{reader.pause();unavailable.current();}),[api,reader]);
 useDidHide(()=>reader.pause());useDidShow(()=>reader.resume());
 useEffect(()=>{if(state.status==='BLOCKED')onUnavailable();},[state.status,onUnavailable]);
 if(client().api.userId!==buyer)return null;
 return <View className='support-history' aria-label='已保留的客服回复'><View className='support-history-heading'><Text className='card-title'>已保留的客服回复</Text><Text className='support-history-badge'>只读记录</Text></View>
  <Text className='secondary'>{replyCoverageText}</Text>
  <Action secondary disabled={state.status==='LOADING'} onClick={()=>void reader.refresh()}>{state.status==='LOADING'?'正在读取回复…':state.asOf===null?'查看回复记录':'刷新回复记录'}</Action>
  {state.error&&<View role='alert' className='notice notice-error'><Text>{state.error}</Text></View>}
  {state.status==='READY'&&<><Text className='caption'>已载入 {state.items.length} / {state.asOf} 条；新回复请刷新查看。</Text>{state.legacyGap&&<Notice>{replyLegacyText}</Notice>}
   {!state.items.length&&<Text className='secondary'>当前没有已保留的客服回复。</Text>}
   <View className='support-history-list'>{state.items.map(item=><View className='support-history-item' key={item.sequence}><View className='support-history-meta'><Text>{replyActionText[item.action]}</Text><Text>第 {item.sequence} 条</Text></View><Text className='support-history-body' selectable>{item.message}</Text><Text className='caption'>{new Date(item.updated_at).toLocaleString()}{item.ticket_revision===null?' · 原回复版本未记录':' · 工单版本 '+item.ticket_revision}</Text></View>)}</View>
   {state.next&&<Action secondary onClick={()=>void reader.more()}>加载更早回复</Action>}
  </>}
  {state.asOf!==null&&<Action secondary disabled={state.status==='LOADING'} onClick={()=>reader.clear()}>收起回复记录</Action>}
 </View>;
}
