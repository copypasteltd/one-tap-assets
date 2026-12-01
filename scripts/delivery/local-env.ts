import {existsSync} from 'node:fs';
import {loadEnvFile} from 'node:process';
import {parseEnv} from 'node:util';
import {setupRead} from '../setup/local-config.js';
// Explicit project-local isolated config is used by native setup drills. Never
// fall through to the developer's real .env.local when an alternate was chosen.
if(process.env.YPCC_LOCAL_ENV_FILE){const values=parseEnv((await setupRead(process.cwd(),process.env.YPCC_LOCAL_ENV_FILE)).toString('utf8'));
 for(const [key,value]of Object.entries(values))if(process.env[key]===undefined)process.env[key]=value;
}else if(existsSync('.env.local'))loadEnvFile('.env.local');
