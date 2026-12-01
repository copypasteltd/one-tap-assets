import {setupAssert} from './local-config.js';
export interface LocalInstanceEvidence{data_hex:string;pid_hex:string;port:string;listen_addresses:string}
/** Exact server/local PID bytes bind one actual cluster, process and start.
 * PostgreSQL's wall-clock start fields have different origins; no tolerance is
 * used to substitute them for an instance identity. */
export function verifyLocalInstanceEvidence(before:Buffer,after:Buffer,row:LocalInstanceEvidence,port:number):void{
 const pid=before.toString('latin1').split(/\r?\n/);
 setupAssert(before.equals(after),'LOCAL_SETUP_DATABASE_IDENTITY_CHANGED');
 setupAssert(/^[1-9][0-9]*$/.test(pid[0]??'')&&/^[0-9]+$/.test(pid[2]??'')&&Number(pid[3])===port,'LOCAL_SETUP_DATABASE_IDENTITY_UNCERTAIN');
 setupAssert(typeof row.pid_hex==='string'&&/^(?:[a-f0-9]{2})+$/.test(row.pid_hex)&&before.equals(Buffer.from(row.pid_hex,'hex')),'LOCAL_SETUP_DATABASE_PID_MISMATCH');
 setupAssert(row.data_hex===Buffer.from(pid[1]??'','latin1').toString('hex'),'LOCAL_SETUP_DATABASE_DIRECTORY_MISMATCH');
 setupAssert(Number(row.port)===port,'LOCAL_SETUP_DATABASE_PORT_MISMATCH');
 setupAssert(row.listen_addresses==='127.0.0.1','LOCAL_SETUP_DATABASE_LISTENER_MISMATCH');
}
