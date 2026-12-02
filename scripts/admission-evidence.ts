import {config,inside} from '../src/api/config.js';
import {createPool,transaction} from '../src/api/db/pool.js';
import {admissionInventory} from '../src/api/admission/inventory.js';
import {readAdmissionPackage,importAdmissionEvidence,revokeAdmissionEvidence} from '../src/api/admission/service.js';
import {writeFile} from 'node:fs/promises';
import {AppError} from '../src/api/lib/errors.js';
const[command,...args]=process.argv.slice(2);const cfg=config(),pool=createPool(cfg);
try{
 if(command==='inspect'&&args.length===5){const[variant,version,start,end,output]=args;const report=await transaction(pool,db=>admissionInventory(db,cfg,variant!,version!,start!,end!));
  await writeFile(inside(cfg.projectRoot,output!),JSON.stringify({binding:report.binding,binding_sha256:report.binding_hash,inventory:report.inventory,inventory_sha256:report.inventory_hash},null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify({inventory_sha256:report.inventory_hash,summary:report.summary,sale_enabled:false}));
 }else if(command==='import'&&args.length===2){const[path,operator]=args;const raw=await readAdmissionPackage(cfg,path!);console.log(JSON.stringify(await transaction(pool,db=>importAdmissionEvidence(db,cfg,raw,operator!))));
 }else if(command==='revoke'&&args.length===3){const[id,operator,reason]=args;console.log(JSON.stringify(await transaction(pool,db=>revokeAdmissionEvidence(db,id!,operator!,reason!))));
 }else throw new AppError('ADMISSION_USAGE','Usage: node --env-file=.env.local --import tsx scripts/admission-evidence.ts inspect <variant> <version> <start-ISO> <end-ISO> <new-output-path> | import <package-path> <operator> | revoke <evidence-id> <operator> <reason>',400);
}catch(e){console.error(e instanceof AppError?e.code+': '+e.message:'ADMISSION_OPERATION_FAILED');process.exitCode=1;}finally{await pool.end();}
