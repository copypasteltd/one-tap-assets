import {it,expect,afterEach} from 'vitest';
import {mkdir,readFile,writeFile,readdir,rm,symlink,lstat} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {configureLocalHttp,readLocalSetup,loopbackHttpOrigin,setupRead,writeSetupNew} from '../../scripts/setup/local-config';
import {probeLocalHttp} from '../../scripts/delivery/local-http';
const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
async function fixture(){const projectRoot=process.cwd(),root=resolve('runtime/tests/http-setup',randomUUID());await mkdir(root,{recursive:true});roots.push(root);
 return{root,projectRoot,options:{projectRoot,envFile:join(root,'.env.local'),runtimeRoot:join(root,'state'),httpPort:31555,postgresPort:55555}};}
it('creates only loopback HTTP configuration, preserves exact private bytes on repetition and never creates certificates',async()=>{
 const f=await fixture(),created=await configureLocalHttp(f.options);expect(created.state).toBe('CREATED');expect(created.settings.httpOrigin).toBe('http://127.0.0.1:31555');
 const bytes=await readFile(f.options.envFile);expect(bytes.toString()).not.toMatch(/https:|localhost[.]crt|BEGIN.*KEY/);expect(created.settings.databasePassword.length).toBe(48);
 await writeFile(f.options.envFile,Buffer.concat([bytes,Buffer.from('# synthetic private comment must survive\r\n')]));const before=await readFile(f.options.envFile);
 const repeated=await configureLocalHttp(f.options);expect(repeated.state).toBe('PRESERVED');expect(await readFile(f.options.envFile)).toEqual(before);expect(repeated.settings.credentialHash).toBe(created.settings.credentialHash);
 expect(await readdir(f.root)).toEqual(['.env.local']);
});
it('publishes a complete private file once under concurrent configure calls without rotating the winner',async()=>{
 const f=await fixture(),results=await Promise.all([configureLocalHttp(f.options),configureLocalHttp(f.options)]);expect(results.filter(r=>r.state==='CREATED')).toHaveLength(1);
 expect(results[0]!.settings.databaseUrl).toBe(results[1]!.settings.databaseUrl);expect((await readFile(f.options.envFile)).toString()).toMatch(/SIGNING_KEY=[a-f0-9]{64}/);
 expect((await readdir(f.root)).filter(x=>x.includes('.tmp'))).toHaveLength(0);
});
it.each(['HTTPS','TLS','REMOTE_DATABASE','PAID_FLAG','DUPLICATE_KEY','INCOMPLETE','PORT_CHANGE'] as const)('refuses and preserves an existing unsafe configuration: %s',async mode=>{
 const f=await fixture();await configureLocalHttp(f.options);let text=(await readFile(f.options.envFile)).toString('utf8');
 if(mode==='HTTPS')text=text.replace('http://127.0.0.1:31555','https://localhost:31555');
 if(mode==='TLS')text=text.replace('TLS_CERT_PATH=','TLS_CERT_PATH=runtime/untouched.crt');
 if(mode==='REMOTE_DATABASE')text=text.replace('@127.0.0.1:55555','@example.invalid:55555');
 if(mode==='PAID_FLAG')text=text.replace('PAYMENTS_ENABLED=false','PAYMENTS_ENABLED=true');
 if(mode==='DUPLICATE_KEY')text+='PORT=31555\n';
 if(mode==='INCOMPLETE')text='APP_ENV=development\n';
 await writeFile(f.options.envFile,text);const before=await readFile(f.options.envFile);
 const codes={HTTPS:'LOCAL_SETUP_HTTP_ONLY_REVIEW_REQUIRED',TLS:'LOCAL_SETUP_HTTP_ONLY_REVIEW_REQUIRED',REMOTE_DATABASE:'LOCAL_SETUP_EXTERNAL_DATABASE_REFUSED',PAID_FLAG:'LOCAL_SETUP_PAID_FLAGS_MUST_STAY_OFF',DUPLICATE_KEY:'LOCAL_SETUP_DUPLICATE_CONFIG_KEY',INCOMPLETE:'LOCAL_SETUP_DEVELOPMENT_CONFIG_REQUIRED',PORT_CHANGE:'LOCAL_SETUP_EXISTING_PORT_MISMATCH'};
 await expect(configureLocalHttp({...f.options,...(mode==='PORT_CHANGE'?{httpPort:31556}:{})})).rejects.toMatchObject({code:codes[mode]});expect(await readFile(f.options.envFile)).toEqual(before);
});
it('refuses orphan clusters, outside paths and junctions without publishing config or writing their targets',async()=>{
 const f=await fixture();await mkdir(join(f.options.runtimeRoot,'postgres/data'),{recursive:true});await writeFile(join(f.options.runtimeRoot,'postgres/data/PG_VERSION'),'17');
 await expect(configureLocalHttp(f.options)).rejects.toMatchObject({code:'LOCAL_SETUP_ORPHAN_DATABASE_REFUSED'});await expect(lstat(f.options.envFile)).rejects.toMatchObject({code:'ENOENT'});
 await expect(configureLocalHttp({...f.options,envFile:resolve('..','not-selected.env')})).rejects.toMatchObject({code:'LOCAL_SETUP_PATH_OUTSIDE_PROJECT'});
 const g=await fixture(),target=join(g.root,'target'),link=join(g.root,'linked');await mkdir(target);await symlink(target,link,'junction');
 await expect(configureLocalHttp({...g.options,envFile:join(link,'.env.local')})).rejects.toMatchObject({code:'LOCAL_SETUP_PATH_UNSAFE'});expect(await readdir(target)).toEqual([]);
 await expect(writeSetupNew(g.projectRoot,join(link,'proof'),Buffer.from('x'))).rejects.toMatchObject({code:'LOCAL_SETUP_PATH_UNSAFE'});
});
it('reads private files with bounded size and rejects linked/special paths',async()=>{const f=await fixture();await writeFile(f.options.envFile,'x'.repeat(100));
 await expect(setupRead(f.projectRoot,f.options.envFile,64)).rejects.toMatchObject({code:'LOCAL_SETUP_FILE_INVALID'});
 await expect(readLocalSetup({...f.options,envFile:f.root})).rejects.toMatchObject({code:'LOCAL_SETUP_PATH_UNSAFE'});
});
it('probes HTTP readiness on its exact loopback origin without following redirects or accepting TLS',async()=>{
 let requests=0,code=200;const server=createServer((req,res)=>{requests++;expect(req.url).toBe('/readyz');res.writeHead(code,{Location:'http://example.invalid/'});res.end();});
 await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));const address=server.address();if(!address||typeof address==='string')throw new Error('Missing test port');
 const cfg={env:'development' as const,host:'127.0.0.1',port:address.port,publicBaseUrl:'http://127.0.0.1:'+address.port,tlsCert:'',tlsKey:''};
 try{expect(await probeLocalHttp(cfg,1000)).toBe(true);code=302;expect(await probeLocalHttp(cfg,1000)).toBe(false);expect(requests).toBe(2);
  await expect(probeLocalHttp({...cfg,publicBaseUrl:'https://localhost:'+address.port},1000)).rejects.toMatchObject({code:'LOCAL_SETUP_HTTP_ONLY_REVIEW_REQUIRED'});expect(requests).toBe(2);
  expect(()=>loopbackHttpOrigin({...cfg,publicBaseUrl:'http://example.invalid:'+address.port})).toThrowError(expect.objectContaining({code:'LOCAL_SETUP_HTTP_ONLY_REVIEW_REQUIRED'}));
 }finally{await new Promise<void>((done,reject)=>server.close(e=>e?reject(e):done()));}
});

