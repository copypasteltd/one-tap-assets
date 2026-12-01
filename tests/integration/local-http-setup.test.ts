import {it,expect,afterAll} from 'vitest';
import {createServer} from 'node:net';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {resolve,join,relative} from 'node:path';
import {mkdir,readFile,writeFile,rename,stat,readdir} from 'node:fs/promises';
import pg from 'pg';
import {configureLocalHttp,type LocalSetupSettings} from '../../scripts/setup/local-config';
import {prepareLocalDatabase,localDatabaseSession,ownedLocalDatabase,inspectLocalDatabase} from '../../scripts/setup/native-database';
let settings:LocalSetupSettings|undefined,live:Awaited<ReturnType<typeof localDatabaseSession>>|undefined;
const root=resolve('runtime/tests/native-http-setup',randomUUID());
afterAll(async()=>{await live?.stop();});
async function freePort(){const s=createServer();await new Promise<void>(done=>s.listen(0,'127.0.0.1',done));const a=s.address();if(!a||typeof a==='string')throw new Error('Missing test port');await new Promise<void>(done=>s.close(()=>done()));return a.port;}
async function cli(...args:string[]){return new Promise<{exit:number|null;stdout:string;stderr:string}>((done,reject)=>{
 const child=spawn(process.execPath,['--import','tsx','scripts/dev-setup.ts',...args],{cwd:process.cwd(),shell:false,windowsHide:true,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TEMP:root,TMP:root},stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';const timeout=setTimeout(()=>child.kill(),120000);child.stdout.on('data',b=>stdout+=b.toString());child.stderr.on('data',b=>stderr+=b.toString());
 child.once('error',e=>{clearTimeout(timeout);reject(e);});child.once('close',exit=>{clearTimeout(timeout);done({exit,stdout,stderr});});
});}
it('initializes an isolated real native UTF8 database without TLS files or retained setup server, then preserves all configuration bytes',async()=>{
 await mkdir(root,{recursive:true});const options={projectRoot:process.cwd(),envFile:join(root,'.env.local'),runtimeRoot:join(root,'state'),httpPort:await freePort(),postgresPort:await freePort()};
 const created=await configureLocalHttp(options);settings=created.settings;const configBytes=await readFile(settings.envFile),realConfig=await readFile('.env.local');
 const report=await prepareLocalDatabase(settings);expect(report).toMatchObject({event:'local_database_prepared',cluster:'CREATED',database:'CREATED',presets:10,variants:14,started_by_this_run:true,stopped_by_this_run:true,credentials_printed:false});
 expect(report.migrations).toBe((await readdir('src/api/db/migrations')).filter(x=>x.endsWith('.sql')).length);
 await expect(stat(join(settings.runtimeRoot,'postgres/data/postmaster.pid'))).rejects.toMatchObject({code:'ENOENT'});
 expect(await readFile(settings.envFile)).toEqual(configBytes);expect(await readFile('.env.local')).toEqual(realConfig);
 await expect(stat(join(settings.runtimeRoot,'tls'))).rejects.toMatchObject({code:'ENOENT'});expect(await ownedLocalDatabase(settings)).toBe(true);expect(await inspectLocalDatabase(settings)).toBe('STOPPED');
 const first=await localDatabaseSession(settings);live=first;const pool=new pg.Pool({connectionString:settings.databaseUrl,max:1});
 try{await pool.query('CREATE TABLE setup_preservation_probe(id integer PRIMARY KEY,value text)');await pool.query("INSERT INTO setup_preservation_probe VALUES(1,'synthetic retained data')");expect((await pool.query('SHOW server_encoding')).rows[0].server_encoding).toBe('UTF8');}finally{await pool.end();}
 await first.stop();live=undefined;
 const repeated=await prepareLocalDatabase(settings);expect(repeated).toMatchObject({cluster:'PRESERVED',database:'PRESERVED',presets:10,variants:14,stopped_by_this_run:true});
 expect(await readFile(settings.envFile)).toEqual(configBytes);const preserved=await configureLocalHttp(options);expect(preserved.state).toBe('PRESERVED');
 const session=await localDatabaseSession(settings);live=session;const check=new pg.Pool({connectionString:settings.databaseUrl,max:1});try{expect((await check.query('SELECT value FROM setup_preservation_probe WHERE id=1')).rows[0].value).toBe('synthetic retained data');}finally{await check.end();}
 await session.stop();live=undefined;
},180000);
it('does not stop a preexisting owned native instance when repeated preparation did not start it',async()=>{
 if(!settings)throw new Error('Missing initial fixture');live=await localDatabaseSession(settings);
 expect(await inspectLocalDatabase(settings)).toBe('RUNNING');
 const report=await prepareLocalDatabase(settings);expect(report).toMatchObject({cluster:'PRESERVED',database:'PRESERVED',started_by_this_run:false,stopped_by_this_run:false});
 const pool=new pg.Pool({connectionString:settings.databaseUrl,max:1});try{expect((await pool.query('SELECT value FROM setup_preservation_probe WHERE id=1')).rows).toHaveLength(1);}finally{await pool.end();}
 await live.stop();live=undefined;
},90000);
it('refuses an unmarked existing cluster before migration, rejects mismatched owner metadata and preserves existing data and keys',async()=>{
 if(!settings)throw new Error('Missing initial fixture');const marker=join(settings.runtimeRoot,'postgres/local-owner.json'),saved=await readFile(marker),original=await readFile(settings.envFile);
 await rename(marker,marker+'.saved');try{await expect(prepareLocalDatabase(settings)).rejects.toMatchObject({code:'LOCAL_SETUP_EXISTING_DATABASE_REVIEW_REQUIRED'});await expect(stat(join(settings.runtimeRoot,'postgres/data/postmaster.pid'))).rejects.toMatchObject({code:'ENOENT'});}finally{await rename(marker+'.saved',marker);}
 await writeFile(marker,JSON.stringify({...JSON.parse(saved.toString()),port:settings.postgresPort+1}));try{await expect(localDatabaseSession(settings)).rejects.toMatchObject({code:'LOCAL_SETUP_DATABASE_OWNER_MISMATCH'});}finally{await writeFile(marker,saved);}
 expect(await readFile(settings.envFile)).toEqual(original);
 const adopted=await readFile(marker);await rename(marker,marker+'.saved');try{expect((await prepareLocalDatabase(settings,true)).cluster).toBe('PRESERVED');}finally{await writeFile(marker,adopted);}
 expect(await readFile(settings.envFile)).toEqual(original);
},90000);
it('runs the real split configure CLI without leaking credentials and leaves an existing legacy HTTPS file untouched',async()=>{
 if(!settings)throw new Error('Missing initial fixture');const relativeEnv=relative(process.cwd(),settings.envFile),before=await readFile(settings.envFile);
 const status=await cli('--phase=configure','--env-file='+relativeEnv);expect(status.exit,status.stderr).toBe(0);expect(status.stdout).toContain('HTTP_ONLY_LOOPBACK');expect(status.stdout).toContain('PRESERVED');
 expect(status.stdout+status.stderr).not.toContain(settings.databasePassword);expect(status.stdout).not.toMatch(/postgresql:|SIGNING_KEY=/);expect(await readFile(settings.envFile)).toEqual(before);
 const legacy=join(root,'legacy.env'),text=before.toString().replace(settings.httpOrigin,'https://localhost:'+settings.httpPort);await writeFile(legacy,text);
 const failed=await cli('--phase=configure','--env-file='+relative(process.cwd(),legacy));expect(failed.exit).toBe(1);expect(JSON.parse(failed.stderr).code).toBe('LOCAL_SETUP_HTTP_ONLY_REVIEW_REQUIRED');
 expect(failed.stdout+failed.stderr).not.toContain(settings.databasePassword);expect(await readFile(legacy)).toEqual(Buffer.from(text));
 const duplicate=await cli('--phase=configure','--phase=database');expect(duplicate.exit).toBe(1);expect(JSON.parse(duplicate.stderr).code).toBe('LOCAL_SETUP_ARGUMENT_INVALID');
});

it('starts the actual HTTP API and three background services once against the isolated cluster, then closes only owned services and retains data',async()=>{
 if(!settings)throw new Error('Missing initial fixture');const {build}=await import('esbuild'),out=join(root,'build');
 await build({entryPoints:['src/api/main.ts','src/worker/main.ts','src/ops/agent-doctor.ts','src/worker/tool-gateway/mcp-main.ts','src/worker/lifecycle/reaper-main.ts','src/worker/lifecycle/media-maintenance-main.ts','src/worker/lifecycle/privacy-journal-main.ts'],
  outdir:out,outbase:'src',bundle:true,platform:'node',target:'node24',format:'esm',packages:'external',sourcemap:true});
 const before=await readFile(settings.envFile),real=await readFile('.env.local');
 const result=await new Promise<{exit:number|null;stdout:string;stderr:string}>((done,reject)=>{
  const child=spawn(process.execPath,['--import','tsx','scripts/delivery/start.ts','--once'],{cwd:process.cwd(),shell:false,windowsHide:true,stdio:['ignore','pipe','pipe'],
   env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TEMP:root,TMP:root,YPCC_LOCAL_ENV_FILE:relative(process.cwd(),settings!.envFile),YPCC_BUILD_ROOT:relative(process.cwd(),out)}});
  let stdout='',stderr='';const timeout=setTimeout(()=>child.kill('SIGTERM'),90000);
  child.stdout.on('data',b=>stdout+=b.toString());child.stderr.on('data',b=>stderr+=b.toString());child.once('error',e=>{clearTimeout(timeout);reject(e);});
  child.once('close',exit=>{clearTimeout(timeout);done({exit,stdout,stderr});});
 });
 expect(result.exit,result.stderr).toBe(0);const lines=result.stdout.split(/\r?\n/).filter(Boolean).flatMap(line=>{try{return[JSON.parse(line)];}catch{return[];}});
 expect(lines.some(r=>r.event==='local_stack_ready'&&r.api===settings!.httpOrigin&&r.payments_enabled===false&&r.generation_enabled===false&&r.codex_enabled===false)).toBe(true);
 for(const event of ['worker_ready','reaper_ready','media_maintenance_ready'])expect(lines.some(r=>r.event===event)).toBe(true);
 expect(result.stdout+result.stderr).not.toContain(settings.databasePassword);expect(result.stdout).not.toContain('https://localhost');
 expect(await readFile(settings.envFile)).toEqual(before);expect(await readFile('.env.local')).toEqual(real);
 await expect(stat(join(settings.runtimeRoot,'postgres/data/postmaster.pid'))).rejects.toMatchObject({code:'ENOENT'});
 const probe=await localDatabaseSession(settings);live=probe;const pool=new pg.Pool({connectionString:settings.databaseUrl,max:1});
 try{expect((await pool.query('SELECT value FROM setup_preservation_probe WHERE id=1')).rows[0].value).toBe('synthetic retained data');}finally{await pool.end();}
 await probe.stop();live=undefined;
},180000);

it('refuses concurrent launch ownership and a live setup lock without changing the cluster or configuration',async()=>{
 if(!settings)throw new Error('Missing initial fixture');const before=await readFile(settings.envFile),folder=join(settings.runtimeRoot,'postgres');
 for(const name of ['launch.lock','setup.lock']){const path=join(folder,name);await writeFile(path,'synthetic owned lock',{flag:'wx'});
  try{if(name==='launch.lock')await expect(localDatabaseSession(settings)).rejects.toMatchObject({code:'LOCAL_SETUP_DATABASE_START_LOCKED'});
   else await expect(prepareLocalDatabase(settings)).rejects.toMatchObject({code:'LOCAL_SETUP_DATABASE_LOCKED'});
   expect(await readFile(path,'utf8')).toBe('synthetic owned lock');await expect(stat(join(folder,'data/postmaster.pid'))).rejects.toMatchObject({code:'ENOENT'});
  }finally{await (await import('node:fs/promises')).unlink(path);}
 }
 expect(await readFile(settings.envFile)).toEqual(before);
});
