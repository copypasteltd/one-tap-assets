import React,{useEffect,useRef,useState}from'react';
import type{SupportDeskClient}from'../shared/client/support-desk';import type{DTO}from'../shared/contracts/types';import type{TracePage}from'../shared/client/order-trace';import{ClientError}from'../shared/client/api';import'./support-trace.css';
const sourceNames:Record<string,string>={PLAN:'原计划',QUOTE:'原报价',ORDER:'订单',SNAPSHOT:'执行快照',SNAPSHOT_SHOT:'冻结镜头',SHOT:'镜头记录',SCENE:'场景记录',REFERENCE:'参考记录',JOB:'制作任务',REVISION:'修改请求',STAGE:'执行阶段',PROVIDER:'供应商请求',RESERVATION:'费用预留',REVISION_BUDGET:'修改预算',REVISION_RESERVATION:'修改费用预留',INFERENCE:'推理请求',INSTANCE:'执行实例',RUN:'角色运行',TOOL:'受控工具',MEDIA:'媒体操作',ARTIFACT:'文件记录',QC:'技术核验',REVIEW_PACKET:'复核材料',REVIEW_REPORT:'复核报告',MANIFEST:'交付清单',PAYMENT:'原付款',PAYMENT_EVENT:'付款事件',REFUND:'原退款',LEDGER:'资金账项',REPAIR:'候选修复',STORAGE_WRITE:'私有写入',ERASURE:'删除回执',CLEANUP:'释放回执',OUTBOX:'异步事件',SUPPORT:'支持工单',AUDIT:'原审计'};
const bases:Record<string,string>={ORDER_PRICE:'订单原价',QUOTE_PRICE:'报价金额',PAYMENT_AMOUNT:'付款金额',REFUND_AMOUNT:'退款金额',LEDGER_MOVEMENT:'资金账项金额',RESERVED_CEILING:'预留上限，非已用费用',REVISION_CEILING:'修改额度上限，非新增扣费',RUN_SPENT:'运行已记费用',REPAIR_CEILING:'原修复上限，非新增扣费'};
export function SupportOrderTrace({desk,detail,locked,run,onUnavailable}:{desk:SupportDeskClient;detail:DTO<'ManagedSupportDetail'>;locked:boolean;run:(fn:()=>Promise<void>)=>Promise<void>;onUnavailable:()=>void}){
 const[page,setPage]=useState<TracePage>(),[loading,setLoading]=useState(false),[error,setError]=useState('');const epoch=useRef(0),alive=useRef(true),active=useRef<AbortController>();const busy=locked||loading;
 function clear(){epoch.current++;active.current?.abort();setPage(undefined);setLoading(false);setError('');}
 useEffect(()=>{alive.current=true;const hide=()=>{if(document.visibilityState==='hidden')clear();};document.addEventListener('visibilitychange',hide);return()=>{alive.current=false;epoch.current++;active.current?.abort();document.removeEventListener('visibilitychange',hide);};},[]);
 async function read(more=false){if(busy||detail.order_trace_access!==true)return;const previous=more?page:undefined;clear();const current=epoch.current,c=new AbortController();active.current=c;setLoading(true);await run(async()=>{try{
 const fresh=await desk.detail(detail.summary.ticket_id);if(!alive.current||epoch.current!==current||c.signal.aborted)return;
 if(fresh.summary.ticket_id!==detail.summary.ticket_id||fresh.summary.order_id!==detail.summary.order_id)throw new ClientError('MANAGEMENT_RESPONSE_INVALID','原工单关联发生变化，请重新核对。');
 if(!fresh.summary.content_available||fresh.order_trace_access!==true)throw new ClientError('MANAGEMENT_FORBIDDEN','原工单内容或追踪权限已不可用。',403);
 const next=await desk.orderTrace(detail.summary.order_id,previous,c.signal);if(!alive.current||epoch.current!==current||c.signal.aborted)return;setPage(previous?{...next,events:[...previous.events,...next.events]}:next);
 }catch(e){if(!alive.current||epoch.current!==current||c.signal.aborted)return;setPage(undefined);setError(e instanceof Error?e.message:'追踪读取失败，请重新读取。');if(e instanceof ClientError&&[401,403,404,410].includes(e.status))onUnavailable();}
 finally{if(alive.current&&epoch.current===current)setLoading(false);}});}
 if(detail.order_trace_access!==true)return null;
 return<section className='support-trace' aria-label='原订单脱敏追踪' aria-busy={loading}><div className='support-trace-heading'><h3>原订单脱敏追踪</h3><span>只读元数据</span></div><p>仅查看原订单已保留的编号、关联、状态、时点和费用用途。不是完整历史或跨页快照；UNKNOWN 仍待核对，不代表免费或已结算。</p>
 <div className='support-trace-actions'><button className='quiet' disabled={busy} onClick={()=>void read(false)}>{loading?'正在读取追踪…':page?'刷新原订单追踪':'读取原订单追踪'}</button>{page&&<button className='quiet' disabled={busy} onClick={clear}>收起追踪记录</button>}</div>
 {error&&<p role='alert'>{error}</p>}{page&&<><p className='support-trace-coverage'>已载入 {page.events.length} 条 · 当前状态观测于 <time>{page.observed_at}</time><br/>本轮创建时间上界 <time>{page.page_started_at}</time><br/>冻结镜头：{page.coverage.snapshot_shots==='AVAILABLE'?'可读编号与帧号':'未提供或已脱敏，不推测还原'}。历史完整性：未证实。</p>
 {!page.events.length&&<p>当前没有可展示的已保留记录；这不证明原订单没有发生过其他动作。</p>}
 <ol className='support-trace-list'>{page.events.map(e=><li key={e.event_id}><div className='support-trace-heading'><strong>{sourceNames[e.source]}</strong><span>{e.state??'状态未记录'}</span></div><p><time>{e.occurred_at}</time> · {e.time_basis==='INHERITED_PARENT'?'沿用父记录时点':e.time_basis==='AUDIT_OCCURRED'?'原审计发生时点':'记录创建时点'}</p>
 <p>阶段／用途：{e.phase??'未记录'} · {e.kind}{e.attempt!==null?' · 尝试 '+e.attempt:''}</p>
 {e.state==='UNKNOWN'&&<p className='support-trace-unknown'>UNKNOWN：原结果或费用尚未确认，只能继续核对原记录。</p>}
 {e.amount!==null&&<p className='support-trace-amount'>{bases[e.amount_basis!]??'金额'}：<strong>{e.amount}</strong> {e.amount_unit==='MICRO'?'微元（CNY）':'分（CNY）'}；不同用途不相加。</p>}
 {e.shot_id!==null&&<p>镜头 {e.shot_id}{e.start_frame!==null&&e.end_frame!==null?' · 帧 '+e.start_frame+' — '+e.end_frame:''}</p>}
 <details><summary>查看关联编号</summary><dl><dt>原记录</dt><dd>{e.record_id}</dd><dt>关联引用</dt><dd>{e.relation_ref}</dd><dt>父关联</dt><dd>{e.parent_ref??'未记录'}</dd><dt>追踪标识</dt><dd>{e.trace_id}（{e.trace_id_origin==='ORIGINAL_AUDIT'?'原审计标识':'记录关联标识'}）</dd><dt>当前更新时间</dt><dd>{e.updated_at??'未记录'}</dd></dl></details></li>)}</ol>
 {page.next_cursor?(page.events.length<=180?<button className='quiet' disabled={busy} onClick={()=>void read(true)}>加载更早追踪</button>:<p role='status'>本轮最多显示200条，仍有更早记录；这不表示历史读取完毕。</p>):<p role='status'>当前分页没有更早记录；不代表完整历史，迟提交、回填或隐私清理可能改变后续查询。</p>}</>}
 </section>;
}
