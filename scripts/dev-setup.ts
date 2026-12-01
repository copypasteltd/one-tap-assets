import {configureLocalHttp,readLocalSetup,LocalSetupError,setupAssert,type LocalSetupOptions} from './setup/local-config.js';
import {prepareLocalDatabase} from './setup/native-database.js';
/** No environment auto-load: configuration on disk, not ambient paid flags, owns
 * this explicit setup operation. All errors are stable codes, never secrets. */
try{
 const args=process.argv.slice(2),values=new Map<string,string>();let adopt=false;
 for(const arg of args){if(arg==='--allow-existing-database'){setupAssert(!adopt,'LOCAL_SETUP_ARGUMENT_INVALID');adopt=true;continue;}
  const match=/^--(phase|env-file|runtime-root|http-port|postgres-port)=(.+)$/.exec(arg);setupAssert(match&&!values.has(match[1]!), 'LOCAL_SETUP_ARGUMENT_INVALID');values.set(match[1]!,match[2]!);}
 const phase=values.get('phase')??'all';setupAssert(['all','configure','database'].includes(phase),'LOCAL_SETUP_ARGUMENT_INVALID');
 const options:LocalSetupOptions={projectRoot:process.cwd(),...(values.has('env-file')?{envFile:values.get('env-file')!}:{}),...(values.has('runtime-root')?{runtimeRoot:values.get('runtime-root')!}:{}),
  ...(values.has('http-port')?{httpPort:Number(values.get('http-port'))}:{}),...(values.has('postgres-port')?{postgresPort:Number(values.get('postgres-port'))}:{})};
 let settings;
 if(phase!=='database'){const result=await configureLocalHttp(options);settings=result.settings;console.log(JSON.stringify({event:'local_http_configuration_ready',state:result.state,http_origin:settings.httpOrigin,
  certificate_created:false,private_configuration_overwritten:false,credentials_printed:false}));}
 else settings=await readLocalSetup(options);
 if(phase!=='configure')console.log(JSON.stringify(await prepareLocalDatabase(settings,adopt)));
 console.log(JSON.stringify({event:'local_setup_complete',phase,protocol:'HTTP_ONLY_LOOPBACK',paid_services_enabled:false,production_admitted:false}));
}catch(error){console.error(JSON.stringify({event:'local_setup_failed',code:error instanceof LocalSetupError?error.code:'LOCAL_SETUP_FAILED',private_values_omitted:true}));process.exitCode=1;}
