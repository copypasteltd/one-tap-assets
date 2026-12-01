import {it,expect,vi,afterEach} from 'vitest';
const stub=vi.hoisted(()=>({download:vi.fn(),files:{mkdir:vi.fn(),stat:vi.fn(),unlink:vi.fn()}}));
vi.mock('@tarojs/taro',()=>({default:{env:{USER_DATA_PATH:'/sandbox/user'},getFileSystemManager:()=>stub.files,downloadFile:stub.download}}));
import {nativeTemporaryDriver} from '../../src/shared/platform/temporary-native';
afterEach(()=>{vi.useRealTimers();vi.clearAllMocks();});
it('uses an explicit controlled path and waits for the native complete callback',async()=>{
 let callbacks:any;stub.download.mockImplementation(o=>{callbacks=o;return {onProgressUpdate:()=>{},abort:()=>{}};});
 const p=nativeTemporaryDriver().download('https://example.test/a','/sandbox/user/owned',100);let completed=false;void p.then(()=>{completed=true;});
 expect(callbacks.filePath).toBe('/sandbox/user/owned');callbacks.success({statusCode:200,filePath:'/sandbox/user/owned'});await Promise.resolve();expect(completed).toBe(false);callbacks.complete();await p;
});
it('retains unknown ownership for a different native path, missing callback or synchronous bridge throw',async()=>{
 vi.useFakeTimers();let callbacks:any;stub.download.mockImplementation(o=>{callbacks=o;return {onProgressUpdate:()=>{},abort:()=>{}};});
 const wrong=nativeTemporaryDriver().download('https://example.test/a','/sandbox/user/owned',100);const assertion=expect(wrong).rejects.toMatchObject({code:'TEMP_DOWNLOAD_UNKNOWN'});callbacks.success({statusCode:200,tempFilePath:'/unowned/temp'});callbacks.complete();await assertion;
 let late=0;const unknown=nativeTemporaryDriver().download('https://example.test/a','/sandbox/user/owned',100,()=>{late++;}),verify=expect(unknown).rejects.toMatchObject({code:'TEMP_DOWNLOAD_UNKNOWN'});await vi.advanceTimersByTimeAsync(65000);await verify;expect(late).toBe(0);callbacks.complete();expect(late).toBe(1);
 stub.download.mockImplementation(()=>{throw new Error('synthetic bridge uncertain');});await expect(nativeTemporaryDriver().download('https://example.test/a','/sandbox/user/owned',100)).rejects.toMatchObject({code:'TEMP_DOWNLOAD_UNKNOWN'});
});
it('aborts over-budget progress but settles only after native complete',async()=>{
 let callbacks:any,progress:any,aborts=0;stub.download.mockImplementation(o=>{callbacks=o;return {onProgressUpdate:(fn:any)=>{progress=fn;},abort:()=>{aborts++;}};});
 const p=nativeTemporaryDriver().download('https://example.test/a','/sandbox/user/owned',100),verify=expect(p).rejects.toMatchObject({code:'MEDIA_TOO_LARGE'});progress({totalBytesWritten:101,totalBytesExpectedToWrite:101});expect(aborts).toBe(1);callbacks.fail({});callbacks.complete();await verify;
});
it('never treats a generic numeric removal error as confirmed absence',async()=>{
 stub.files.unlink.mockImplementation(o=>o.fail({error:12,errMsg:'permission denied'}));await expect(nativeTemporaryDriver().remove('/sandbox/user/owned')).rejects.toMatchObject({code:'TEMP_CLEANUP_FAILED'});
 stub.files.unlink.mockImplementation(o=>o.fail({errMsg:'unlink:fail no such file or directory'}));await expect(nativeTemporaryDriver().remove('/sandbox/user/owned')).resolves.toBeUndefined();
});
