import {get} from 'node:http';
import type {Config} from '../../src/api/config.js';
import {loopbackHttpOrigin,setupAssert} from '../setup/local-config.js';
/** Revalidate before creating any request; no redirects, TLS or remote origins. */
export async function probeLocalHttp(cfg:Pick<Config,'env'|'host'|'port'|'publicBaseUrl'|'tlsCert'|'tlsKey'>,remainingMs:number):Promise<boolean>{
 setupAssert(Number.isFinite(remainingMs)&&remainingMs>0,'LOCAL_SETUP_PROBE_DEADLINE_INVALID');
 const origin=loopbackHttpOrigin(cfg);return new Promise<boolean>(done=>{
  const request=get(new URL('/readyz',origin),{signal:AbortSignal.timeout(Math.max(1,Math.ceil(Math.min(1000,remainingMs))))},response=>{response.resume();done(response.statusCode===200);});
  request.once('error',()=>done(false));
 });
}
