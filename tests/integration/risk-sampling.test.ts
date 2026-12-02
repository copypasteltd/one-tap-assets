import {it,expect,beforeAll,afterAll} from 'vitest';
import {mkdir,readFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import sharp from 'sharp';
import {config,inside,type Config} from '../../src/api/config';
import {id,addSeconds,sha256,hash} from '../../src/api/lib/crypto';
import {nativeCommand} from '../../src/worker/media/native';
import {extractEvidenceFrames} from '../../src/worker/review/evidence';
import {extractChangeAwareFrames,verifyChangeSamplingProof} from '../../src/worker/review/change-evidence';
import {samplingContract} from '../../src/worker/review/sampling-policy';
let cfg:Config,root:string,path:string;const policy=samplingContract('a'.repeat(64)),signal=()=>new AbortController().signal;
beforeAll(async()=>{cfg=config({env:'test',devMode:true,paymentsEnabled:false,generationEnabled:false,publishingEnabled:false});root=inside(cfg.runtimeRoot,'tests/risk-sampling/'+id('fixture'));await mkdir(root,{recursive:true});path=join(root,'brief-local-patch.mp4');
 await nativeCommand(cfg,process.env.FFMPEG_PATH?.trim()||'ffmpeg',['-v','error','-nostdin','-n','-threads','2','-filter_threads','1','-f','lavfi','-i','color=c=0x5385a0:s=384x384:r=30:d=3',
 '-vf',"drawbox=x=128:y=128:w=32:h=32:color=red:t=fill:enable='eq(n,15)+eq(n,45)+eq(n,75)'",'-an','-c:v','libx264','-threads','2','-crf','0','-pix_fmt','yuv420p',path],{cwd:root,timeoutMs:30000});});
afterAll(async()=>{if(root)await rm(root,{recursive:true,force:true});});
it('adds an actual one-frame small local change absent from the original one-second/scene selection without dropping any old frame',async()=>{
 const legacy=await extractEvidenceFrames(cfg,path,join(root,'legacy'),90,[],addSeconds(60),signal());expect(legacy.some(f=>f.index===15)).toBe(false);
 const changed=await extractChangeAwareFrames(cfg,path,join(root,'changed'),90,[],addSeconds(60),signal(),policy);expect(legacy.every(f=>changed.frames.some(g=>g.index===f.index))).toBe(true);
 for(const at of [15,45,75])for(const n of [at-1,at,at+1])expect(changed.frames.some(f=>f.index===n)).toBe(true);
 const frame=changed.frames.find(f=>f.index===15)!,pixels=await sharp(frame.bytes).extract({left:132,top:132,width:20,height:20}).raw().toBuffer();expect(pixels[0]).toBeGreaterThan(200);expect(pixels[1]).toBeLessThan(50);
 expect(changed.proof.source_sha256).toBe(sha256(await readFile(path)));expect(changed.proof.scan_frames).toBe(90);expect(changed.proof.changes.some(c=>c.index===15)).toBe(true);
 expect((await readdir(join(root,'changed'))).some(n=>n.startsWith('change-scan-'))).toBe(false);
 const corrupted=structuredClone(changed.proof);corrupted.frames=corrupted.frames.filter(f=>f.index!==15);const{proof_hash,...body}=corrupted;corrupted.proof_hash=hash(body);
 expect(()=>verifyChangeSamplingProof(corrupted,policy,changed.proof.source_sha256,90,[],corrupted.frames)).toThrowError(expect.objectContaining({code:'REVIEW_CHANGE_PROOF_INVALID'}));
});
it('scans only the confirmed range, keeps absolute indices and original boundary/last frames, and ignores outside changes',async()=>{
 const range={start_frame:31,end_frame:60},result=await extractChangeAwareFrames(cfg,path,join(root,'range'),90,[32,48],addSeconds(60),signal(),policy,range);
 expect(result.frames.every(f=>f.index>=31&&f.index<60)).toBe(true);for(const n of [31,32,44,45,46,48,59])expect(result.frames.some(f=>f.index===n)).toBe(true);
 expect(result.proof.changes.every(c=>c.index>=31&&c.index<60)).toBe(true);expect(result.proof.scan_frames).toBe(29);expect(result.frames.every(f=>f.timeMs===Math.round(f.index*1000/30))).toBe(true);
});
it('rejects cancellation, original deadline, scan capacity and incorrect actual frame count instead of silently thinning',async()=>{
 const c=new AbortController();c.abort();for(const [frames,deadline,s]of [[90,addSeconds(60),c.signal],[90,new Date(Date.now()-1).toISOString(),signal()]] as const)await expect(extractChangeAwareFrames(cfg,path,join(root,id('no')),frames,[],deadline,s,policy)).rejects.toMatchObject({code:'REVIEW_CHANGE_SCAN_INTERRUPTED'});
 await expect(extractChangeAwareFrames(cfg,path,join(root,id('cap')),3601,[],addSeconds(60),signal(),policy)).rejects.toMatchObject({code:'REVIEW_CHANGE_SCAN_CAPACITY'});
 await expect(extractChangeAwareFrames(cfg,path,join(root,id('short')),91,[],addSeconds(60),signal(),policy)).rejects.toMatchObject({code:'REVIEW_CHANGE_SCAN_INCOMPLETE'});
});
