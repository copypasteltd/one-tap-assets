import pg from 'pg';
import {LocalStorage} from '../../src/api/storage/storage.ts';
import {writePrivateObject} from '../../src/api/storage/private-objects.ts';
const input=JSON.parse(process.env.YPCC_TEST_WRITE_CONTEXT??'{}');
if(process.env.APP_ENV!=='test'||!/^ypcc_test_[a-f0-9]{32}$/.test(input.schema)||!['BEFORE','AFTER'].includes(input.mode))throw new Error('Invalid synthetic crash fixture');
class CrashStore extends LocalStorage{
 async putRecorded(...args){if(input.mode==='AFTER')await super.putRecorded(...args);process.exit(47);}
}
const pool=new pg.Pool({connectionString:process.env.YPCC_TEST_DATABASE_URL,options:'--search_path='+input.schema,max:2});
const cfg={projectRoot:process.cwd(),runtimeRoot:input.root};
await writePrivateObject(pool,new CrashStore(cfg),input.scope,input.key,Buffer.from('synthetic-crash-publication'),'image/png');
throw new Error('Crash fixture unexpectedly returned');
