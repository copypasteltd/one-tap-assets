import React,{useEffect,useRef,useState} from 'react';
import type {DTO} from '../shared/contracts/types';
import type {SupportDeskClient} from '../shared/client/support-desk';
import {ClientError} from '../shared/client/api';
import {laborLocalInput} from '../shared/client/support-labor-record';
import {laborMoney,laborDurationText} from '../shared/client/support-labor-summary';
import './support-labor.css';
import {SupportLaborReview} from './support-labor-review';
const names:Record<string,string>={TICKET_SUPPORT:'工单支持',FACT_ERROR_REVIEW:'事实错误核对',PLATFORM_REPAIR_SUPPORT:'已关联平台纠错支持'};
const states:Record<string,string>={PENDING:'待独立复核',APPROVED:'已批准',REJECTED:'已驳回',VOIDED:'已作废'};
export function SupportLaborPanel({desk,detail,locked,run,onRecorded,onReviewed,onUnavailable}:{desk:SupportDeskClient;detail:DTO<'ManagedSupportDetail'>;locked:boolean;run:(fn:()=>Promise<void>)=>Promise<void>;onRecorded:(r:DTO<'SupportLaborRecord'>)=>Promise<void>;onReviewed:(r:DTO<'SupportLaborRecord'>)=>Promise<void>;onUnavailable:()=>void}){
 const [context,setContext]=useState<DTO<'SupportLaborContext'>>(),[list,setList]=useState<DTO<'SupportLaborList'>>(),[selected,setSelected]=useState(''),[start,setStart]=useState(''),[end,setEnd]=useState(''),[ack,setAck]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const epoch=useRef(0),alive=useRef(true),active=useRef<AbortController>(),scope={ticketId:detail.summary.ticket_id,orderId:detail.summary.order_id};
 function clear(){epoch.current++;active.current?.abort();setContext(undefined);setList(undefined);setSelected('');setStart('');setEnd('');setAck(false);setBusy(false);setError('');}
 useEffect(()=>{alive.current=true;const hide=()=>{if(document.visibilityState==='hidden')clear();};document.addEventListener('visibilitychange',hide);return()=>{alive.current=false;epoch.current++;active.current?.abort();document.removeEventListener('visibilitychange',hide);};},[]);
 async function read(kind:'CONTEXT'|'LIST',more=false){
  if(locked||busy)return;const previous=more?list:undefined;clear();const current=epoch.current,c=new AbortController();active.current=c;setBusy(true);
  await run(async()=>{try{
   const fresh=await desk.detail(scope.ticketId);if(!alive.current||epoch.current!==current||c.signal.aborted)return;
   if(fresh.summary.order_id!==scope.orderId||!fresh.summary.content_available||(kind==='CONTEXT'?fresh.labor_record_access!==true:fresh.labor_read_access!==true))throw new ClientError('MANAGEMENT_FORBIDDEN','原工时权限或内容已不可用。',403);
   if(kind==='CONTEXT'){
    if(fresh.summary.revision!==detail.summary.revision||fresh.summary.assigned_actor!==detail.summary.assigned_actor)throw new ClientError('SUPPORT_REVISION_CHANGED','工单已更新，请刷新原工单后核对工时范围。',409);
    const value=await desk.laborContext({...scope,actor:detail.summary.assigned_actor!,revision:detail.summary.revision},c.signal);
    if(alive.current&&epoch.current===current&&!c.signal.aborted)setContext(value);
   }else{
    const value=await desk.laborList(scope,previous,c.signal);if(alive.current&&epoch.current===current&&!c.signal.aborted)setList(previous?{...value,items:[...previous.items,...value.items]}:value);
   }
  }catch(e){if(!alive.current||epoch.current!==current||c.signal.aborted)return;setContext(undefined);setList(undefined);setError(e instanceof Error?e.message:'读取未完成，请重新核对。');if(e instanceof ClientError&&[401,403,404,410].includes(e.status))onUnavailable();}
  finally{if(alive.current&&epoch.current===current)setBusy(false);}});
 }
 const rate=context?.rates.find(r=>r.rate_id===selected);let input:DTO<'SupportLaborRecordRequest'>|undefined,cost:string|undefined;
 try{if(context&&rate){const from=laborLocalInput(start),to=laborLocalInput(end),duration=Date.parse(to)-Date.parse(from),now=Date.now();if(duration>0&&duration<=28800000&&Date.parse(to)<=now&&now-Date.parse(to)<=7*86400000&&from>=context.earliest_started_at&&from>=rate.effective_from&&to<=rate.effective_until){input={expected_ticket_revision:context.ticket_revision,rate_id:rate.rate_id,work_kind:rate.work_kind,started_at:from,ended_at:to,expected_ratebook_sha256:context.ratebook_sha256};cost=((BigInt(duration)*BigInt(rate.hourly_rate_micro)+3599999n)/3600000n).toString();}}}catch{}
 const disabled=locked||busy;
 async function submit(){if(!input||!rate||!ack||disabled)return;const body=input,hourly=rate.hourly_rate_micro,current=epoch.current;await run(async()=>{let value:DTO<'SupportLaborRecord'>;try{value=await desk.recordLabor(scope,body,hourly);}catch(e){if(!alive.current||epoch.current!==current)return;if(e instanceof ClientError&&e.status>=400&&e.status<500){clear();setError('原登记已明确拒绝，请重新读取范围与费率后核对。');if([401,403,404,410].includes(e.status))onUnavailable();}throw e;}if(!alive.current||epoch.current!==current)return;clear();await onRecorded(value);});}
 if(detail.labor_read_access!==true&&detail.labor_record_access!==true)return null;
 return <section className='support-labor' aria-label='原工单已记录工时' aria-busy={busy}>
  <div className='support-labor-heading'><h3>原工单已记录工时</h3><span>员工申报 · 独立复核</span></div>
  <p>只登记原工单已有审计的工作时段。不是自动观测劳动，也不扣买家费用；登记成功后仍须独立复核。</p>
  <div className='support-labor-actions'>
   {detail.labor_read_access===true&&<button className='quiet' disabled={disabled} onClick={()=>void read('LIST')}>读取已保留工时</button>}
   {detail.labor_record_access===true&&<button className='quiet' disabled={disabled} onClick={()=>void read('CONTEXT')}>核对登记范围与费率</button>}
   {(context||list)&&<button className='quiet' disabled={disabled} onClick={clear}>收起工时内容</button>}
  </div>
  {busy&&<p role='status'>正在核对原工单工时…</p>}{error&&<p role='alert'>{error}</p>}
  {list&&<><p>已载入 {list.items.length} 条原记录。状态是读取时观测，不是跨页历史快照；金额不能代表完整人工成本。</p>
   <ol className='support-labor-records'>{list.items.map(r=><li key={r.labor_id}><strong>{names[r.work_kind]} · {states[r.state]}</strong><p>{r.labor_id}<br/>{r.started_at} — {r.ended_at}<br/>{laborDurationText(String(r.duration_ms))}</p><p>登记金额 ¥ {laborMoney(r.cost_micro)} · 每小时 ¥ {laborMoney(r.hourly_rate_micro)}</p><details><summary>核对原费率摘要</summary><p>费率 {r.rate_id}<br/>费率表 {r.ratebook_sha256}<br/>登记于 {r.created_at}</p></details>{detail.labor_review_access===true&&<SupportLaborReview desk={desk} record={r} locked={disabled} run={run} onReviewed={onReviewed} onUnavailable={onUnavailable}/>}</li>)}</ol>
   {!list.items.length&&<p>原工单当前没有已保留的工时记录，不据此推断没有人工工作。</p>}
   {list.next_cursor?(list.items.length<=90?<button className='quiet' disabled={disabled} onClick={()=>void read('LIST',true)}>加载更早工时</button>:<p>本轮最多显示100条，仍有更早记录；不代表历史完整。</p>):<p>当前没有下一页，不代表完整实际劳动已经采集。</p>}
  </>}
  {context&&<><p>原接手人 {context.assigned_actor} · 工单版本 {context.ticket_revision}<br/>最早登记起点 {context.earliest_started_at}<br/>读取于 {context.observed_at}</p>
   <label htmlFor={'labor-rate-'+scope.ticketId}>固定费率</label><select id={'labor-rate-'+scope.ticketId} disabled={disabled} value={selected} onChange={e=>{setSelected(e.target.value);setAck(false);}}><option value=''>请选择已固定的费率</option>{context.rates.map(r=><option key={r.rate_id} value={r.rate_id}>{names[r.work_kind]} · {r.rate_id} · ¥ {laborMoney(r.hourly_rate_micro)}/小时</option>)}</select>
   {!context.rates.length&&<p>当前没有覆盖原工作范围的固定费率，请先由获授权人员核对配置。</p>}
   {rate&&<p>费率覆盖 {rate.effective_from} — {rate.effective_until}<br/>表摘要 {context.ratebook_sha256}</p>}
   <label htmlFor={'labor-start-'+scope.ticketId}>实际申报开始时间</label><input id={'labor-start-'+scope.ticketId} type='datetime-local' step='0.001' disabled={disabled} value={start} onChange={e=>{setStart(e.target.value);setAck(false);}}/>
   <label htmlFor={'labor-end-'+scope.ticketId}>实际申报结束时间</label><input id={'labor-end-'+scope.ticketId} type='datetime-local' step='0.001' disabled={disabled} value={end} onChange={e=>{setEnd(e.target.value);setAck(false);}}/>
   <p>按本设备时区输入，提交使用完整UTC毫秒时间。限过去7天、单次1毫秒至8小时，不能早于原接手范围；原服务器仍核对审计及跨工单重叠。</p>
   {input&&cost?<p className='support-labor-estimate'>登记预估 ¥ {laborMoney(cost)} · {laborDurationText(String(Date.parse(input.ended_at)-Date.parse(input.started_at)))}<br/>这不是已批准成本；费率变化会拒绝新登记。</p>:<p>请在原接手与费率覆盖内填写完整有效时段。</p>}
   <div className='support-labor-check'><input type='checkbox' id={'labor-ack-'+scope.ticketId} disabled={disabled||!input} checked={ack} onChange={e=>setAck(e.target.checked)}/><label htmlFor={'labor-ack-'+scope.ticketId}>我已核对原工单、实际申报时段和固定费率，确认不重复申报；审计仅为操作证据，不是连续劳动证明。</label></div>
   <button disabled={disabled||!input||!ack} onClick={()=>void submit()}>确认登记原工时</button>
  </>}
  {desk.pendingKind==='LABOR_RECORD'&&<p role='status'>原工时回执未确认，请使用上方“继续确认原操作”；原时间、费率与请求编号保持，不要另建记录。</p>}
 </section>;
}
export function SupportLaborOutcome({value,review=false,checking,onRefresh}:{value:DTO<'SupportLaborRecord'>;review?:boolean;checking:boolean;onRefresh:()=>void}){return <section className='support-labor-outcome' role='status' aria-label={review?'原工时复核回执':'原工时登记回执'}><h3>{review?'原工时复核请求已确认':'原工时登记已确认'}</h3><p>{value.labor_id} · {states[value.state]}<br/>{value.started_at} — {value.ended_at}<br/>原工单 {value.ticket_id}<br/>登记金额 ¥ {laborMoney(value.cost_micro)}</p><p>{review?'这是原复核请求回执，当前记录状态另列；不是工资支付或完整人工成本。':'这是原登记回执，不代表独立批准、工资支付或完整人工成本。'}当前状态请主动读取原工单已保留记录；重查失败不能重复登记。</p><button className='quiet' disabled={checking} onClick={onRefresh}>重新读取原工单</button></section>;}
