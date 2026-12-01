import {inventory,type FileEntry} from './common.js';

/** These folders are the actual compiler outputs shipped for each component. */
export const deliveryComponents=[
  {name:'server',task:'build:server',folders:['api','worker','ops']},
  {name:'preview',task:'exec',folders:['preview']},
  {name:'alipay',task:'build:alipay',folders:['mini-alipay']},
  {name:'douyin',task:'build:douyin',folders:['mini-douyin']},
] as const;
export type DeliveryComponent=typeof deliveryComponents[number];

export async function collectComponentFiles(buildRoot:string,component:DeliveryComponent):Promise<FileEntry[]>{
  const files:FileEntry[]=[];
  for(const folder of component.folders)files.push(...await inventory(`${buildRoot}/${folder}`));
  return files;
}
