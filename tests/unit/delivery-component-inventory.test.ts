import {afterEach,expect,it} from 'vitest';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {collectComponentFiles,deliveryComponents} from '../../scripts/delivery/components';
import {resolveLocalBuild} from '../../scripts/delivery/resolve-build';
import {sha} from '../../scripts/delivery/common';

const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0)){
  const rel=relative(resolve('runtime/tmp'),root);
  if(!rel||rel.startsWith('..')||isAbsolute(rel))throw new Error('Unexpected fixture cleanup target');
  await rm(root,{recursive:true,force:true});
}});
async function fixture(){
  const temp=resolve('runtime/tmp');await mkdir(temp,{recursive:true});
  const root=await mkdtemp(join(temp,'delivery-components-'));roots.push(root);
  const build='runtime/delivery-builds/2026-12-01T00-00-00-000Z-fixture/runtime/build';
  async function file(path:string){await mkdir(join(root,path,'..'),{recursive:true});await writeFile(join(root,path),`fixture:${path}`);}
  const required=['api/main.js','worker/main.js','ops/agent-doctor.js','worker/tool-gateway/mcp-main.js',
    'worker/lifecycle/reaper-main.js','worker/lifecycle/media-maintenance-main.js','worker/lifecycle/privacy-journal-main.js'];
  for(const path of required)await file(`${build}/${path}`);
  await file(`${build}/ops/agent-doctor.js.map`);await file(`${build}/preview/index.html`);
  return {root,build,required,file};
}
it('ships the actual diagnostic and source map in the selectable server component',async()=>{
  const f=await fixture(),absolute=join(f.root,f.build);
  const files=await collectComponentFiles(absolute,deliveryComponents[0]);
  expect(files).toHaveLength(f.required.length+1);
  for(const path of [...f.required,'ops/agent-doctor.js.map'])expect(files.some(x=>x.path.endsWith('/'+path))).toBe(true);
  expect(files.some(x=>x.path.includes('/preview/'))).toBe(false);
  const mapped=files.map(x=>({...x,path:relative(f.root,resolve(x.path)).split('\\').join('/')}));
  const sources=[{path:'src/main.ts',sha256:sha('source')}];
  await mkdir(join(f.root,'src'),{recursive:true});await writeFile(join(f.root,'src/main.ts'),'source');
  await mkdir(join(f.root,'docs/delivery'),{recursive:true});
  await writeFile(join(f.root,'docs/delivery/current.json'),JSON.stringify({id:'fixture',build_root:f.build,
    source_set_hash:sha(JSON.stringify(sources)),files:sources,runtime_contract_files:[],resource_files:[],
    components:[{name:'server',status:'PASS',files:mapped}]}));
  await expect(resolveLocalBuild('server',{projectRoot:f.root})).resolves.toMatchObject({selection:'CURRENT_DELIVERY',hashes_verified:true});
});
it('does not silently omit a missing ops directory or borrow another output',async()=>{
  const f=await fixture();await rm(join(f.root,f.build,'ops'),{recursive:true});
  await expect(collectComponentFiles(join(f.root,f.build),deliveryComponents[0])).rejects.toMatchObject({code:'ENOENT'});
});
it('keeps preview inventory separate from server output',async()=>{
  const f=await fixture(),files=await collectComponentFiles(join(f.root,f.build),deliveryComponents[1]);
  expect(files).toHaveLength(1);expect(files[0]!.path.endsWith('/preview/index.html')).toBe(true);
});
