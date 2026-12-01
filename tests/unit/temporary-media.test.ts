import {it,expect} from 'vitest';
import {TemporaryMedia,TEMP_MEDIA_FILE_BYTES} from '../../src/shared/platform/temporary-media';
import {ClientError} from '../../src/shared/client/api';
import type {LocalStore} from '../../src/shared/platform/ports';
function fixture(){
 const records=new Map<string,unknown>(),files=new Map<string,number>(),removed:string[]=[];let mode='NORMAL';let bytes=10;
 const storage:LocalStore={get:<T,>(k:string)=>structuredClone(records.get(k)??null) as T|null,set:(k,v)=>{records.set(k,structuredClone(v));},remove:k=>{records.delete(k);}};
 const driver={root:'/sandbox/user',mkdir:async()=>{},size:async(p:string)=>{const v=files.get(p);if(v===undefined)throw new Error('missing');return v;},
  remove:async(p:string)=>{if(mode==='DELETE_FAIL')throw new Error('synthetic cleanup failure');removed.push(p);files.delete(p);},
  download:async(_u:string,p:string,max:number)=>{expect(max).toBe(TEMP_MEDIA_FILE_BYTES);if(mode==='UNKNOWN')throw new ClientError('TEMP_DOWNLOAD_UNKNOWN','unknown');files.set(p,bytes);}};
 return {storage,driver,records,files,removed,set:(v:string)=>{mode=v;},size:(v:number)=>{bytes=v;},manager:()=>new TemporaryMedia(storage,driver,'alipay')};
}
it('reclaims only its exact unpinned downloaded file and never a user album or another path',async()=>{
 const f=fixture(),manager=f.manager(),path=await manager.download('https://example.test/a');manager.pin(path);
 expect(await manager.release(path)).toBe(false);expect(f.removed).toEqual([]);manager.complete(path);expect(await manager.release(path)).toBe(true);
 expect(f.removed).toEqual([path]);expect(await manager.release('/sandbox/user/album/user-photo.png')).toBe(false);
 expect(await manager.release(path+'/../other')).toBe(false);
});
it('retains unknown transfers across restart and enforces aggregate reservation without guessing they stopped',async()=>{
 const f=fixture();f.set('UNKNOWN');const manager=f.manager();for(let n=0;n<3;n++)await expect(manager.download('https://example.test/'+n)).rejects.toMatchObject({code:'TEMP_DOWNLOAD_UNKNOWN'});
 await expect(f.manager().download('https://example.test/four')).rejects.toMatchObject({code:'TEMP_STORAGE_FULL'});expect(f.removed).toEqual([]);
});
it('bounds files after actual download and keeps failed cleanup accounted for',async()=>{
 const f=fixture(),manager=f.manager();f.size(TEMP_MEDIA_FILE_BYTES+1);
 await expect(manager.download('https://example.test/large')).rejects.toMatchObject({code:'MEDIA_TOO_LARGE'});expect(f.removed).toHaveLength(1);
 f.size(10);const path=await manager.download('https://example.test/ok');f.set('DELETE_FAIL');expect(await manager.release(path)).toBe(false);
 expect((f.records.get('ypcc:alipay:temporary-media-v1') as {items:{state:string}[]}).items[0]!.state).toBe('DELETING');
 expect(()=>manager.pin(path)).toThrowError(expect.objectContaining({code:'TEMP_FILE_UNAVAILABLE'}));f.set('NORMAL');await manager.cleanup();expect(f.files.size).toBe(0);
});
it('never sweeps active downloaded files and serializes concurrent capacity reservations',async()=>{
 const f=fixture(),manager=f.manager();f.size(TEMP_MEDIA_FILE_BYTES);
 const first=await manager.download('https://example.test/1'),second=await manager.download('https://example.test/2');
 expect(f.files.has(first)&&f.files.has(second)).toBe(true);
 const values=await Promise.allSettled([manager.download('https://example.test/3'),manager.download('https://example.test/4')]);
 expect(values.filter(x=>x.status==='fulfilled')).toHaveLength(1);expect(values.filter(x=>x.status==='rejected')).toHaveLength(1);expect(f.files.size).toBe(3);
});
it('cleans abandoned READY files but never old native PINNED files on restart',async()=>{
 const f=fixture(),manager=f.manager(),one=await manager.download('https://example.test/1'),two=await manager.download('https://example.test/2');manager.pin(two);
 await f.manager().cleanup();expect(f.files.has(one)).toBe(false);expect(f.files.has(two)).toBe(true);
});
it('rejects malformed records and unsafe input without deleting any path',async()=>{
 const f=fixture();f.records.set('ypcc:alipay:temporary-media-v1',{version:1,items:[null]});await expect(f.manager().cleanup()).rejects.toMatchObject({code:'TEMP_RECORD_INVALID'});
 f.records.clear();await expect(f.manager().download('http://example.test/a')).rejects.toMatchObject({code:'SAVE_LINK_INVALID'});expect(f.removed).toEqual([]);
});
it('reclaims an ambiguous download only when its original late native completion arrives',async()=>{
 const f=fixture();let late!:()=>void;const driver={...f.driver,download:async(_u:string,p:string,_m:number,complete?:()=>void)=>{f.files.set(p,10);late=complete!;throw new ClientError('TEMP_DOWNLOAD_UNKNOWN','unknown');}};
 const manager=new TemporaryMedia(f.storage,driver,'alipay');await expect(manager.download('https://example.test/a')).rejects.toMatchObject({code:'TEMP_DOWNLOAD_UNKNOWN'});
 expect(f.removed).toHaveLength(0);late();await Promise.resolve();await Promise.resolve();expect(f.removed).toHaveLength(1);expect(f.files.size).toBe(0);
});
