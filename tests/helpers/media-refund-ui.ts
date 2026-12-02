import sharp from 'sharp';
import {mediaFixture} from './media';
import {testDatabase} from './database';
import {insert} from '../../src/api/db/store';
import {id,hash,sha256,iso,addSeconds} from '../../src/api/lib/crypto';
import {writePrivateObject} from '../../src/api/storage/private-objects';
import {buildApp} from '../../src/api/app';
import {issueSession} from '../../src/api/modules/identity';
import type {DTO} from '../../src/shared/contracts/types';
/** Real PG/PNG/private writes/HTTP. Delivered metadata, buyer/payment and facts
 * are synthetic fixtures, not actual generated/approved/paid production. */
export async function mediaRefundEnvironment(){
 const db=await testDatabase();let app:Awaited<ReturnType<typeof buildApp>>|undefined;
 try{const f=await mediaFixture(db,{revisions:true});await db.pool.query("UPDATE stage_runs SET state='CANCELLED' WHERE tenant_id=$1 AND state NOT IN ('SUCCEEDED','FAILED')",[f.p.tenantId]);
 const roles={alpha:'synthetic-refund-ui-alpha',other:'synthetic-refund-ui-other',support:'synthetic-refund-ui-support',finance:'synthetic-refund-ui-finance',reader:'synthetic-refund-ui-reader'};
 f.cfg.managementTokens=JSON.stringify(Object.entries(roles).map(([name,value])=>({actor:name==='support'?'refund-ui-alpha':'refund-ui-'+name,token_hash:sha256(value),permissions:name==='reader'?['support:read']:name==='finance'?['finance:compensate']:name==='support'?['support:read','support:write','support:repair']:['support:read','support:write','support:repair','finance:compensate']})));f.cfg.tlsCert='';f.cfg.tlsKey='';
 const originals=(await db.pool.query('SELECT a.* FROM assets a JOIN product_photo_items p ON p.asset_id=a.id AND p.tenant_id=a.tenant_id WHERE a.tenant_id=$1 AND p.photo_version_id=(SELECT photo_version_id FROM plan_versions WHERE id=$2) ORDER BY p.position',[f.p.tenantId,f.plan.plan_id])).rows;
 // Existing mediaFixture source bytes are low-level synthetic originals. Register
 // their exact existing scope without issuing a second PUT or publication.
 for(const a of originals){const bytes=await f.store.get(a.object_key);if(sha256(bytes)!==a.sha256)throw new Error('Synthetic source changed');await insert(db.pool,'private_object_writes',{id:id('object'),tenant_id:f.p.tenantId,owner_id:f.p.userId,product_id:f.product.product_id,asset_id:a.id,object_key:a.object_key,sha256:a.sha256,kind:'INPUT',state:'STORED',expires_at:addSeconds(86400),evidence:{synthetic_legacy_registration:true}});}
 const imageId=id('refundimage'),key=f.p.tenantId+'/refund-ui/'+imageId+'.png',expires=addSeconds(86400),bytes=await sharp({create:{width:800,height:1000,channels:3,background:'#F4C896'}}).composite([{input:Buffer.from('<svg width="800" height="1000"><rect x="200" y="200" width="400" height="600" rx="55" fill="#276E66"/><text x="400" y="500" text-anchor="middle" fill="white" font-size="50">SYNTHETIC</text></svg>')}]).png().toBuffer();
 await writePrivateObject(db.pool,f.store,{tenantId:f.p.tenantId,ownerId:f.p.userId,productId:f.product.product_id,orderId:f.orderId,kind:'MEDIA',expiresAt:expires},key,bytes,'image/png');
 const item:DTO<'Deliverable'>={deliverable_id:imageId,slot_id:'hero',kind:'image',file_name:'合成核对图片.png',mime_type:'image/png',size_bytes:bytes.length,width:800,height:1000,fps:null,duration_frames:null,text:null,sha256:sha256(bytes)};
 await insert(db.pool,'artifacts',{id:imageId,tenant_id:f.p.tenantId,order_id:f.orderId,stage_run_id:f.lease.id,slot_id:'hero',object_key:key,sha256:item.sha256,spec_json:{kind:'image',width:800,height:1000},data:{synthetic:true},expires_at:expires});const parent:DTO<'Deliverables'>={order_id:f.orderId,manifest_id:id('manifest'),manifest_revision:1,cover_deliverable_id:imageId,expires_at:expires,items:[item]};
 await insert(db.pool,'delivery_manifests',{id:parent.manifest_id,tenant_id:f.p.tenantId,owner_id:f.p.userId,order_id:f.orderId,revision:1,hash:hash(parent),data:parent,private:{synthetic:true},expires_at:expires});
 await db.pool.query("UPDATE orders SET fulfillment_state='DELIVERED',data=data||jsonb_build_object('fulfillment_state','DELIVERED','delivery_expires_at',$2::text),updated_at=now() WHERE id=$1",[f.orderId,expires]);await insert(db.pool,'payments',{id:id('payment'),tenant_id:f.p.tenantId,order_id:f.orderId,provider:'alipay',merchant_id:'synthetic-refund-ui-merchant',state:'CONFIRMED',amount_fen:100,intent_key:'payment:'+f.orderId,data:{synthetic:true}});
 app=await buildApp({cfg:f.cfg,pool:db.pool,storage:f.store,tls:false});const buyer=(await issueSession(db.pool,{platform:'alipay',appId:f.p.appId,subjectId:f.p.subjectId})).access_token;
 const headers=(who:keyof typeof roles='alpha',key=id('refund_ui'))=>({authorization:'Bearer '+roles[who],'idempotency-key':key});const result=await app.inject({method:'POST',url:'/v1/p01/orders/'+f.orderId+'/tickets',headers:{authorization:'Bearer '+buyer,'idempotency-key':id('ticket')},payload:{category:'PRODUCT_ERROR',message:'合成责任核对：交付图片包装与原实拍不一致。',attachment_asset_ids:[]}});if(result.statusCode!==201)throw new Error(result.body);const ticket=result.json().data as DTO<'Ticket'>;
 const claim=await app.inject({method:'POST',url:'/v1/internal/p01/support-tickets/'+ticket.ticket_id+'/process',headers:headers(),payload:{action:'CLAIM',expected_revision:0}});if(claim.statusCode!==200)throw new Error(claim.body);
 return{db,f,roles,headers,buyer,parent,item,ticket,app,close:async()=>{await app!.close();await db.close();}};
 }catch(error){await app?.close();await db.close();throw error;}
}
