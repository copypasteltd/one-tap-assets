import {requestKey} from './request-key';
import type {DTO} from '../contracts/types';
import {ClientError} from './api';
import {followupHistory,type FollowupScope} from './support-followups';
import {transferInput,transferReceipt} from './support-transfer';
import {transferTargets,type TransferTargetScope} from './support-transfer-targets';
import {validateOrderTrace,type TracePage} from './order-trace';
import {laborRecord,laborList,laborContext,laborInput,laborReceipt,type LaborScope} from './support-labor-record';
import {laborReviewContext,laborReviewInput,laborReviewReceipt,type LaborReviewScope} from './support-labor-review';
import {mediaRefundInput,mediaRefundReceipt,mediaRefundContext,mediaRefundImage} from './support-media-refund';

type Pending={kind:'PROCESS';ticketId:string;body:DTO<'SupportProcessRequest'>;key:string}
  |{kind:'REPAIR';ticketId:string;orderId:string;body:DTO<'PlatformErrorRepairRequest'>;key:string}
  |{kind:'TRANSFER';ticketId:string;orderId:string;fromActor:string;body:DTO<'SupportTransferRequest'>;key:string}
  |{kind:'LABOR_REVIEW';ticketId:string;orderId:string;record:DTO<'SupportLaborRecord'>;body:DTO<'SupportLaborReviewRequest'>;key:string}
  |{kind:'LABOR_RECORD';ticketId:string;orderId:string;hourly:string;body:DTO<'SupportLaborRecordRequest'>;key:string}
  |{kind:'MEDIA_REFUND';ticketId:string;orderId:string;amount:number;body:DTO<'PlatformMediaRefundRequest'>;key:string};
