import React,{useState} from 'react';
import type {DTO} from '../shared/contracts/types';
import type {SupportDeskClient} from '../shared/client/support-desk';
import './support-transfer.css';
export function SupportTransferPanel({desk,detail,busy,pending,run,onTransferred}:{desk:SupportDeskClient;detail:DTO<'ManagedSupportDetail'>;busy:boolean;pending:boolean;run:(work:()=>Promise<void>)=>Promise<void>;onTransferred:(receipt:DTO<'SupportTransferReceipt'>)=>Promise<void>}){
 const [target,setTarget]=useState(''),[reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false);const locked=busy||pending,valid=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(target)&&target!==detail.summary.assigned_actor&&Array.from(reason.trim()).length>=10&&Array.from(reason.trim()).length<=1000;
 if(detail.transfer_access!==true)return null;
 return <section className='support-transfer' aria-label='转派原工单'><div className='support-transfer-heading'><h3>转派原工单</h3><span>仅变更接手人</span></div><p>由指定客服继续核对这条工单。回复记录保留，不会重新制作、退款或增加费用；目标权限由服务器复验。</p>
  <label htmlFor={'transfer-target-'+detail.summary.ticket_id}>目标客服标识</label><input id={'transfer-target-'+detail.summary.ticket_id} autoComplete='off' spellCheck={false} maxLength={128} disabled={locked} value={target} onChange={e=>{setTarget(e.target.value);setConfirmed(false);}} placeholder='输入独立配置的客服标识'/>
  <label htmlFor={'transfer-reason-'+detail.summary.ticket_id}>转派核对理由</label><textarea id={'transfer-reason-'+detail.summary.ticket_id} maxLength={1000} disabled={locked} value={reason} onChange={e=>{setReason(e.target.value);setConfirmed(false);}} placeholder='填写10至1000字交接说明，请勿填写密码或完整支付凭证'/>
  <div className='support-transfer-check'><input id={'transfer-confirm-'+detail.summary.ticket_id} type='checkbox' disabled={locked||!valid} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/><label htmlFor={'transfer-confirm-'+detail.summary.ticket_id}>我已核对目标客服 {target||'（未填写）'} 和原工单版本 {detail.summary.revision}，确认仅转派此工单。</label></div>
  <button disabled={locked||!valid||!confirmed} onClick={()=>void run(async()=>{const receipt=await desk.transfer(detail.summary.ticket_id,detail.summary.order_id,detail.summary.assigned_actor!,{expected_ticket_revision:detail.summary.revision,target_actor:target,reason:reason.trim(),acknowledge_original_scope:true});setTarget('');setReason('');setConfirmed(false);await onTransferred(receipt);})}>确认转派原工单</button>
  {pending&&desk.pendingKind==='TRANSFER'&&<p role='status'>原转派回执未确认，内容已锁定。请使用上方“继续确认原操作”，不能改目标或另建请求。</p>}
 </section>;
}
export function SupportTransferOutcome({receipt,checking,onRefresh}:{receipt:DTO<'SupportTransferReceipt'>;checking:boolean;onRefresh:()=>void}){
 return <section className='support-transfer-outcome' role='status' aria-label='原转派回执'><h3>原转派已确认</h3><p>那次转派：{receipt.from_actor} → {receipt.to_actor}</p><small>回执 {receipt.transfer_id}<br/>原工单 {receipt.ticket_id} · 版本 {receipt.from_ticket_revision} → {receipt.to_ticket_revision}<br/>{new Date(receipt.transferred_at).toLocaleString()}</small><p>这是历史动作回执，不代表当前接手人。当前状态请重新读取原工单；不会重发转派。</p><button className='quiet' disabled={checking} onClick={onRefresh}>重新读取当前工单</button></section>;
}
