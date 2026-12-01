import {ClientError} from '../client/api';
import type {LocalStore} from './ports';
import {fingerprint} from '../client/sha256';
export const TEMP_MEDIA_FILE_BYTES=30_000_000,TEMP_MEDIA_TOTAL_BYTES=100_000_000;
export interface TempDownloadDriver {
  root:string;mkdir(path:string):Promise<void>;remove(path:string):Promise<void>;size(path:string):Promise<number>;
  download(url:string,path:string,maxBytes:number,onLateComplete?:()=>void):Promise<void>;
}
interface Entry {id:string;bytes:number;state:'DOWNLOADING'|'READY'|'PINNED'|'DELETING'}
/** Only this manager's own flat directory is deletable. An unresolved native
 * save/transfer remains reserved, even after restart; age alone cannot unpin it. */
export class TemporaryMedia {
  private readonly key:string;private readonly directory:string;private readonly held=new Set<string>();
  private preparing:Promise<void>=Promise.resolve();
  constructor(private readonly storage:LocalStore,private readonly driver:TempDownloadDriver,platform:string){
    if(!driver.root||driver.root.includes('..')||/[\x00-\x1f]/.test(driver.root)||!['alipay','douyin'].includes(platform))throw new ClientError('TEMP_STORAGE_UNAVAILABLE','当前宿主没有受控临时目录，请升级后继续');
    this.directory=driver.root.replace(/[/]$/,'')+'/ypcc-media-temp-v1';this.key=`ypcc:${platform}:temporary-media-v1`;
  }
  private path(id:string):string{return this.directory+'/'+id;}
  private entries():Entry[]{
    const value=this.storage.get<{version:number;items:Entry[]}>(this.key);if(value===null)return [];
    if(!value||value.version!==1||!Array.isArray(value.items)||value.items.length>100||value.items.some(x=>
      !x||!/^media-[a-f0-9]{64}$/.test(x.id)||!Number.isSafeInteger(x.bytes)||x.bytes<0||x.bytes>TEMP_MEDIA_FILE_BYTES||!['DOWNLOADING','READY','PINNED','DELETING'].includes(x.state))||new Set(value.items.map(x=>x.id)).size!==value.items.length)
      throw new ClientError('TEMP_RECORD_INVALID','临时文件记录需要核对，未删除任何未知文件');
    return value.items.map(x=>({...x}));
  }
  private persist(items:Entry[]):void{this.storage.set(this.key,{version:1,items});}
  private id(path:string):string|null{const prefix=this.directory+'/';if(!path.startsWith(prefix))return null;const id=path.slice(prefix.length);return /^media-[a-f0-9]{64}$/.test(id)?id:null;}
  async cleanup():Promise<void>{for(const e of this.entries())if(['READY','DELETING'].includes(e.state)&&!this.held.has(e.id))await this.release(this.path(e.id));}
  async download(url:string):Promise<string>{
    if(!/^https:[/][/]/.test(url))throw new ClientError('SAVE_LINK_INVALID','领取链接必须使用获准的安全地址');
    const prior=this.preparing;let release!:()=>void;this.preparing=new Promise<void>(done=>{release=done;});await prior;
    let id:string;
    try{await this.cleanup();const items=this.entries();
      if(items.reduce((n,e)=>n+e.bytes,0)+TEMP_MEDIA_FILE_BYTES>TEMP_MEDIA_TOTAL_BYTES||items.length>=100)
        throw new ClientError('TEMP_STORAGE_FULL','临时文件仍占用空间，请先完成或核对上一项保存，不会重复制作或收费');
      id='media-'+fingerprint(`${Date.now()}:${Math.random()}:${items.length}`);
      items.push({id,bytes:TEMP_MEDIA_FILE_BYTES,state:'DOWNLOADING'});this.persist(items);
    }finally{release();}
    const path=this.path(id);
    const lateComplete=()=>{try{const items=this.entries(),entry=items.find(x=>x.id===id);
      if(entry?.state==='DOWNLOADING'){entry.state='READY';this.persist(items);void this.release(path).catch(()=>{});}
    }catch{/* Keep the reservation when local persistence cannot confirm cleanup. */}};
    try{await this.driver.mkdir(this.directory);await this.driver.download(url,path,TEMP_MEDIA_FILE_BYTES,lateComplete);
      const bytes=await this.driver.size(path);if(!Number.isSafeInteger(bytes)||bytes<=0||bytes>TEMP_MEDIA_FILE_BYTES)throw new ClientError('MEDIA_TOO_LARGE','这份素材超过当前手机单项30MB保存上限');
      const current=this.entries(),entry=current.find(x=>x.id===id);if(!entry||entry.state!=='DOWNLOADING')throw new ClientError('TEMP_RECORD_CHANGED','原下载记录已变化，请核对后继续');
      entry.state='READY';entry.bytes=bytes;this.persist(current);this.held.add(id);return path;
    }catch(error){
      // The driver settles only after its native complete callback. A synchronous
      // or timed-out ambiguous driver must keep its DOWNLOADING reservation.
      if(error instanceof ClientError&&error.code==='TEMP_DOWNLOAD_UNKNOWN')throw error;
      const current=this.entries(),entry=current.find(x=>x.id===id);if(entry?.state==='DOWNLOADING'){entry.state='READY';this.persist(current);await this.release(path);}
      throw error;
    }
  }
  pin(path:string):void{const id=this.id(path),items=this.entries(),entry=items.find(x=>x.id===id);
    if(!entry||entry.state!=='READY')throw new ClientError('TEMP_FILE_UNAVAILABLE','素材仍在下载或等待原相册回调');entry.state='PINNED';this.persist(items);this.held.delete(entry.id);}
  complete(path:string):void{const id=this.id(path),items=this.entries(),entry=items.find(x=>x.id===id);if(entry?.state==='PINNED'){entry.state='READY';this.persist(items);}}
  async release(path:string):Promise<boolean>{
    const id=this.id(path);if(!id)return false;const items=this.entries(),entry=items.find(x=>x.id===id);
    if(!entry||!['READY','DELETING'].includes(entry.state))return false;this.held.delete(entry.id);
    entry.state='DELETING';this.persist(items);
    try{await this.driver.remove(path);}catch{return false;}
    this.persist(this.entries().filter(x=>x.id!==id));return true;
  }
}
