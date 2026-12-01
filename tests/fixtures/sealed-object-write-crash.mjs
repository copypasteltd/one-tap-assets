import pg from 'pg';
import {SealedLocalStorage} from '../../src/api/storage/storage.ts';
import {writePrivateObject} from '../../src/api/storage/private-objects.ts';
const input=JSON.parse(process.env.YPCC_TEST_WRITE_CONTEXT??'{}');
if(process.env.APP_ENV!=='test'||!/^ypcc_test_[a-f0-9]{32}$/.test(input.schema)||!['OPEN','PAYLOAD_CLOSED','SEALED','PUBLISHED'].includes(input.phase))throw new Error('Invalid synthetic sealed crash fixture');
class CrashStore extends SealedLocalStorage{async writeCheckpoint(phase){if(phase===input.phase)process.exit(48);}}
const pool=new pg.Pool({connectionString:process.env.YPCC_TEST_DATABASE_URL,options:'--search_path='+input.schema,max:2});
await writePrivateObject(pool,new CrashStore({projectRoot:process.cwd(),runtimeRoot:input.root}),input.scope,input.key,Buffer.from('synthetic-sealed-original-bytes'),'image/png');
throw new Error('Crash fixture unexpectedly returned');
