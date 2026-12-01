import {spawn} from 'node:child_process';
import {mkdir,readdir,open,unlink} from 'node:fs/promises';
import {join,resolve,relative} from 'node:path';
import pg from 'pg';
import {verifyLocalInstanceEvidence,type LocalInstanceEvidence} from './database-identity.js';
import {setupAssert,setupPath,setupRead,writeSetupNew,setupDigest,LocalSetupError,type LocalSetupSettings} from './local-config.js';
export interface LocalDatabaseReport{event:'local_database_prepared';cluster:'CREATED'|'PRESERVED';database:'CREATED'|'PRESERVED';migrations:number;presets:number;variants:number;started_by_this_run:boolean;stopped_by_this_run:boolean;credentials_printed:false;}
interface Marker{version:'YPCC-NATIVE-LOCAL-DB-1';data_directory:string;port:number;credential_sha256:string;}
async function native(s:LocalSetupSettings,binary:'initdb'|'pg_ctl',args:string[],timeoutMs=60000):Promise<{code:number}>{
 setupAssert(process.platform==='win32','LOCAL_SETUP_NATIVE_WINDOWS_REQUIRED');
 const exe=join(s.projectRoot,'runtime/tools/pgsql/bin',binary+'.exe');setupAssert(await setupPath(s.projectRoot,exe,'file'),'LOCAL_SETUP_POSTGRES_TOOLS_MISSING');
 return new Promise((done,reject)=>{const child=spawn(exe,args,{cwd:s.projectRoot,windowsHide:true,shell:false,stdio:binary==='pg_ctl'?'ignore':['ignore','pipe','pipe'],
  env:{PATH:process.env.PATH??'',SystemRoot:process.env.SystemRoot??'',WINDIR:process.env.WINDIR??'',TEMP:join(s.runtimeRoot,'tmp'),TMP:join(s.runtimeRoot,'tmp')}});
  let size=0,failed=false;const timer=setTimeout(()=>{failed=true;child.kill();},timeoutMs);
  for(const stream of [child.stdout,child.stderr])stream?.on('data',(b:Buffer)=>{size+=b.length;if(size>262144){failed=true;child.kill();}});
  child.once('error',()=>{clearTimeout(timer);reject(new LocalSetupError('LOCAL_SETUP_NATIVE_TOOL_UNAVAILABLE'));});
  child.once('close',code=>{clearTimeout(timer);if(failed||code===null)reject(new LocalSetupError('LOCAL_SETUP_NATIVE_INCOMPLETE'));else done({code});});
 });
}
async function dirs(s:LocalSetupSettings){for(const path of [join(s.runtimeRoot,'tmp'),join(s.runtimeRoot,'postgres')]){
 await setupPath(s.projectRoot,join(path,'.path-check'),'file',true);setupAssert(await setupPath(s.projectRoot,path,'directory'),'LOCAL_SETUP_PATH_UNSAFE');}}