/** Management credentials and uncertain writes are memory-only and scoped to one connection. */
export class SupportDeskClient{
  private laborReviewFlight:{pending:Pending;work:Promise<DTO<'SupportLaborRecord'>>}|undefined;
  private laborFlight:{pending:Pending;work:Promise<DTO<'SupportLaborRecord'>>}|undefined;
  private credential='';private generation=0;private waiting:Pending|undefined;private controllers=new Set<AbortController>();private transferFlight:{pending:Pending;work:Promise<DTO<'SupportTransferReceipt'>>}|undefined;private refundFlight:{pending:Pending;work:Promise<DTO<'Refund'>>}|undefined;
  constructor(private transport:typeof fetch=(input,init)=>fetch(input,init)){}
  connect(token:string){this.disconnect();if(!token.trim())throw new ClientError('MANAGEMENT_LOGIN_REQUIRED','请输入独立的客服访问令牌');this.credential=token.trim();}
  disconnect(){this.generation++;for(const c of this.controllers)c.abort();this.controllers.clear();this.credential='';this.waiting=undefined;this.transferFlight=undefined;this.refundFlight=undefined;this.laborFlight=undefined;this.laborReviewFlight=undefined;}
  get pending(){return this.waiting!==undefined;}
  get pendingKind(){return this.waiting?.kind;}
  get pendingTicketId(){return this.waiting?.ticketId;}
  private async call<T>(path:string,body?:DTO<'SupportProcessRequest'>|DTO<'PlatformErrorRepairRequest'>|DTO<'SupportTransferRequest'>|DTO<'PlatformMediaRefundRequest'>|DTO<'SupportLaborRecordRequest'>|DTO<'SupportLaborReviewRequest'>,key?:string,signal?:AbortSignal,maximumBytes?:number):Promise<T>{
    if(!this.credential)throw new ClientError('MANAGEMENT_LOGIN_REQUIRED','请先连接客服账户');
    const epoch=this.generation,controller=new AbortController(),abort=()=>controller.abort();this.controllers.add(controller);const timer=setTimeout(abort,20000);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    try{
      const response=await this.transport(`/v1/internal/p01${path}`,{method:body?'POST':'GET',credentials:'omit',redirect:'error',cache:'no-store',
        headers:{Authorization:`Bearer ${this.credential}`,...(body?{'Content-Type':'application/json','Idempotency-Key':key!}:{})},
        ...(body?{body:JSON.stringify(body)}:{}),signal:controller.signal});
      if(epoch!==this.generation)throw new ClientError('MANAGEMENT_ACCOUNT_CHANGED','客服连接已变化，请重新查看工单');
      let value:{data?:T;code?:string;message?:string};if(maximumBytes!==undefined){const raw=await response.text();if(raw.length>maximumBytes)throw new ClientError('MANAGEMENT_RESPONSE_INVALID','追踪回执超过当前读取容量，请重新核对。');value=JSON.parse(raw);}else value=await response.json();
      if(epoch!==this.generation)throw new ClientError('MANAGEMENT_ACCOUNT_CHANGED','客服连接已变化，请重新查看工单');
      if(!response.ok)throw new ClientError(value.code??'MANAGEMENT_REQUEST_FAILED',value.message??'工单请求失败，请刷新状态',response.status);
      if(!value.data||typeof value.data!=='object')throw new ClientError('MANAGEMENT_RESPONSE_INVALID','工单回执不完整，请查询原工单');
      return value.data;
    }catch(error){if(error instanceof ClientError)throw error;throw new ClientError('NETWORK_UNKNOWN','请求结果未确认，请保留原请求并查询工单');}
    finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);this.controllers.delete(controller);}
  }
  list(state?:DTO<'Ticket'>['state'],cursor?:string){const q=new URLSearchParams({limit:'20',...(state?{state}:{}),...(cursor?{cursor}:{})});return this.call<DTO<'ManagedSupportTicketList'>>(`/support-tickets?${q}`);}
  detail(ticketId:string){return this.call<DTO<'ManagedSupportDetail'>>(`/support-tickets/${encodeURIComponent(ticketId)}`);}
  replyHistory(ticketId:string,cursor?:string,signal?:AbortSignal){const query=new URLSearchParams({limit:'10',...(cursor?{cursor}:{})});return this.call<DTO<'SupportReplyHistory'>>('/support-tickets/'+encodeURIComponent(ticketId)+'/reply-history?'+query,undefined,undefined,signal);}
  async followups(scope:FollowupScope,signal?:AbortSignal){return followupHistory(await this.call<DTO<'SupportFollowupHistory'>>('/support-tickets/'+encodeURIComponent(scope.ticketId)+'/followups',undefined,undefined,signal,160000),scope);}
  evidence(ticketId:string,assetId:string){return this.call<DTO<'SupportEvidence'>>(`/support-tickets/${encodeURIComponent(ticketId)}/evidence/${encodeURIComponent(assetId)}`);}
  async repairContext(ticketId:string){
    const value=await this.call<DTO<'SupportRepairContext'>>(`/support-tickets/${encodeURIComponent(ticketId)}/repair-context`);
    if(value.ticket?.ticket_id!==ticketId||(value.manifest&&value.manifest.order_id!==value.ticket.order_id)||(value.repair&&value.repair.order_id!==value.ticket.order_id)
      ||Boolean(value.manifest)!==Boolean(value.product_profile))throw new ClientError('MANAGEMENT_RESPONSE_INVALID','原素材核对回执不匹配，请重新读取');
    return value;
  }
  async repairImage(ticketId:string,manifestRevision:number,deliverableId:string,expectedSha:string){
    const epoch=this.generation,value=await this.call<DTO<'SupportRepairImage'>>(`/support-tickets/${encodeURIComponent(ticketId)}/repair-manifests/${manifestRevision}/images/${encodeURIComponent(deliverableId)}`);
    if(value.manifest_revision!==manifestRevision||value.deliverable_id!==deliverableId||value.mime_type!=='image/png'||value.sha256!==expectedSha
      ||typeof value.bytes_base64!=='string'||value.bytes_base64.length>40_000_000||!/^[A-Za-z0-9+/]+={0,2}$/.test(value.bytes_base64))throw new ClientError('MANAGEMENT_RESPONSE_INVALID','原图片回执与素材清单不匹配');
    const bytes=Uint8Array.from(atob(value.bytes_base64),c=>c.charCodeAt(0));
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
    if(epoch!==this.generation)throw new ClientError('MANAGEMENT_ACCOUNT_CHANGED','客服连接已变化，请重新查看工单');
    if(digest!==expectedSha||bytes.slice(0,8).join(',')!=='137,80,78,71,13,10,26,10')throw new ClientError('MANAGEMENT_RESPONSE_INVALID','原图片实际文件与素材清单不一致');
    return value;
  }
  async process(ticketId:string,body:DTO<'SupportProcessRequest'>):Promise<DTO<'ManagedSupportTicket'>>{
    if(this.waiting&&(this.waiting.kind!=='PROCESS'||this.waiting.ticketId!==ticketId||JSON.stringify(this.waiting.body)!==JSON.stringify(body)))throw new ClientError('MANAGEMENT_ORIGINAL_PENDING','请先确认或继续原工单操作');
    this.waiting??={kind:'PROCESS',ticketId,body:structuredClone(body),key:`support:${requestKey()}`};
    return this.retry();
  }
  async retry():Promise<DTO<'ManagedSupportTicket'>>{
    const pending=this.waiting;if(pending?.kind!=='PROCESS')throw new ClientError('MANAGEMENT_ORIGINAL_MISSING','没有待确认的原工单操作');
    try{
      const result=await this.call<DTO<'ManagedSupportTicket'>>(`/support-tickets/${encodeURIComponent(pending.ticketId)}/process`,pending.body,pending.key);
      if(result.ticket_id!==pending.ticketId||!Number.isInteger(result.revision)||result.revision!==pending.body.expected_revision+1)throw new ClientError('MANAGEMENT_RESPONSE_INVALID','工单回执不匹配，请继续原请求并刷新');
      if(this.waiting===pending)this.waiting=undefined;return result;
    }catch(error){if(error instanceof ClientError&&error.status&&error.status>=400&&error.status<500&&this.waiting===pending)this.waiting=undefined;throw error;}
  }
  async laborReviewContext(scope:LaborReviewScope,signal?:AbortSignal){return laborReviewContext(await this.call<DTO<'SupportLaborReviewContext'>>('/support-labor/'+encodeURIComponent(scope.record.labor_id)+'/review-context',undefined,undefined,signal),scope);}
  reviewLabor(context:DTO<'SupportLaborReviewContext'>,input:DTO<'SupportLaborReviewRequest'>):Promise<DTO<'SupportLaborRecord'>>{const body=laborReviewInput(context,input),record=structuredClone(context.record),ticketId=record.ticket_id,orderId=record.order_id;if(this.waiting&&(this.waiting.kind!=='LABOR_REVIEW'||this.waiting.record.labor_id!==record.labor_id||JSON.stringify(this.waiting.body)!==JSON.stringify(body)))return Promise.reject(new ClientError('MANAGEMENT_ORIGINAL_PENDING','请先确认原复核决定，不要换工时、动作或理由。'));this.waiting??={kind:'LABOR_REVIEW',ticketId,orderId,record,body:structuredClone(body),key:'support-labor-review:'+requestKey()};return this.retryLaborReview();}
  retryLaborReview():Promise<DTO<'SupportLaborRecord'>>{const pending=this.waiting;if(pending?.kind!=='LABOR_REVIEW')return Promise.reject(new ClientError('MANAGEMENT_ORIGINAL_MISSING','没有待确认的原工时复核。'));if(this.laborReviewFlight?.pending===pending)return this.laborReviewFlight.work;const work=(async()=>{try{const value=laborReviewReceipt(await this.call<DTO<'SupportLaborRecord'>>('/support-labor/'+encodeURIComponent(pending.record.labor_id)+'/reviews',pending.body,pending.key),pending);if(this.waiting===pending)this.waiting=undefined;return value;}catch(e){if(e instanceof ClientError&&e.status>=400&&e.status<500&&this.waiting===pending)this.waiting=undefined;throw e;}finally{if(this.laborReviewFlight?.pending===pending)this.laborReviewFlight=undefined;}})();this.laborReviewFlight={pending,work};return work;}
  async laborContext(scope:LaborScope&{actor:string;revision:number},signal?:AbortSignal){return laborContext(await this.call<DTO<'SupportLaborContext'>>('/support-tickets/'+encodeURIComponent(scope.ticketId)+'/labor-context',undefined,undefined,signal),scope);}
  async laborList(scope:LaborScope,previous?:DTO<'SupportLaborList'>,signal?:AbortSignal){const q=new URLSearchParams({limit:'10',...(previous?.next_cursor?{cursor:previous.next_cursor}:{})});return laborList(await this.call<DTO<'SupportLaborList'>>('/support-tickets/'+encodeURIComponent(scope.ticketId)+'/labor-records?'+q,undefined,undefined,signal),scope,previous);}
  recordLabor(scope:LaborScope,body:DTO<'SupportLaborRecordRequest'>,hourly:string):Promise<DTO<'SupportLaborRecord'>>{const value=laborInput(scope,body,hourly);if(this.waiting&&(this.waiting.kind!=='LABOR_RECORD'||this.waiting.ticketId!==scope.ticketId||this.waiting.orderId!==scope.orderId||this.waiting.hourly!==hourly||JSON.stringify(this.waiting.body)!==JSON.stringify(value)))return Promise.reject(new ClientError('MANAGEMENT_ORIGINAL_PENDING','请先确认原操作，不要换时段或费率另建工时。'));this.waiting??={kind:'LABOR_RECORD',ticketId:scope.ticketId,orderId:scope.orderId,hourly,body:structuredClone(value),key:'support-labor:'+requestKey()};return this.retryLabor();}
  retryLabor():Promise<DTO<'SupportLaborRecord'>>{const pending=this.waiting;if(pending?.kind!=='LABOR_RECORD')return Promise.reject(new ClientError('MANAGEMENT_ORIGINAL_MISSING','没有待确认的原工时登记。'));if(this.laborFlight?.pending===pending)return this.laborFlight.work;const work=(async()=>{try{const value=laborReceipt(await this.call<DTO<'SupportLaborRecord'>>('/support-tickets/'+encodeURIComponent(pending.ticketId)+'/labor-records',pending.body,pending.key),pending);if(this.waiting===pending)this.waiting=undefined;return value;}catch(e){if(e instanceof ClientError&&e.status>=400&&e.status<500&&this.waiting===pending)this.waiting=undefined;throw e;}finally{if(this.laborFlight?.pending===pending)this.laborFlight=undefined;}})();this.laborFlight={pending,work};return work;}
  async orderTrace(orderId:string,previous?:TracePage,signal?:AbortSignal){if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(orderId))throw new ClientError('MANAGEMENT_REQUEST_INVALID','原订单编号无效');const query=new URLSearchParams({limit:'20',...(previous?.next_cursor?{cursor:previous.next_cursor}:{})}),value=await this.call<DTO<'OrderTrace'>>('/orders/'+encodeURIComponent(orderId)+'/trace?'+query,undefined,undefined,signal,128000);return validateOrderTrace(value,orderId,previous);}
  async transferTargets(scope:TransferTargetScope,previous?:DTO<'SupportTransferTargets'>,signal?:AbortSignal){const query=new URLSearchParams({limit:'10',...(previous?.next_cursor?{cursor:previous.next_cursor}:{})});return transferTargets(await this.call<DTO<'SupportTransferTargets'>>('/support-tickets/'+encodeURIComponent(scope.ticketId)+'/transfer-targets?'+query,undefined,undefined,signal),scope,previous);}
  transfer(ticketId:string,orderId:string,fromActor:string,body:DTO<'SupportTransferRequest'>):Promise<DTO<'SupportTransferReceipt'>>{
    const value=transferInput(ticketId,orderId,fromActor,body);
    if(this.waiting&&(this.waiting.kind!=='TRANSFER'||this.waiting.ticketId!==ticketId||this.waiting.orderId!==orderId||this.waiting.fromActor!==fromActor||JSON.stringify(this.waiting.body)!==JSON.stringify(value)))return Promise.reject(new ClientError('MANAGEMENT_ORIGINAL_PENDING','请先确认或继续原操作，不要另建转派。'));
    this.waiting??={kind:'TRANSFER',ticketId,orderId,fromActor,body:structuredClone(value),key:'support-transfer:'+requestKey()};return this.retryTransfer();
  }
  retryTransfer():Promise<DTO<'SupportTransferReceipt'>>{
    const pending=this.waiting;if(pending?.kind!=='TRANSFER')return Promise.reject(new ClientError('MANAGEMENT_ORIGINAL_MISSING','没有待确认的原转派请求。'));
    if(this.transferFlight?.pending===pending)return this.transferFlight.work;
    const work=(async()=>{try{
      const raw=await this.call<DTO<'SupportTransferReceipt'>>('/support-tickets/'+encodeURIComponent(pending.ticketId)+'/transfers',pending.body,pending.key),value=transferReceipt(raw,pending);
      if(this.waiting===pending)this.waiting=undefined;return value;
    }catch(error){if(error instanceof ClientError&&error.status>=400&&error.status<500&&this.waiting===pending)this.waiting=undefined;throw error;}
    finally{if(this.transferFlight?.pending===pending)this.transferFlight=undefined;}})();
    this.transferFlight={pending,work};return work;
  }
  async mediaRefundContext(ticketId:string,orderId:string){return mediaRefundContext(await this.call<DTO<'SupportMediaRefundContext'>>('/support-tickets/'+encodeURIComponent(ticketId)+'/media-refund-context'),ticketId,orderId);}
  async mediaRefundImage(scope:Parameters<typeof mediaRefundImage>[1]){const epoch=this.generation,raw=await this.call<DTO<'SupportMediaRefundImage'>>('/support-tickets/'+encodeURIComponent(scope.ticketId)+'/media-refund-images/'+scope.manifestRevision+'/'+encodeURIComponent(scope.imageId)),result=mediaRefundImage(raw,scope);if(epoch!==this.generation)throw new ClientError('MANAGEMENT_ACCOUNT_CHANGED','客服连接已变化，请重新核对原图片');return result;}
  mediaRefund(orderId:string,ticketId:string,amount:number,body:DTO<'PlatformMediaRefundRequest'>):Promise<DTO<'Refund'>>{
    const value=mediaRefundInput(orderId,ticketId,amount,body);
    if(this.waiting&&(this.waiting.kind!=='MEDIA_REFUND'||this.waiting.orderId!==orderId||this.waiting.ticketId!==ticketId||this.waiting.amount!==amount||JSON.stringify(this.waiting.body)!==JSON.stringify(value)))return Promise.reject(new ClientError('MANAGEMENT_ORIGINAL_PENDING','请先确认原操作，不要换金额、图片或另建退款。'));
    this.waiting??={kind:'MEDIA_REFUND',orderId,ticketId,amount,body:structuredClone(value),key:'support-media-refund:'+requestKey()};return this.retryMediaRefund();
  }
  retryMediaRefund():Promise<DTO<'Refund'>>{
    const pending=this.waiting;if(pending?.kind!=='MEDIA_REFUND')return Promise.reject(new ClientError('MANAGEMENT_ORIGINAL_MISSING','没有待确认的原退款请求。'));if(this.refundFlight?.pending===pending)return this.refundFlight.work;
    const work=(async()=>{try{const result=mediaRefundReceipt(await this.call<DTO<'Refund'>>('/orders/'+encodeURIComponent(pending.orderId)+'/platform-media-refunds',pending.body,pending.key),pending.orderId,pending.amount);if(this.waiting===pending)this.waiting=undefined;return result;}
    catch(error){if(error instanceof ClientError&&error.status>=400&&error.status<500&&this.waiting===pending)this.waiting=undefined;throw error;}finally{if(this.refundFlight?.pending===pending)this.refundFlight=undefined;}})();this.refundFlight={pending,work};return work;
  }
  async repair(orderId:string,ticketId:string,body:DTO<'PlatformErrorRepairRequest'>):Promise<DTO<'Revision'>>{
    if(body.ticket_id!==ticketId)throw new ClientError('MANAGEMENT_REQUEST_INVALID','纠错请求必须关联当前原工单');
    if(this.waiting&&(this.waiting.kind!=='REPAIR'||this.waiting.orderId!==orderId||this.waiting.ticketId!==ticketId||JSON.stringify(this.waiting.body)!==JSON.stringify(body)))throw new ClientError('MANAGEMENT_ORIGINAL_PENDING','请先确认或继续原操作');
    this.waiting??={kind:'REPAIR',orderId,ticketId,body:structuredClone(body),key:`support-repair:${requestKey()}`};return this.retryRepair();
  }
  async retryRepair():Promise<DTO<'Revision'>>{
    const pending=this.waiting;if(pending?.kind!=='REPAIR')throw new ClientError('MANAGEMENT_ORIGINAL_MISSING','没有待确认的原纠错请求');
    try{
      const result=await this.call<DTO<'Revision'>>(`/orders/${encodeURIComponent(pending.orderId)}/platform-repairs`,pending.body,pending.key);
      if(result.order_id!==pending.orderId||typeof result.revision_id!=='string'||!result.revision_id||result.consumes_user_allowance!==false
        ||!['REQUESTED','PROCESSING','COMPLETED','FAILED'].includes(result.state))throw new ClientError('MANAGEMENT_RESPONSE_INVALID','纠错回执不匹配，请继续原请求并刷新');
      if(this.waiting===pending)this.waiting=undefined;return result;
    }catch(error){if(error instanceof ClientError&&error.status&&error.status>=400&&error.status<500&&this.waiting===pending)this.waiting=undefined;throw error;}
  }
}
