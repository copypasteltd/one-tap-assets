import type {Db} from '../db/pool.js';
import type {DTO,ManagementPrincipal} from '../../shared/contracts/types.js';
import type {ObjectStorage} from '../storage/storage.js';
import {audit,insert,update} from '../db/store.js';
import {id,hash,sha256,iso} from '../lib/crypto.js';
import {requireThat,notFound} from '../lib/errors.js';
import {validate,validateInternal} from '../lib/validation.js';
import {staffTicket} from './support-desk.js';
import {requestRefundInternal} from './refunds.js';
import {stopScope} from '../../worker/lifecycle/termination.js';
import type {FrozenContract,Snapshot} from '../../worker/compiler/snapshot.js';
interface Decision{ticket_id:string;refund_id:string;request_hash:string;evidence_hash:string;evidence:unknown}
/** Privileged human responsibility assertion, not a semantic model verdict.
 * The caller owns the transaction. Never grants a new media purchase or role. */
export async function requestPlatformMediaRefund(db:Db,store:ObjectStorage,admin:ManagementPrincipal,orderId:string,raw:DTO<'PlatformMediaRefundRequest'>,traceId:string):Promise<DTO<'Refund'>>{
 const request=validate('PlatformMediaRefundRequest',raw);
 for(const permission of ['finance:compensate','support:repair'])requireThat(admin.permissions.has(permission)||admin.permissions.has('*'),'MANAGEMENT_FORBIDDEN','平台媒体退款须同时具备纠错及原单补偿权限',403);
 requireThat(request.reason.trim()===request.reason&&request.reason.length>=10,'PLATFORM_REFUND_REASON_INVALID','请填写完整的原素材事实错误核对理由',422);
 const ticket=await staffTicket(db,request.ticket_id,true);
 requireThat(ticket.order_id===orderId,'NOT_FOUND','工单不属于该订单',404);
 requireThat(ticket.content_available,'SUPPORT_CONTENT_REVOKED','原工单素材或私有内容已撤销，请使用原财务核对流程',410);
 requireThat(ticket.private?.assigned_actor===admin.actor,'SUPPORT_ASSIGNEE_REQUIRED','仅原工单接手客服可以确认媒体责任退款',403);
 const order=(await db.query<{id:string;owner_id:string;payment_state:string;fulfillment_state:string;amount_fen:number;deadline_at:Date;data:DTO<'Order'>;private:{contract?:FrozenContract;contract_hash?:string;media_revoked?:boolean}}>(
  'SELECT * FROM orders WHERE tenant_id=$1 AND owner_id=$2 AND id=$3 FOR UPDATE',[ticket.tenant_id,ticket.owner_id,orderId])).rows[0]??notFound();
 const payment=(await db.query<{id:string;provider:string;merchant_id:string;amount_fen:number;state:string}>('SELECT id,provider,merchant_id,amount_fen,state FROM payments WHERE tenant_id=$1 AND order_id=$2 FOR SHARE',[ticket.tenant_id,orderId])).rows[0];
 requireThat(order.payment_state==='CONFIRMED'&&order.data.payment_state==='CONFIRMED'&&order.fulfillment_state==='DELIVERED'&&order.data.fulfillment_state==='DELIVERED'&&payment?.state==='CONFIRMED'&&payment.provider===order.data.channel&&payment.amount_fen===order.amount_fen&&order.amount_fen===order.data.amount_fen,'PLATFORM_REFUND_ORDER_INVALID','仅可核对原已付款且已交付订单及其原付款记录',409);
 const prior=(await db.query<Decision>('SELECT * FROM platform_media_refund_decisions WHERE tenant_id=$1 AND order_id=$2',[ticket.tenant_id,orderId])).rows[0];
 const requestHash=hash(request);
 if(prior){requireThat(prior.ticket_id===ticket.id&&prior.request_hash===requestHash&&hash(prior.evidence)===prior.evidence_hash,'PLATFORM_REFUND_ALREADY_LINKED','原订单已关联媒体退款处置，请查询原退款记录',409);
  return originalRefund(db,ticket.tenant_id,orderId,payment,prior.refund_id);
 }
 requireThat(ticket.state==='PROCESSING'&&['PRODUCT_ERROR','GENERATION','OTHER'].includes(ticket.data.category),'PLATFORM_REFUND_TICKET_INVALID','请先处理原素材事实错误工单',422);
 requireThat((ticket.data.revision??0)===request.expected_ticket_revision,'SUPPORT_REVISION_CHANGED','工单已更新，请刷新后核对',409);
 const contract=order.private.contract;
 requireThat(contract&&hash(contract)===order.private.contract_hash&&!order.private.media_revoked,'EXECUTION_CONTRACT_MISMATCH','原订单合同或素材权益不一致',503);
 const snapshot=(await db.query<{hash:string;data:Snapshot}>('SELECT hash,data FROM execution_snapshots WHERE tenant_id=$1 AND order_id=$2',[ticket.tenant_id,orderId])).rows[0];
 requireThat(snapshot&&hash(snapshot.data)===snapshot.hash&&snapshot.data.order_id===orderId&&snapshot.data.tenant_id===ticket.tenant_id&&snapshot.data.product_id===contract.product.product_id&&snapshot.data.plan_hash===contract.plan_hash&&snapshot.data.photo_set_hash===contract.photo_set_hash&&snapshot.data.profile_hash===contract.profile.profile_hash&&hash(snapshot.data.codex_contract)===hash(contract.codex_contract),'EXECUTION_SNAPSHOT_MISMATCH','原制作快照已变化或不属于该合同',503);
 validateInternal('execution-snapshot',snapshot.data);
 const{profile_hash,...profile}=contract.profile;requireThat(hash(profile)===profile_hash&&snapshot.data.identity_lock_hash===contract.identity_lock_hash&&snapshot.data.variant_id===contract.source.variant_id&&snapshot.data.engine===contract.source.engine,'EXECUTION_CONTRACT_MISMATCH','原商品事实或来源合同与快照不一致',503);
 const photos=(await db.query<{id:string;object_key:string;sha256:string}>("SELECT a.id,a.object_key,a.sha256 FROM product_photo_versions v JOIN product_photo_items p ON p.tenant_id=v.tenant_id AND p.photo_version_id=v.id JOIN assets a ON a.tenant_id=p.tenant_id AND a.id=p.asset_id WHERE v.tenant_id=$1 AND v.product_id=$2 AND v.revision=$3 AND a.owner_id=$4 AND a.product_id=$2 AND a.purpose='PRODUCT_PHOTO' AND a.state='READY' AND a.expires_at>clock_timestamp() ORDER BY p.position LIMIT 6",[ticket.tenant_id,contract.product.product_id,snapshot.data.photo_version,ticket.owner_id])).rows;
 requireThat(photos.length>=3&&photos.length<=5&&hash({photos:photos.map(a=>({asset_id:a.id,sha256:a.sha256})),revision:snapshot.data.photo_version,normalization:'sharp-auto-orient-strip-png-v1'})===contract.photo_set_hash,'INPUT_HASH_MISMATCH','原实拍照片集已变化或失效，不能凭不同来源确认事实责任',503);
 let sourceBytes=0;for(const photo of photos){const bytes=await store.get(photo.object_key,30000000);sourceBytes+=bytes.length;requireThat(sourceBytes<=50000000&&sha256(bytes)===photo.sha256,'INPUT_HASH_MISMATCH','原实拍实际字节与冻结照片集不一致',503);}
 const manifest=(await db.query<{id:string;revision:number;hash:string;expires_at:Date;data:DTO<'Deliverables'>}>('SELECT id,revision,hash,expires_at,data FROM delivery_manifests WHERE tenant_id=$1 AND owner_id=$2 AND order_id=$3 ORDER BY revision DESC LIMIT 1 FOR SHARE',[ticket.tenant_id,ticket.owner_id,orderId])).rows[0]??notFound();
 requireThat(manifest.revision===request.manifest_revision&&manifest.data.manifest_revision===manifest.revision&&manifest.id===manifest.data.manifest_id&&manifest.data.order_id===orderId&&hash(manifest.data)===manifest.hash,'MANIFEST_CHANGED','当前交付素材已变化，请核对当前版本后处置',409);
 requireThat(manifest.expires_at.getTime()>Date.now()&&Date.parse(manifest.data.expires_at)===manifest.expires_at.getTime()&&order.data.delivery_expires_at===manifest.data.expires_at,'PLATFORM_REFUND_MEDIA_EXPIRED','原素材领取期已结束，请使用原财务补偿流程核对',410);
 validate('Deliverables',manifest.data,true);
 const selected=manifest.data.items.filter(a=>request.deliverable_ids.includes(a.deliverable_id));
 requireThat(selected.length===request.deliverable_ids.length&&selected.every(a=>request.issue_code==='PRODUCT_VISUAL_FACT'?a.kind==='image'||a.kind==='video':a.kind==='video'),'PLATFORM_REFUND_ARTIFACT_SCOPE','错误素材必须为当前原清单中的图片或视频',422);
 const evidenceFiles:{artifact_id:string;kind:string;sha256:string;size_bytes:number}[]=[];let total=0;
 for(const item of selected){const artifact=(await db.query<{sha256:string;object_key:string;expires_at:Date;spec_json:{kind:string;inspection?:{hasAudio?:boolean}}}>(
  'SELECT sha256,object_key,expires_at,spec_json FROM artifacts WHERE tenant_id=$1 AND order_id=$2 AND id=$3 FOR SHARE',[ticket.tenant_id,orderId,item.deliverable_id])).rows[0];
  requireThat(artifact&&artifact.sha256===item.sha256&&artifact.spec_json.kind===item.kind&&artifact.expires_at.getTime()>Date.now(),'PLATFORM_REFUND_MEDIA_UNAVAILABLE','原错误素材已失效或不匹配清单',410);
  if(request.issue_code==='SPOKEN_PRODUCT_FACT')requireThat(artifact.spec_json.inspection?.hasAudio===true,'PLATFORM_REFUND_AUDIO_UNAVAILABLE','无实际音轨不能认定为已核对的台词错误',422);
  const registered=await db.query("SELECT id FROM private_object_writes WHERE tenant_id=$1 AND owner_id=$2 AND order_id=$3 AND product_id=$4 AND object_key=$5 AND sha256=$6 AND kind='MEDIA' AND state='STORED' AND NOT delete_requested AND expires_at>clock_timestamp() FOR SHARE",[ticket.tenant_id,ticket.owner_id,orderId,contract.product.product_id,artifact.object_key,item.sha256]);
  requireThat(registered.rowCount===1,'PLATFORM_REFUND_MEDIA_UNAVAILABLE','原媒体缺少有效的私有写入登记',410);
  const bytes=await store.get(artifact.object_key,item.kind==='video'?125000000:30000000);total+=bytes.length;
  requireThat(total<=128000000&&sha256(bytes)===item.sha256&&bytes.length===item.size_bytes,'ARTIFACT_HASH_MISMATCH','原错误素材实际文件与交付清单不一致',503);
  evidenceFiles.push({artifact_id:item.deliverable_id,kind:item.kind,sha256:item.sha256,size_bytes:bytes.length});
 }
 const stillLive=await db.query('SELECT p.id FROM product_drafts p JOIN delivery_manifests m ON m.tenant_id=p.tenant_id AND m.id=$4 AND m.order_id=$3 '+
 'WHERE p.tenant_id=$1 AND p.owner_id=$2 AND p.id=$5 AND p.deleted_at IS NULL AND p.expires_at>clock_timestamp() AND m.expires_at>clock_timestamp() '+
 "AND NOT EXISTS(SELECT 1 FROM assets a WHERE a.tenant_id=$1 AND a.id=ANY($6::text[]) AND (a.state<>'READY' OR a.expires_at<=clock_timestamp())) "+
 "AND NOT EXISTS(SELECT 1 FROM artifacts a WHERE a.tenant_id=$1 AND a.order_id=$3 AND a.id=ANY($7::text[]) AND a.expires_at<=clock_timestamp()) "+
 "AND NOT EXISTS(SELECT 1 FROM private_object_writes w WHERE w.tenant_id=$1 AND w.order_id=$3 AND w.object_key IN (SELECT a.object_key FROM artifacts a WHERE a.tenant_id=$1 AND a.order_id=$3 AND a.id=ANY($7::text[])) AND (w.state<>'STORED' OR w.delete_requested OR w.expires_at<=clock_timestamp()))",
 [ticket.tenant_id,ticket.owner_id,orderId,manifest.id,contract.product.product_id,photos.map(p=>p.id),request.deliverable_ids]);
 requireThat(stillLive.rowCount===1,'PLATFORM_REFUND_MEDIA_EXPIRED','核对期间原素材已撤权或到期，不能继续凭素材认定事实责任',410);
 // No new body/attachment copy: bind the original ticket and frozen source
 // identifiers/digests. This is a human assertion, not an automatic fact verdict.
 const evidence={version:'YPCC-PLATFORM-MEDIA-REFUND-1',ticket_id:ticket.id,ticket_revision:request.expected_ticket_revision,actor:admin.actor,ticket_sha256:hash({category:ticket.data.category,message:ticket.private?.message,attachments:ticket.private?.attachment_asset_ids??[]}),
  order_id:orderId,contract_sha256:order.private.contract_hash,snapshot_sha256:snapshot.hash,profile_sha256:contract.profile.profile_hash,photo_set_sha256:contract.photo_set_hash,manifest_id:manifest.id,manifest_revision:manifest.revision,manifest_sha256:manifest.hash,
  source_photos:photos.map(a=>({asset_id:a.id,sha256:a.sha256})),issue_code:request.issue_code,reason_sha256:hash(request.reason),responsibility:'STAFF_CONFIRMED_PLATFORM_FACT_ERROR',resolution:request.resolution,media:evidenceFiles};
 const active=(await db.query<{id:string}>("SELECT id FROM revision_requests WHERE tenant_id=$1 AND order_id=$2 AND state IN ('REQUESTED','PROCESSING') ORDER BY id LIMIT 21 FOR UPDATE",[ticket.tenant_id,orderId])).rows;
 requireThat(active.length<=20,'PLATFORM_REFUND_ACTIVE_LIMIT','原修改记录超出安全核对范围',503);
 for(const revision of active)await stopScope(db,{tenantId:ticket.tenant_id,type:'REVISION',id:revision.id},'PLATFORM_MEDIA_FACT_REFUND');
 const refund=await requestRefundInternal(db,ticket.tenant_id,orderId,'PLATFORM_MEDIA_FACT_ERROR');
 await originalRefund(db,ticket.tenant_id,orderId,payment,refund.refund_id);
 await insert(db,'platform_media_refund_decisions',{id:id('mediarefund'),tenant_id:ticket.tenant_id,owner_id:ticket.owner_id,order_id:orderId,ticket_id:ticket.id,manifest_id:manifest.id,refund_id:refund.refund_id,request_hash:requestHash,evidence_hash:hash(evidence),issue_code:request.issue_code,evidence:JSON.stringify(evidence)});
 await update(db,'support_tickets',ticket.id,{data:{...ticket.data,revision:request.expected_ticket_revision+1,updated_at:iso()},private:{...ticket.private,platform_media_refund:{refund_id:refund.refund_id,request_hash:requestHash,manifest_revision:manifest.revision}},updated_at:iso()},ticket.tenant_id);
 await audit(db,ticket.tenant_id,admin.actor,'PLATFORM_MEDIA_REFUND_REQUESTED',orderId,{ticket_id:ticket.id,refund_id:refund.refund_id,issue_code:request.issue_code,evidence_sha256:hash(evidence)},traceId);
 return refund;
}
async function originalRefund(db:Db,tenantId:string,orderId:string,payment:{id:string;provider:string;merchant_id:string;amount_fen:number},refundId:string):Promise<DTO<'Refund'>>{
 const row=(await db.query<{id:string;payment_id:string;provider:string;merchant_id:string;amount_fen:number;refund_intent_key:string;state:string;data:DTO<'Refund'>}>('SELECT * FROM refunds WHERE tenant_id=$1 AND order_id=$2 AND id=$3 FOR SHARE',[tenantId,orderId,refundId])).rows[0];
 requireThat(row&&row.payment_id===payment.id&&row.provider===payment.provider&&row.merchant_id===payment.merchant_id&&row.amount_fen===payment.amount_fen&&row.refund_intent_key==='refund:'+orderId&&row.data.refund_id===row.id&&row.data.order_id===orderId&&row.data.amount_fen===row.amount_fen&&row.data.state===row.state,'PLATFORM_REFUND_BINDING_INVALID','原退款金额或渠道记录不一致，不能新建或重发',503);return row.data;
}
