import {spawn} from 'node:child_process';
import {mkdir,writeFile,rm} from 'node:fs/promises';
import {resolve,dirname,join} from 'node:path';
import sharp from 'sharp';
import type {TestDatabase} from './database.js';
import {account} from './database.js';
import {rawProfile} from './fixtures.js';
import {syntheticAdmission,syntheticConfig,syntheticSse} from './codex.js';
import {id,sha256,addSeconds} from '../../src/api/lib/crypto.js';
import {transaction} from '../../src/api/db/pool.js';
import {createProduct,bindPhotos,createAnalysis} from '../../src/api/modules/products.js';
import {createUploadGrant,uploadAsset,completeAsset} from '../../src/api/modules/assets.js';
import {createPlan} from '../../src/api/modules/plans.js';
import {storage} from '../../src/api/storage/storage.js';
import {VisionAnalysisService} from '../../src/worker/analysis/service.js';
import {VisionClient,type VisionWireContract} from '../../src/worker/providers/vision.js';
import {claimStage,completeStage} from '../../src/worker/queue/leases.js';
import {buildApp} from '../../src/api/app.js';
import {ToolConsumer} from '../../src/worker/tool-gateway/consumer.js';
import {contentTools} from '../../src/worker/tool-gateway/content-tools.js';
import {CodexRuntimeAdapter} from '../../src/worker/codex/runtime.js';
import {ContentPlanningService} from '../../src/worker/codex/planning.js';
import type {NativeLaunchManifest,RoleLauncher,RoleProcess,NativeCleanupReceipt} from '../../src/worker/codex/launcher.js';
import type {DTO} from '../../src/shared/contracts/types.js';
export class OutputFailureLauncher implements RoleLauncher{
 launches=0;constructor(private mode:'INVALID'|'MISSING'|'NO_INFERENCE'|'VALID'='INVALID'){}
 async launch(_path:string,manifest:NativeLaunchManifest):Promise<RoleProcess>{
  this.launches++;const child=spawn(process.execPath,[resolve('tests/fixtures/planning-output-failure.cjs')],{cwd:manifest.cwd,shell:false,windowsHide:true,env:{...manifest.environment,YPCC_ORIGINAL_FIXTURE:resolve('tests/fixtures/codex-role.cjs'),YPCC_FALLBACK_FAULT:this.mode,YPCC_SYNTHETIC_BRIDGE:resolve('runtime/build/worker/tool-gateway/mcp-main.js')},stdio:['pipe','pipe','pipe']});
  const receipt={version:manifest.version,nonce:manifest.nonce,instance_id:manifest.instance_id,run_id:manifest.run_id,process_ref:'SYNTHETIC-ONLY:'+child.pid+':'+manifest.nonce,os_identity_ref:'SYNTHETIC-NOT-RESTRICTED',isolation:'NATIVE_RESTRICTED_IDENTITY' as const,virtualization:'FORBIDDEN' as const,shell_tools:'DISABLED' as const,process_tree_bound:true as const};
  return{child,receipt,stop:async():Promise<NativeCleanupReceipt>=>{if(child.exitCode===null&&child.signalCode===null){child.stdin.end();await new Promise<void>((yes,no)=>{const timer=setTimeout(()=>{child.kill();no(new Error('Synthetic fault role did not stop'));},5000);child.once('close',()=>{clearTimeout(timer);yes();});});}const root=resolve(dirname(dirname(manifest.cwd)));if(!root.startsWith(resolve('runtime/agent-instances')+requireSep()))throw new Error('Unexpected test workspace');for(const path of manifest.writable_paths){const file=resolve(path);if(!file.startsWith(root+requireSep()))throw new Error('Invalid test cleanup path');await rm(file,{recursive:true,force:true});}return{nonce:manifest.nonce,run_id:manifest.run_id,process_ref:receipt.process_ref,no_active_processes:true,credentials_removed:true,temporary_files_removed:true};}};
 }
}
function requireSep(){return process.platform==='win32'?'\\':'/';}
export async function fallbackFixture(db:TestDatabase,mode:'INVALID'|'MISSING'|'NO_INFERENCE'|'VALID'='INVALID'){
 const root=resolve('runtime/codex-test-inputs',id('planningfallback'));await mkdir(root,{recursive:true});const admission=syntheticAdmission();admission.review_vision={evidence_sha256:'f'.repeat(64),detail:'original',max_images:100,max_image_bytes:2000000,max_image_pixels:30000000,max_total_image_bytes:6000000,tokens_per_image_bound:100};admission.max_request_bytes=2000000;const cfg=syntheticConfig(db.cfg,admission);cfg.tlsCert='';cfg.tlsKey='';cfg.codex.gatewayOrigin='';cfg.codex.inferenceProxy='';cfg.codex.admissionPath=join(root,'runtime-admission.json');await writeFile(cfg.codex.admissionPath,JSON.stringify(admission));
 const contract:VisionWireContract={schema_version:'1.0.0',state:'ADMITTED',wire:'OPENAI_CHAT_COMPLETIONS',provider:'synthetic-fallback-vision',actual_model:'synthetic-vision-fixed',base_url:'https://vision.example.test/v1',registry_version:'synthetic-vision-1',rate_version:'synthetic-vision-rate-1',official_documentation:'https://developers.openai.com/api/docs/guides/images-vision',capability_evidence_sha256:'a'.repeat(64),valid_until:addSeconds(3600),max_images:5,max_image_edge:1536,max_total_pixels:11796480,max_request_bytes:16000000,max_output_tokens:6000,certified_max_input_tokens:16000,input_micro_per_million:1000,output_micro_per_million:2000,per_request_ceiling_micro:100,no_charge_http_statuses:[]};const contractPath=join(root,'vision.json');await writeFile(contractPath,JSON.stringify(contract));cfg.generationEnabled=true;cfg.provider={...cfg.provider,apiKey:'synthetic-not-real',baseUrl:contract.base_url,allowedHosts:['vision.example.test','fixture.ypcc.invalid'],visionModel:contract.actual_model,rateVersion:contract.registry_version,visionContractPath:contractPath,visionDailyBudgetMicro:400};
 const store=storage(cfg),{principal:p}=await account(db),product=await createProduct(db.pool,p),assetIds:string[]=[];
 for(let i=0;i<3;i++){const bytes=await sharp({create:{width:640,height:800,channels:3,background:{r:20+i,g:80,b:180}}}).jpeg().toBuffer(),grant=await createUploadGrant(db.pool,cfg,p,{purpose:'PRODUCT_PHOTO',product_id:product.product_id,file_name:'synthetic-'+i+'.jpg',mime_type:'image/jpeg',size_bytes:bytes.length,sha256:sha256(bytes)});await uploadAsset(db.pool,store,grant.asset_id,grant.headers['x-upload-token']!,bytes);await completeAsset(db.pool,p,grant.asset_id,{sha256:sha256(bytes)});assetIds.push(grant.asset_id);}
 await transaction(db.pool,c=>bindPhotos(c,p,product.product_id,{asset_ids:assetIds,expected_revision:0}));const analysis=await transaction(db.pool,c=>createAnalysis(c,cfg,p,product.product_id,{photo_version:1}));
 let visionCalls=0;const vision=new VisionAnalysisService(db.pool,cfg,store,new VisionClient(cfg,async()=>{visionCalls++;const profile=rawProfile(),remap=new Map([['asset-a',assetIds[0]!],['asset-b',assetIds[1]!],['asset-c',assetIds[2]!]]);profile.photo_roles.forEach(r=>r.asset_id=remap.get(r.asset_id)!);profile.evidence.forEach(e=>e.asset_id=remap.get(e.asset_id)!);[...profile.observations,...profile.label_texts].forEach(o=>o.source_asset_ids=o.source_asset_ids.map(a=>remap.get(a)!));const server=new Set(['schema_version','profile_id','product_id','photo_version','identity_lock_id','profile_hash','revision']),wire=Object.fromEntries(Object.entries(profile).filter(([key])=>!server.has(key))),body={model:contract.actual_model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(wire),refusal:null}}],usage:{prompt_tokens:100,completion_tokens:100}},bytes=Buffer.from(JSON.stringify(body));return{status:200,bytes,headers:{},json:()=>body};}));
 const visualLease=(await claimStage(db.pool,id('visionworker'),['ANALYZE']))!;if(visualLease.scope_id!==analysis.analysis_id)throw new Error('Unexpected analysis scope');await completeStage(db.pool,visualLease,await vision.handle(visualLease,new AbortController().signal));
 const ready=(await db.pool.query('SELECT data FROM analysis_jobs WHERE id=$1',[analysis.analysis_id])).rows[0].data,profile:DTO<'Profile'>=(await db.pool.query('SELECT data FROM profile_versions WHERE id=$1',[ready.profile_id])).rows[0].data;
 const request:DTO<'PlanRequest'>={product_id:product.product_id,photo_version:1,profile_id:profile.profile_id,identity_lock_id:profile.identity_lock_id,preset_id:'minimal-clean',preset_version:'3.1.0',variant_id:'minimal-clean.photo-layout',variant_version:'3.1.0'},plan=await transaction(db.pool,c=>createPlan(c,cfg,p,request));const lease=(await claimStage(db.pool,id('planworker'),['PLAN']))!;if(lease.scope_id!==plan.plan_id)throw new Error('Unexpected plan scope');
 let inferences=0;const app=await buildApp({cfg,pool:db.pool,inferenceHttp:async()=>{inferences++;return{status:200,headers:{'content-type':'text/event-stream'},bytes:syntheticSse(admission),json:()=>null};}});const origin=await app.listen({host:'127.0.0.1',port:0});cfg.publicBaseUrl=origin;cfg.codex.gatewayOrigin=origin;
 const controller=new AbortController(),consumer=new ToolConsumer(db.pool,id('tools'),contentTools(db.pool)),task=consumer.run(controller.signal),launcher=new OutputFailureLauncher(mode),runtime=new CodexRuntimeAdapter(db.pool,cfg,launcher),service=new ContentPlanningService(db.pool,cfg,runtime);
 return{cfg,p,admission,store,assetIds,analysis,profile,product,request,plan,lease,service,runtime,launcher,app,controller,counts:()=>({visionCalls,inferences,launches:launcher.launches}),close:async()=>{controller.abort();await task;await app.close();await db.pool.query("UPDATE stage_runs SET state='CANCELLED' WHERE scope_type='PLAN' AND scope_id=$1 AND state NOT IN ('SUCCEEDED','FAILED')",[plan.plan_id]);await rm(root,{recursive:true,force:true});}};
}