function state(s:LocalSetupSettings){const folder=join(s.runtimeRoot,'postgres');return{folder,data:join(folder,'data'),password:join(folder,'init-password'),marker:join(folder,'local-owner.json'),lock:join(folder,'setup.lock'),log:join(folder,'server.log')};}
function expected(s:LocalSetupSettings):Marker{return{version:'YPCC-NATIVE-LOCAL-DB-1',data_directory:relative(s.projectRoot,state(s).data).split('\\').join('/'),port:s.postgresPort,credential_sha256:s.credentialHash};}
export async function ownedLocalDatabase(s:LocalSetupSettings):Promise<boolean>{
 const p=state(s);if(!await setupPath(s.projectRoot,p.marker,'file'))return false;
 let raw:unknown;try{raw=JSON.parse((await setupRead(s.projectRoot,p.marker)).toString('utf8'));}catch{throw new LocalSetupError('LOCAL_SETUP_DATABASE_OWNER_MISMATCH');}
 setupAssert(JSON.stringify(raw)===JSON.stringify(expected(s)),'LOCAL_SETUP_DATABASE_OWNER_MISMATCH');return true;
}
async function status(s:LocalSetupSettings):Promise<boolean>{const r=await native(s,'pg_ctl',['-D',state(s).data,'status'],15000);setupAssert(r.code===0||r.code===3,'LOCAL_SETUP_DATABASE_STATUS_UNCERTAIN');return r.code===0;}
async function verifyInstance(s:LocalSetupSettings):Promise<void>{
 const url=new URL(s.databaseUrl);url.pathname='/postgres';const pool=new pg.Pool({connectionString:url.toString(),max:1,connectionTimeoutMillis:5000,statement_timeout:5000});
 try{
  const path=join(state(s).data,'postmaster.pid'),before=await setupRead(s.projectRoot,path,16384);
  // Return native directory/PID bytes as ASCII hex: the SQL_ASCII bootstrap
  // under Chinese Windows paths must never be decoded as UTF8 text.
  const row=(await pool.query<LocalInstanceEvidence>("SELECT encode(convert_to(current_setting('data_directory'),'SQL_ASCII'),'hex') AS data_hex,encode(pg_read_binary_file('postmaster.pid',0,16384),'hex') AS pid_hex,current_setting('port') AS port,current_setting('listen_addresses') AS listen_addresses")).rows[0]!;
  verifyLocalInstanceEvidence(before,await setupRead(s.projectRoot,path,16384),row,s.postgresPort);
 }catch(error){if(error instanceof LocalSetupError)throw error;const code=error&&typeof error==='object'&&'code'in error&&typeof error.code==='string'&&/^[0-9A-Z]{5}$/.test(error.code)?error.code:'UNKNOWN';throw new LocalSetupError('LOCAL_SETUP_DATABASE_CONNECT_FAILED_'+code);}finally{await pool.end();}
}
async function pidIdentity(s:LocalSetupSettings):Promise<string>{
 const bytes=await setupRead(s.projectRoot,join(state(s).data,'postmaster.pid'),16384),rows=bytes.toString('latin1').split(/\r?\n/);
 setupAssert(/^[1-9][0-9]*$/.test(rows[0]??'')&&/^[0-9]+$/.test(rows[2]??'')&&Number(rows[3])===s.postgresPort,'LOCAL_SETUP_DATABASE_IDENTITY_UNCERTAIN');
 return rows[0]+':'+rows[2]+':'+rows[3];
}
async function session(s:LocalSetupSettings,allowUnmarked=false):Promise<{started:boolean;stop():Promise<void>}>{
 setupAssert(allowUnmarked||await ownedLocalDatabase(s),'LOCAL_SETUP_DATABASE_OWNER_REQUIRED');await dirs(s);
 setupAssert(await setupPath(s.projectRoot,join(state(s).data,'PG_VERSION'),'file'),'LOCAL_SETUP_DATABASE_CLUSTER_MISSING');
 const launchPath=join(state(s).folder,'launch.lock');let launch;try{launch=await open(launchPath,'wx',0o600);}catch{throw new LocalSetupError('LOCAL_SETUP_DATABASE_START_LOCKED');}
 try{
 await setupPath(s.projectRoot,state(s).log,'file');
 const running=await status(s);let started=false;
 if(!running){const result=await native(s,'pg_ctl',['-D',state(s).data,'-l',state(s).log,'-o','-p '+s.postgresPort+' -h 127.0.0.1','-w','-t','30','start']);
  setupAssert(result.code===0,'LOCAL_SETUP_DATABASE_START_FAILED');started=true;}
 const identity=await pidIdentity(s);
 const stop=async()=>{if(!started)return;
  if(!await setupPath(s.projectRoot,join(state(s).data,'postmaster.pid'),'file')){setupAssert(!await status(s),'LOCAL_SETUP_DATABASE_IDENTITY_UNCERTAIN');started=false;return;}
  setupAssert(await pidIdentity(s)===identity,'LOCAL_SETUP_DATABASE_INSTANCE_CHANGED');
  const result=await native(s,'pg_ctl',['-D',state(s).data,'-m','fast','-w','-t','30','stop']);setupAssert(result.code===0,'LOCAL_SETUP_DATABASE_STOP_UNCONFIRMED');started=false;};
 try{await verifyInstance(s);}catch(error){await stop();throw error;}
 return{started:!running,stop};
 }finally{await launch.close();await unlink(launchPath);}
}
export const localDatabaseSession=(s:LocalSetupSettings)=>session(s);
/** Read-only operational status. A normally stopped prepared cluster is not an
 * instruction to regenerate credentials, initialize a new cluster or run SQL. */
