import {lstat,mkdir,open,link,unlink,readdir} from 'node:fs/promises';
import {resolve,relative,isAbsolute,dirname,join,sep} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {parseEnv} from 'node:util';
import type {Config} from '../../src/api/config.js';
export class LocalSetupError extends Error{constructor(readonly code:string){super(code);}}
export function setupAssert(value:unknown,code:string):asserts value{if(!value)throw new LocalSetupError(code);}
export function projectPath(root:string,path:string):string{const full=resolve(root,path),rel=relative(root,full);setupAssert(rel!==''&&!rel.startsWith('..')&&!isAbsolute(rel),'LOCAL_SETUP_PATH_OUTSIDE_PROJECT');return full;}
/** No replacement/following of an existing file, link, junction or special file. */
export async function setupPath(root:string,path:string,kind:'file'|'directory',createParent=false):Promise<boolean>{
 const full=projectPath(root,path),parts=relative(root,full).split(sep);let current=resolve(root);
 for(let n=0;n<parts.length;n++){current=join(current,parts[n]!);const last=n===parts.length-1;let stat;
  try{stat=await lstat(current);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw new LocalSetupError('LOCAL_SETUP_PATH_UNAVAILABLE');
   if(!last&&createParent){try{await mkdir(current,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw new LocalSetupError('LOCAL_SETUP_PATH_UNAVAILABLE');}stat=await lstat(current);}else return false;}
  setupAssert(!stat.isSymbolicLink()&&(last?kind==='file'?stat.isFile():stat.isDirectory():stat.isDirectory()),'LOCAL_SETUP_PATH_UNSAFE');
 }
 return true;
}
export async function setupRead(root:string,path:string,max=131072):Promise<Buffer>{
 setupAssert(await setupPath(root,path,'file'),'LOCAL_SETUP_FILE_MISSING');const handle=await open(projectPath(root,path),'r');
 try{const before=await handle.stat();setupAssert(before.isFile()&&before.size>0&&before.size<=max,'LOCAL_SETUP_FILE_INVALID');const buffer=Buffer.alloc(max+1);let used=0;
  while(used<buffer.length){const result=await handle.read(buffer,used,buffer.length-used,used);if(!result.bytesRead)break;used+=result.bytesRead;}
  const after=await handle.stat(),current=await lstat(projectPath(root,path));
  setupAssert(used===before.size&&used<=max&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs&&!current.isSymbolicLink()&&current.ino===before.ino&&current.dev===before.dev&&current.size===before.size,'LOCAL_SETUP_FILE_CHANGED');
  return buffer.subarray(0,used);
 }finally{await handle.close();}
}
export async function writeSetupNew(root:string,path:string,bytes:Buffer):Promise<boolean>{
 const full=projectPath(root,path);if(await setupPath(root,path,'file',true))return false;
 const temp=join(dirname(full),'.setup-'+randomBytes(12).toString('hex')+'.tmp'),h=await open(temp,'wx',0o600);
 try{
  try{await h.writeFile(bytes);await h.sync();}finally{await h.close();}
  try{await link(temp,full);return true;}catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST'){await setupPath(root,path,'file');return false;}throw new LocalSetupError('LOCAL_SETUP_PUBLISH_FAILED');}
 }finally{await unlink(temp);}
}
export const setupDigest=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
export function port(value:unknown):number{setupAssert(typeof value==='number'&&Number.isSafeInteger(value)&&value>=1024&&value<=65535,'LOCAL_SETUP_PORT_INVALID');return value;}
export interface LocalSetupOptions{projectRoot:string;envFile?:string;runtimeRoot?:string;httpPort?:number;postgresPort?:number}
export interface LocalSetupSettings{projectRoot:string;envFile:string;runtimeRoot:string;httpOrigin:string;httpPort:number;postgresPort:number;databaseUrl:string;databaseUser:'ypcc';databaseName:'ypcc';databasePassword:string;credentialHash:string;}
export function loopbackHttpOrigin(cfg:Pick<Config,'env'|'host'|'port'|'publicBaseUrl'|'tlsCert'|'tlsKey'>):URL{
 setupAssert(cfg.env==='development'&&['127.0.0.1','localhost','::1'].includes(cfg.host),'LOCAL_SETUP_LOOPBACK_DEVELOPMENT_REQUIRED');
 let origin:URL;try{origin=new URL(cfg.publicBaseUrl);}catch{throw new LocalSetupError('LOCAL_SETUP_HTTP_ORIGIN_INVALID');}
 setupAssert(origin.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(origin.hostname)&&!origin.username&&!origin.password&&!origin.search&&!origin.hash&&origin.pathname==='/'
  &&!cfg.tlsCert&&!cfg.tlsKey&&Number(origin.port||80)===cfg.port,'LOCAL_SETUP_HTTP_ONLY_REVIEW_REQUIRED');return origin;
}
export function localSettingsFromValues(root:string,envFile:string,values:Record<string,string>,options:LocalSetupOptions):LocalSetupSettings{
 setupAssert(values.APP_ENV==='development'&&values.DEV_MODE==='true','LOCAL_SETUP_DEVELOPMENT_CONFIG_REQUIRED');
 for(const key of ['PAYMENTS_ENABLED','PROVIDER_GENERATION_ENABLED','COMMUNITY_PUBLISHING_ENABLED','CODEX_SERVICE_ENABLED','PLUS_IMAGE_RENDER_ENABLED','PLUS_VIDEO_RENDER_ENABLED','ASR_SERVICE_ENABLED','LISTENING_SERVICE_ENABLED'])
  setupAssert(!values[key]||values[key]==='false','LOCAL_SETUP_PAID_FLAGS_MUST_STAY_OFF');
 setupAssert(!values.DB_TLS_MODE||values.DB_TLS_MODE==='disable','LOCAL_SETUP_EXTERNAL_DATABASE_REFUSED');
 setupAssert(values.STORAGE_DRIVER==='local'&&typeof values.SIGNING_KEY==='string'&&values.SIGNING_KEY.length>=32,'LOCAL_SETUP_CONFIG_INCOMPLETE');
 const httpPort=port(Number(values.PORT));const origin=loopbackHttpOrigin({env:'development',host:values.HOST??'',port:httpPort,publicBaseUrl:values.PUBLIC_BASE_URL??'',tlsCert:values.TLS_CERT_PATH??'',tlsKey:values.TLS_KEY_PATH??''});
 let url:URL;try{url=new URL(values.DATABASE_URL??'');}catch{throw new LocalSetupError('LOCAL_SETUP_CONFIG_INCOMPLETE');}
 setupAssert(url.protocol==='postgresql:'&&url.hostname==='127.0.0.1'&&url.username==='ypcc'&&url.pathname==='/ypcc'&&!url.search&&!url.hash&&/^[a-zA-Z0-9._~-]{16,256}$/.test(decodeURIComponent(url.password)),
  'LOCAL_SETUP_EXTERNAL_DATABASE_REFUSED');const postgresPort=port(Number(url.port));
 const runtimeRoot=projectPath(root,values.RUNTIME_ROOT||'runtime');setupAssert(options.httpPort===undefined||options.httpPort===httpPort,'LOCAL_SETUP_EXISTING_PORT_MISMATCH');
 setupAssert(options.postgresPort===undefined||options.postgresPort===postgresPort,'LOCAL_SETUP_EXISTING_PORT_MISMATCH');
 setupAssert(options.runtimeRoot===undefined||projectPath(root,options.runtimeRoot)===runtimeRoot,'LOCAL_SETUP_EXISTING_RUNTIME_MISMATCH');
 setupAssert(httpPort!==postgresPort,'LOCAL_SETUP_PORT_COLLISION');
 return {projectRoot:resolve(root),envFile:projectPath(root,envFile),runtimeRoot,httpOrigin:origin.origin,httpPort,postgresPort,databaseUrl:url.toString(),databaseUser:'ypcc',databaseName:'ypcc',databasePassword:decodeURIComponent(url.password),credentialHash:setupDigest(url.toString())};
}
export async function readLocalSetup(options:LocalSetupOptions):Promise<LocalSetupSettings>{
 const root=resolve(options.projectRoot),envFile=options.envFile??'.env.local',bytes=await setupRead(root,envFile),text=bytes.toString('utf8');
 const keys=new Set<string>();for(const line of text.split(/\r?\n/)){const match=/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);if(match){setupAssert(!keys.has(match[1]!),'LOCAL_SETUP_DUPLICATE_CONFIG_KEY');keys.add(match[1]!);}}
 let values:Record<string,string>;try{const raw=parseEnv(text);values=Object.fromEntries(Object.entries(raw).filter((entry):entry is [string,string]=>typeof entry[1]==='string'));}catch{throw new LocalSetupError('LOCAL_SETUP_CONFIG_INCOMPLETE');}
 return localSettingsFromValues(root,envFile,values,options);
}
export async function configureLocalHttp(options:LocalSetupOptions):Promise<{state:'CREATED'|'PRESERVED';settings:LocalSetupSettings}>{
 const root=resolve(options.projectRoot),envFile=options.envFile??'.env.local';projectPath(root,envFile);
 if(await setupPath(root,envFile,'file'))return {state:'PRESERVED',settings:await readLocalSetup(options)};
 const runtime=options.runtimeRoot??'runtime',state=join(runtime,'postgres');
 if(await setupPath(root,state,'directory'))setupAssert((await readdir(projectPath(root,state))).length===0,'LOCAL_SETUP_ORPHAN_DATABASE_REFUSED');
 const http=port(options.httpPort??3100),pg=port(options.postgresPort??55432);setupAssert(http!==pg,'LOCAL_SETUP_PORT_COLLISION');
 const password=randomBytes(24).toString('hex'),key=randomBytes(32).toString('hex');
 setupAssert(!/[\r\n#=]/.test(runtime),'LOCAL_SETUP_PATH_INVALID');projectPath(root,runtime);
 const text=['APP_ENV=development','DEV_MODE=true','HOST=127.0.0.1','PORT='+http,'PUBLIC_BASE_URL=http://127.0.0.1:'+http,
  'WEB_ORIGINS=http://127.0.0.1:'+http+',http://localhost:'+http,'RUNTIME_ROOT='+JSON.stringify(runtime.replaceAll('\\','/')),
  'DATABASE_URL=postgresql://ypcc:'+password+'@127.0.0.1:'+pg+'/ypcc','DB_TLS_MODE=disable','SIGNING_KEY='+key,'STORAGE_DRIVER=local','TLS_CERT_PATH=','TLS_KEY_PATH=',
  'PAYMENTS_ENABLED=false','PROVIDER_GENERATION_ENABLED=false','COMMUNITY_PUBLISHING_ENABLED=false','CODEX_SERVICE_ENABLED=false','PLUS_IMAGE_RENDER_ENABLED=false','PLUS_VIDEO_RENDER_ENABLED=false',
  'ASR_SERVICE_ENABLED=false','LISTENING_SERVICE_ENABLED=false'].join('\n')+'\n';
 const created=await writeSetupNew(root,envFile,Buffer.from(text));return {state:created?'CREATED':'PRESERVED',settings:await readLocalSetup(options)};
}