it('rejects a colliding database/Web port and a nonpositive or nonfinite probe deadline',async()=>{
 const f=await fixture();await expect(configureLocalHttp({...f.options,postgresPort:f.options.httpPort})).rejects.toMatchObject({code:'LOCAL_SETUP_PORT_COLLISION'});
 await expect(lstat(f.options.envFile)).rejects.toMatchObject({code:'ENOENT'});
 const cfg={env:'development' as const,host:'127.0.0.1',port:3100,publicBaseUrl:'http://127.0.0.1:3100',tlsCert:'',tlsKey:''};
 for(const ms of [0,-1,NaN,Infinity])await expect(probeLocalHttp(cfg,ms)).rejects.toMatchObject({code:'LOCAL_SETUP_PROBE_DEADLINE_INVALID'});
});

it('uses exact local/server PID bytes, never a widened start-time tolerance, to verify the same database instance',async()=>{
 const {verifyLocalInstanceEvidence}=await import('../../scripts/setup/database-identity');
 const before=Buffer.from('12345\nE:/synthetic/cluster\n1796000000\n55432\n127.0.0.1\nready\n');
 const row={pid_hex:before.toString('hex'),data_hex:Buffer.from('E:/synthetic/cluster').toString('hex'),port:'55432',listen_addresses:'127.0.0.1'};
 expect(()=>verifyLocalInstanceEvidence(before,before,row,55432)).not.toThrow();
 for(const [change,code]of [[{pid_hex:Buffer.from('99999'+before.subarray(5).toString()).toString('hex')},'LOCAL_SETUP_DATABASE_PID_MISMATCH'],[{data_hex:'00'},'LOCAL_SETUP_DATABASE_DIRECTORY_MISMATCH'],[{port:'55433'},'LOCAL_SETUP_DATABASE_PORT_MISMATCH'],[{listen_addresses:'*'},'LOCAL_SETUP_DATABASE_LISTENER_MISMATCH'],[{pid_hex:'not-hex'},'LOCAL_SETUP_DATABASE_PID_MISMATCH']] as const)
  expect(()=>verifyLocalInstanceEvidence(before,before,{...row,...change},55432)).toThrowError(expect.objectContaining({code}));
 expect(()=>verifyLocalInstanceEvidence(before,Buffer.from('changed'),row,55432)).toThrowError(expect.objectContaining({code:'LOCAL_SETUP_DATABASE_IDENTITY_CHANGED'}));
});