export async function inspectLocalDatabase(s:LocalSetupSettings):Promise<'UNPREPARED'|'RUNNING'|'STOPPED'>{
 if(!await ownedLocalDatabase(s)||!await setupPath(s.projectRoot,join(state(s).data,'PG_VERSION'),'file'))return 'UNPREPARED';
 return await status(s)?'RUNNING':'STOPPED';
}
/** All DB migration/seed work is explicit. No password reset or cluster deletion. */
export async function prepareLocalDatabase(s:LocalSetupSettings,adoptExisting=false):Promise<LocalDatabaseReport>{
 await dirs(s);const p=state(s);let lock;try{lock=await open(p.lock,'wx',0o600);}catch{throw new LocalSetupError('LOCAL_SETUP_DATABASE_LOCKED');}
 let live:Awaited<ReturnType<typeof session>>|undefined;
 try{
  const version=await setupPath(s.projectRoot,join(p.data,'PG_VERSION'),'file'),owned=await ownedLocalDatabase(s);
  setupAssert(!version||owned||adoptExisting,'LOCAL_SETUP_EXISTING_DATABASE_REVIEW_REQUIRED');
  if(!version){
   if(await setupPath(s.projectRoot,p.data,'directory'))setupAssert((await readdir(p.data)).length===0,'LOCAL_SETUP_PARTIAL_DATABASE_REFUSED');else await mkdir(p.data,{mode:0o700});
   const password=Buffer.from(s.databasePassword+'\n');if(!await writeSetupNew(s.projectRoot,p.password,password))setupAssert(setupDigest(await setupRead(s.projectRoot,p.password))===setupDigest(password),'LOCAL_SETUP_DATABASE_CREDENTIAL_MISMATCH');
   // EDB bootstrap SQL under Chinese Windows paths needs an ASCII template.
   // The actual application DB is separately UTF8/template0, never SQL_ASCII.
   const result=await native(s,'initdb',['-D',p.data,'-U','ypcc','-A','scram-sha-256','--pwfile',p.password,'--encoding=SQL_ASCII','--locale=C'],120000);
   setupAssert(result.code===0,'LOCAL_SETUP_DATABASE_INITIALIZATION_FAILED');
  }
  live=await session(s,!owned&&(!version||adoptExisting));
  if(!owned){const created=await writeSetupNew(s.projectRoot,p.marker,Buffer.from(JSON.stringify(expected(s))+'\n'));setupAssert(created||await ownedLocalDatabase(s),'LOCAL_SETUP_DATABASE_OWNER_MISMATCH');}
  const url=new URL(s.databaseUrl);url.pathname='/postgres';const admin=new pg.Pool({connectionString:url.toString(),max:1,connectionTimeoutMillis:5000,statement_timeout:15000});
  let exists=false;try{exists=!!(await admin.query("SELECT 1 FROM pg_database WHERE datname='ypcc'")).rowCount;if(!exists)await admin.query("CREATE DATABASE ypcc TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'");}finally{await admin.end();}
  const pool=new pg.Pool({connectionString:s.databaseUrl,max:2,connectionTimeoutMillis:5000,statement_timeout:20000});let migrations=0,presets=0,variants=0;
  try{setupAssert((await pool.query("SELECT pg_encoding_to_char(encoding) AS encoding FROM pg_database WHERE datname=current_database()")).rows[0].encoding==='UTF8','LOCAL_SETUP_DATABASE_ENCODING_MISMATCH');
   const {migrate}=await import('../../src/api/db/migrate.js'),{seed}=await import('../../src/api/db/seed.js');await migrate(pool);await seed(pool);
   const r=(await pool.query('SELECT (SELECT count(*)::int FROM schema_migrations) AS migrations,(SELECT count(*)::int FROM presets) AS presets,(SELECT count(*)::int FROM execution_variants) AS variants')).rows[0];({migrations,presets,variants}=r);
  }finally{await pool.end();}
  const started=live.started;await live.stop();live=undefined;
  return{event:'local_database_prepared',cluster:version?'PRESERVED':'CREATED',database:exists?'PRESERVED':'CREATED',migrations,presets,variants,started_by_this_run:started,stopped_by_this_run:started,credentials_printed:false};
 }catch(error){if(error instanceof LocalSetupError)throw error;throw new LocalSetupError('LOCAL_SETUP_DATABASE_PREPARE_FAILED');}
 finally{try{await live?.stop();}finally{await lock.close();await unlink(p.lock);}}
}
