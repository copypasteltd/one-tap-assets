import Taro from '@tarojs/taro';
import {ClientError} from '../client/api';
import type {TempDownloadDriver} from './temporary-media';
interface NativeFiles {
  mkdir(options:{dirPath:string;recursive:boolean;success():void;fail(error:unknown):void}):void;
  stat(options:{path:string;recursive:boolean;success(value:{stats:{size:number;isFile?():boolean;isDirectory?():boolean}}):void;fail(error:unknown):void}):void;
  unlink(options:{filePath:string;success():void;fail(error:unknown):void}):void;
}
export function nativeTemporaryDriver():TempDownloadDriver {
  const root=Taro.env?.USER_DATA_PATH,files=Taro.getFileSystemManager() as unknown as NativeFiles;
  if(!root||!files||!['mkdir','stat','unlink'].every(name=>typeof files[name as keyof NativeFiles]==='function'))throw new ClientError('TEMP_STORAGE_UNAVAILABLE','当前应用缺少受控文件管理能力，请升级后继续');
  const size=(path:string)=>new Promise<number>((done,fail)=>files.stat({path,recursive:false,success:r=>{if(!r.stats||Array.isArray(r.stats)||r.stats.isFile&&!r.stats.isFile())fail(new ClientError('TEMP_FILE_INVALID','下载结果不是受控文件'));else done(r.stats.size);},fail}));
  return {root,size,
    mkdir:path=>new Promise<void>((done,fail)=>files.mkdir({dirPath:path,recursive:true,success:done,fail:()=>{files.stat({path,recursive:false,success:r=>{if(r.stats?.isDirectory?.())done();else fail(new ClientError('TEMP_DIRECTORY_INVALID','受控临时目录无法确认'));},fail});}})),
    remove:path=>new Promise<void>((done,fail)=>files.unlink({filePath:path,success:done,fail:error=>{const value=error as {errMsg?:string;error?:number};if(/no such file|not exist|ENOENT/i.test(value.errMsg??''))done();else fail(new ClientError('TEMP_CLEANUP_FAILED','临时副本未确认删除，将保留空间占用记录'));}})),
    download:(url,path,maxBytes,onLateComplete)=>new Promise<void>((done,fail)=>{
      let outcome:{ok:boolean;path?:string}|undefined,tooLarge=false,settled=false;
      const timer=setTimeout(()=>{if(!settled){settled=true;fail(new ClientError('TEMP_DOWNLOAD_UNKNOWN','原下载尚未确认结束，临时空间继续保留'));}},65000);
      try{const task=Taro.downloadFile({url,filePath:path,timeout:60000,success:r=>{const reported=r as {tempFilePath?:string;filePath?:string};const actual=reported.filePath??reported.tempFilePath;outcome={ok:r.statusCode===200,...(actual?{path:actual}:{})};},fail:()=>{outcome={ok:false};},complete:()=>{
        clearTimeout(timer);if(settled){if(!outcome?.path||outcome.path===path)try{onLateComplete?.();}catch{}return;}settled=true;
        if(tooLarge)fail(new ClientError('MEDIA_TOO_LARGE','这份素材超过当前手机单项30MB保存上限'));
        else if(outcome?.ok&&outcome.path&&outcome.path!==path)fail(new ClientError('TEMP_DOWNLOAD_UNKNOWN','宿主返回了非受控路径，请核对原下载并升级后继续'));
        else if(!outcome?.ok)fail(new ClientError('DOWNLOAD_FAILED','下载未完成或宿主未采用受控路径，请升级后续领'));else done();
      }});task.onProgressUpdate?.(value=>{if(value.totalBytesWritten>maxBytes||value.totalBytesExpectedToWrite>maxBytes){tooLarge=true;task.abort();}});
      }catch{clearTimeout(timer);if(!settled){settled=true;fail(new ClientError('TEMP_DOWNLOAD_UNKNOWN','原下载发送结果未知，临时空间继续保留'));}}
    }),
  };
}
