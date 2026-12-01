import { mkdir, readFile, writeFile, rename, rm, stat, lstat, readdir, unlink, rmdir } from 'node:fs/promises';
import { basename, dirname, relative, resolve, sep, join } from 'node:path';
import { createHmac } from 'node:crypto';
import type { Config } from '../config.js';
import { inside } from '../config.js';
import { id, sha256 } from '../lib/crypto.js';
import { AppError, requireThat } from '../lib/errors.js';
import { ossVersionPage } from './oss-versions.js';
import {PUBLICATION_PROTOCOL,SEALED_LOCAL_PROTOCOL,publicationProof,checkPublication,type PublicationProtocol,type ObjectWriteIdentity,type ObjectPublicationProof} from './publication.js';
import {LocalSealedPublication,type SealedWriteCheckpoint} from './local-sealed-publication.js';

export interface ObjectErasure { driver: 'local' | 'oss'; current_absent: true; all_versions_absent: true; versions_removed: number; request_ids: string[] }

export interface ObjectStorage {
  put(key: string, bytes: Buffer, mime: string): Promise<void>; get(key: string, maxBytes?: number): Promise<Buffer>;
  delete(key: string): Promise<void>; exists(key: string): Promise<boolean>;
  erase?(key: string, signal?: AbortSignal): Promise<ObjectErasure>;
  signedReadUrl?(key:string,expiresAt:Date):string;
  publicationProtocol?:PublicationProtocol;
  publicationProtocols?:readonly PublicationProtocol[];
  recoverPublication?(key:string,identity:ObjectWriteIdentity,maxBytes:number):Promise<ObjectPublicationProof>;
  putRecorded?(key:string,bytes:Buffer,mime:string,identity:ObjectWriteIdentity):Promise<void>;
  inspectPublication?(key:string,identity:ObjectWriteIdentity,maxBytes:number,protocol?:PublicationProtocol):Promise<ObjectPublicationProof>;
}
export function validObjectKey(key: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9/_.-]{0,500}$/.test(key) || key.split('/').some(s => s === '..' || s === '.' || !s)) throw new AppError('INVALID_OBJECT_KEY', '无效的存储路径', 500);
  return key;
}
export class LocalStorage implements ObjectStorage {
  private root: string;
  private publicationRoot:string;
  get publicationProtocol():PublicationProtocol{return PUBLICATION_PROTOCOL;}
  constructor(private cfg: Config) { this.root = inside(cfg.runtimeRoot, 'objects'); this.publicationRoot=inside(cfg.runtimeRoot,'object-publications'); }
  private bundle(key:string):string{return inside(this.publicationRoot,sha256(validObjectKey(key)));}
  async putRecorded(key:string,bytes:Buffer,_mime:string,identity:ObjectWriteIdentity):Promise<void>{
    const proof=publicationProof(key,identity);requireThat(sha256(bytes)===proof.sha256,'OBJECT_PUBLICATION_PROOF_MISMATCH','原写入字节摘要不匹配',503);
    const path=inside(this.root,validObjectKey(key)),bundle=this.bundle(key);
    requireThat(!await this.exists(key),'OBJECT_PUBLICATION_EXISTS','对象已经发布，禁止再次写入',409);
    await this.noLinks(dirname(path));await this.noLinks(this.publicationRoot,this.publicationRoot);
    await mkdir(dirname(path),{recursive:true});await mkdir(this.publicationRoot,{recursive:true});
    requireThat(await this.noLinks(dirname(path))&&await this.noLinks(this.publicationRoot,this.publicationRoot),'STORAGE_PATH_REPARSE','对象存储路径无效',503);
    const temp=inside(this.publicationRoot,`${sha256(key)}.${id('upload')}.tmp`);await mkdir(temp);
    // Both payload and its exact original write identity become visible in one
    // directory rename. A crash before rename cannot publish either one alone.
    await writeFile(join(temp,'payload'),bytes,{flag:'wx'});
    await writeFile(join(temp,'proof.json'),JSON.stringify(proof),{flag:'wx'});
    await rename(temp,bundle);
  }
  async inspectPublication(key:string,identity:ObjectWriteIdentity,maxBytes:number):Promise<ObjectPublicationProof>{
    const bundle=this.bundle(key);
    requireThat(await this.noLinks(bundle,this.publicationRoot)&&(await lstat(bundle)).isDirectory(),
      'OBJECT_PUBLICATION_UNVERIFIED','原对象尚未原子发布，不能恢复',503);
    const proofPath=join(bundle,'proof.json');
    requireThat(await this.noLinks(proofPath,this.publicationRoot)&&(await lstat(proofPath)).isFile()&&(await stat(proofPath)).size<=1024,
      'OBJECT_PUBLICATION_UNVERIFIED','原对象发布证明缺失或超限',503);
    const proof=checkPublication(JSON.parse(await readFile(proofPath,'utf8')),key,identity);
    requireThat(sha256(await this.get(key,maxBytes))===identity.sha256,'PRIVATE_OBJECT_HASH_MISMATCH','原发布字节与登记不符',503);return proof;
  }
  async put(key: string, bytes: Buffer, _mime: string): Promise<void> {
    let path=inside(this.root,validObjectKey(key));const bundle=this.bundle(key);
    if(await this.noLinks(bundle,this.publicationRoot)){
      requireThat((await lstat(bundle)).isDirectory(),'STORAGE_PATH_INVALID','对象发布位置不是目录',503);path=join(bundle,'payload');
      requireThat(await this.noLinks(path,this.publicationRoot),'OBJECT_PUBLICATION_UNVERIFIED','原发布文件缺失',503);
    }
    const storageRoot=path.startsWith(this.publicationRoot+sep)?this.publicationRoot:this.root;
    await this.noLinks(dirname(path),storageRoot);await mkdir(dirname(path),{recursive:true});
    requireThat(await this.noLinks(dirname(path),storageRoot),'STORAGE_PATH_REPARSE','对象存储路径无效',503);
    // Low-level legacy writes do not create or update a publication proof.
    // Corruption of an already-published payload must still be observable.
    const temp=`${path}.${id('upload')}.tmp`;await writeFile(temp,bytes);await rename(temp,path);
  }
  async get(key: string, maxBytes = 2_000_000_000): Promise<Buffer> {
    let path=inside(this.root,validObjectKey(key));const bundle=this.bundle(key);
    if(await this.noLinks(bundle,this.publicationRoot)){
      requireThat((await lstat(bundle)).isDirectory(),'STORAGE_PATH_INVALID','对象发布位置不是目录',503);path=join(bundle,'payload');
      requireThat(await this.noLinks(path,this.publicationRoot),'OBJECT_PUBLICATION_UNVERIFIED','原发布文件缺失',503);
    }else requireThat(await this.noLinks(path),'STORAGE_NOT_FOUND','私有文件不存在',404);
    const s=await lstat(path);requireThat(s.isFile(),'STORAGE_PATH_INVALID','对象不是普通文件',503);
    if (s.size > maxBytes) throw new AppError('OBJECT_TOO_LARGE', '文件超过允许大小', 413);
    return readFile(path);
  }
  async delete(key:string):Promise<void>{await this.erase(key);}
  private async eraseBundle(path:string,signal?:AbortSignal):Promise<number>{
    if(!await this.noLinks(path,this.publicationRoot))return 0;
    requireThat((await lstat(path)).isDirectory(),'STORAGE_PATH_INVALID','发布对象不是受控目录',503);
    const names=await readdir(path);requireThat(names.every(name=>['payload','proof.json'].includes(name)||name.startsWith('payload.upload_')&&name.endsWith('.tmp')),'STORAGE_PATH_INVALID','发布目录含未知文件，保留等待核对',503);
    let removed=0;for(const name of names){
      requireThat(!signal?.aborted,'OBJECT_ERASURE_INTERRUPTED','对象删除已中断',409);const target=join(path,name);
      requireThat(await this.noLinks(target,this.publicationRoot)&&(await lstat(target)).isFile(),'STORAGE_PATH_INVALID','发布文件含无效引用',503);
      await unlink(target);if(name==='payload'||name.startsWith('payload.upload_'))removed++;
    }
    await rmdir(path);return removed;
  }
  async exists(key:string):Promise<boolean>{
    return await this.noLinks(this.bundle(key),this.publicationRoot)||await this.noLinks(inside(this.root,validObjectKey(key)));
  }
  private async noLinks(path: string,storageRoot=this.root): Promise<boolean> {
    let cursor = this.cfg.projectRoot;
    for (const part of relative(this.cfg.projectRoot, inside(storageRoot, path)).split(sep).filter(Boolean)) {
      cursor = resolve(cursor, part);
      try { requireThat(!(await lstat(cursor)).isSymbolicLink(), 'STORAGE_PATH_REPARSE', '存储删除路径含链接或重解析点', 503); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    }
    return true;
  }
  async erase(key: string, signal?: AbortSignal): Promise<ObjectErasure> {
    const path = inside(this.root, validObjectKey(key)); let removed = 0;
    requireThat(!signal?.aborted, 'OBJECT_ERASURE_INTERRUPTED', '对象删除已中断', 409);
    if (await this.noLinks(dirname(path))) {
      // These names are generated exclusively by put(), never by the caller.
      for (const name of await readdir(dirname(path))) if (name === basename(path) || name.startsWith(`${basename(path)}.upload_`) && name.endsWith('.tmp')) {
        requireThat(!signal?.aborted, 'OBJECT_ERASURE_INTERRUPTED', '对象删除已中断', 409);
        const target = join(dirname(path), name);
        if (await this.noLinks(target)) { requireThat((await lstat(target)).isFile(), 'STORAGE_PATH_INVALID', '对象删除目标不是普通文件', 503); await unlink(target); removed++; }
      }
    }
    const digest=sha256(key);
    if(await this.noLinks(this.publicationRoot,this.publicationRoot))for(const name of await readdir(this.publicationRoot)){
      if(name===digest||name.startsWith(`${digest}.upload_`)&&name.endsWith('.tmp'))removed+=await this.eraseBundle(join(this.publicationRoot,name),signal);
    }
    requireThat(!await this.noLinks(path)&&!await this.noLinks(this.bundle(key),this.publicationRoot), 'OBJECT_ERASURE_UNVERIFIED', '删除后的对象仍然存在', 503);
    return { driver: 'local', current_absent: true, all_versions_absent: true, versions_removed: removed, request_ids: [] };
  }
}
/** OSS Signature V1 signed server-side requests. No bucket/public ACL operation. */
export class OssStorage implements ObjectStorage {
  get publicationProtocol():PublicationProtocol{return PUBLICATION_PROTOCOL;}
  constructor(private cfg: Config, private http: typeof fetch = fetch) {
    if (!cfg.storage.endpoint.startsWith('https://') || !cfg.storage.bucket || !cfg.storage.keyId || !cfg.storage.secret) throw new Error('OSS configuration incomplete');
    requireThat(http === fetch || cfg.env === 'test', 'TEST_PORT_FORBIDDEN', '存储替身只能用于显式测试环境', 500);
  }
  /** A private capability for one exact object, never a public bucket ACL. */
  signedReadUrl(key:string,expiresAt:Date):string {
    validObjectKey(key);const expires=Math.floor(expiresAt.getTime()/1000),now=Math.floor(Date.now()/1000);
    requireThat(Number.isSafeInteger(expires)&&expires>now&&expires-now<=7200,'STORAGE_URL_EXPIRY_INVALID','私有读取URL不得超出原任务两小时上界',503);
    const {bucket,endpoint,keyId,secret}=this.cfg.storage;const url=new URL(endpoint);url.hostname=`${bucket}.${url.hostname}`;url.pathname=`/${key}`;
    const signature=createHmac('sha1',secret).update(`GET\n\n\n${expires}\n/${bucket}/${key}`).digest('base64');
    url.searchParams.set('OSSAccessKeyId',keyId);url.searchParams.set('Expires',String(expires));url.searchParams.set('Signature',signature);return url.href;
  }
  private async request(method: string, key: string, body?: Buffer, mime = '', query: Record<string, string> = {}, signal?: AbortSignal,extraHeaders:Record<string,string>={}): Promise<Response> {
    if (key) validObjectKey(key); else requireThat(query.versions === '', 'INVALID_OBJECT_KEY', '不允许未指定对象的存储操作', 500);
    const { bucket, endpoint, keyId, secret } = this.cfg.storage; const date = new Date().toUTCString();
    const url = new URL(endpoint); url.hostname = `${bucket}.${url.hostname}`; url.pathname = `/${key}`;
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    const signed = Object.keys(query).filter(name => name === 'versions' || name === 'versionId').sort().map(name => query[name] ? `${name}=${query[name]}` : name).join('&');
    requireThat(Object.keys(extraHeaders).every(name=>['x-oss-meta-ypcc-publication','x-oss-forbid-overwrite'].includes(name)),'STORAGE_HEADER_INVALID','存储发布头无效',503);
    const metadata=Object.keys(extraHeaders).sort().map(name=>`${name}:${extraHeaders[name]}\n`).join('');
    const canonical = `${method}\n\n${mime}\n${date}\n${metadata}/${bucket}/${key}${signed ? `?${signed}` : ''}`;
    const signature = createHmac('sha1', secret).update(canonical).digest('base64');
    const headers: Record<string, string> = { Date: date, Authorization: `OSS ${keyId}:${signature}`, ...extraHeaders };
    if (mime) headers['Content-Type'] = mime;
    const timeout = AbortSignal.timeout(30000);
    const response = await this.http(url, { method, headers, ...(body ? { body: new Uint8Array(body) } : {}), signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: 'error' });
    if (!response.ok && !(method === 'DELETE' && response.status === 404) && !(method === 'HEAD' && response.status === 404)) throw new AppError('STORAGE_ERROR', '私有存储暂时不可用', 503, true);
    return response;
  }
  async put(key: string, bytes: Buffer, mime: string): Promise<void> { await this.request('PUT', key, bytes, mime); }
  async putRecorded(key:string,bytes:Buffer,mime:string,identity:ObjectWriteIdentity):Promise<void>{
    const proof=publicationProof(key,identity);requireThat(sha256(bytes)===proof.sha256,'OBJECT_PUBLICATION_PROOF_MISMATCH','原写入字节摘要不匹配',503);
    await this.request('PUT',key,bytes,mime,{},undefined,{'x-oss-meta-ypcc-publication':Buffer.from(JSON.stringify(proof)).toString('base64url'),'x-oss-forbid-overwrite':'true'});
  }
  async inspectPublication(key:string,identity:ObjectWriteIdentity,maxBytes:number):Promise<ObjectPublicationProof>{
    const response=await this.request('GET',key);
    try {
      const encoded=response.headers.get('x-oss-meta-ypcc-publication')??'';
      requireThat(response.status===200&&encoded.length>0&&encoded.length<=1024,'OBJECT_PUBLICATION_UNVERIFIED','对象未返回原写入证明',503);
      const raw=Buffer.from(encoded,'base64url');requireThat(raw.toString('base64url')===encoded,'OBJECT_PUBLICATION_UNVERIFIED','原写入证明编码无效',503);
      const proof=checkPublication(JSON.parse(raw.toString('utf8')),key,identity);
      requireThat(sha256(await this.responseBytes(response,maxBytes))===identity.sha256,'PRIVATE_OBJECT_HASH_MISMATCH','原发布字节与登记不符',503);return proof;
    }finally{await response.body?.cancel().catch(()=>{});}
  }
  async get(key: string, maxBytes = 2_000_000_000): Promise<Buffer> {
    return this.responseBytes(await this.request('GET',key),maxBytes);
  }
  private async responseBytes(response:Response,maxBytes:number):Promise<Buffer>{
    const parts: Buffer[] = []; let size = 0;
    if (!response.body) throw new AppError('STORAGE_EMPTY', '文件读取失败', 503);
    const reader = response.body.getReader();
    try { while (true) { const { value, done } = await reader.read(); if (done) break; size += value.byteLength; if (size > maxBytes) { await reader.cancel(); throw new AppError('OBJECT_TOO_LARGE', '文件超过允许大小', 413); } parts.push(Buffer.from(value)); } } finally { reader.releaseLock(); }
    return Buffer.concat(parts);
  }
  async delete(key: string): Promise<void> { await this.request('DELETE', key); }
  async exists(key: string): Promise<boolean> { return (await this.request('HEAD', key)).ok; }
  private async versions(key: string, signal?: AbortSignal) {
    const versions: { key: string; versionId: string }[] = []; const requests: string[] = []; const cursors = new Set<string>();
    let marker = ''; let versionMarker = '';
    for (let page = 0; page < 20; page++) {
      const query: Record<string, string> = { versions: '', prefix: key, 'max-keys': '999' };
      if (marker) { query['key-marker'] = marker; query['version-id-marker'] = versionMarker; }
      const response = await this.request('GET', '', undefined, '', query, signal);
      const reader = response.body?.getReader(); requireThat(reader, 'OSS_VERSION_RESPONSE_INVALID', '历史版本清单为空', 503);
      const parts: Uint8Array[] = []; let length = 0;
      try { while (true) { const result = await reader.read(); if (result.done) break;
        length += result.value.byteLength; requireThat(length <= 2000000, 'OSS_VERSION_RESPONSE_INVALID', '历史版本清单超限', 503); parts.push(result.value); }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      const parsed = ossVersionPage(Buffer.concat(parts).toString('utf8'), this.cfg.storage.bucket, key);
      versions.push(...parsed.versions.filter(v => v.key === key));
      const requestId = response.headers.get('x-oss-request-id'); if (requestId) requests.push(requestId);
      requireThat(versions.length <= 1000, 'OBJECT_ERASURE_LIMIT', '对象历史版本超过单次清理限制', 503);
      if (!parsed.truncated) return { versions, requests };
      const cursor = `${parsed.nextKey}\n${parsed.nextVersion}`;
      requireThat(!cursors.has(cursor), 'OSS_VERSION_RESPONSE_INVALID', '历史版本清单游标没有前进', 503);
      cursors.add(cursor); marker = parsed.nextKey; versionMarker = parsed.nextVersion;
    }
    throw new AppError('OBJECT_ERASURE_LIMIT', '历史版本分页超过单次清理限制', 503);
  }
  async erase(key: string, signal?: AbortSignal): Promise<ObjectErasure> {
    validObjectKey(key); const requests: string[] = []; let removed = 0;
    await this.request('DELETE', key, undefined, '', {}, signal);
    for (let round = 0; round < 3; round++) {
      const listed = await this.versions(key, signal); requests.push(...listed.requests);
      if (!listed.versions.length) {
        requireThat(!(await this.request('HEAD', key, undefined, '', {}, signal)).ok,
          'OBJECT_ERASURE_UNVERIFIED', '对象仍然存在，不能确认永久删除', 503);
        return { driver: 'oss', current_absent: true, all_versions_absent: true, versions_removed: removed, request_ids: requests };
      }
      for (const item of listed.versions) {
        const result = await this.request('DELETE', key, undefined, '', { versionId: item.versionId }, signal);
        const requestId = result.headers.get('x-oss-request-id'); if (requestId) requests.push(requestId); removed++;
      }
    }
    throw new AppError('OBJECT_ERASURE_UNVERIFIED', '历史版本仍有变化，等待后续核验', 503);
  }
}

/** v2 is local-only. Legacy v1 records remain observable without relabelling. */
export class SealedLocalStorage extends LocalStorage{
 private sealed:LocalSealedPublication;
 override get publicationProtocol():typeof SEALED_LOCAL_PROTOCOL{return SEALED_LOCAL_PROTOCOL;}
 get publicationProtocols():readonly PublicationProtocol[]{return[PUBLICATION_PROTOCOL,SEALED_LOCAL_PROTOCOL];}
 constructor(cfg:Config){super(cfg);this.sealed=new LocalSealedPublication(cfg);}
 /** Native crash/late-call fixtures override the exact real I/O checkpoint. No
  * environment or production option can request a simulated checkpoint. */
 protected async writeCheckpoint(_phase:SealedWriteCheckpoint):Promise<void>{}
 override async putRecorded(key:string,bytes:Buffer,_mime:string,identity:ObjectWriteIdentity):Promise<void>{
  validObjectKey(key);await this.sealed.put(key,bytes,identity,()=>super.exists(key),phase=>this.writeCheckpoint(phase));
 }
 override async inspectPublication(key:string,identity:ObjectWriteIdentity,maxBytes:number,protocol:PublicationProtocol=SEALED_LOCAL_PROTOCOL):Promise<ObjectPublicationProof>{
  validObjectKey(key);return protocol===PUBLICATION_PROTOCOL?super.inspectPublication(key,identity,maxBytes):this.sealed.inspect(key,identity,maxBytes);
 }
 async recoverPublication(key:string,identity:ObjectWriteIdentity,maxBytes:number):Promise<ObjectPublicationProof>{validObjectKey(key);return this.sealed.finish(key,identity,maxBytes);}
 override async erase(key:string,signal?:AbortSignal):Promise<ObjectErasure>{validObjectKey(key);await this.sealed.beforeErase(key);return super.erase(key,signal);}
}

export const storage = (cfg: Config): ObjectStorage => cfg.storage.driver === 'oss' ? new OssStorage(cfg) : new SealedLocalStorage(cfg);
