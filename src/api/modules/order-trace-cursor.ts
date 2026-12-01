import type {Config} from '../config.js';
import {hmac,equalSecret} from '../lib/crypto.js';
import {AppError} from '../lib/errors.js';
import {TRACE_VERSION} from './order-trace-values.js';
export interface TracePoint{version:typeof TRACE_VERSION;scope:string;as_of:string;at:string;key:string;expires:number}
export const traceTimestamp=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s.slice(0,23)+'Z';
export function traceLimit(value:unknown):number{if(value===undefined)return 20;if(typeof value!=='string'||! /^[1-9][0-9]{0,2}$/.test(value)||Number(value)>100)throw new AppError('INVALID_LIMIT','每页数量需为1至100',400);return Number(value);}
export function encodeTraceCursor(cfg:Config,point:TracePoint):string{const data=Buffer.from(JSON.stringify(point)).toString('base64url');return data+'.'+hmac(cfg.signingKey,'ORDER-TRACE:'+data);}
export function decodeTraceCursor(cfg:Config,value:unknown,scope:string):TracePoint|null{
 if(value===undefined)return null;
 try{if(typeof value!=='string'||value.length>2048||! /^[A-Za-z0-9_-]+[.][A-Za-z0-9_-]+$/.test(value))throw new Error();
  const [data,signature]=value.split('.');if(!data||!signature||!equalSecret(hmac(cfg.signingKey,'ORDER-TRACE:'+data),signature))throw new Error();
  const bytes=Buffer.from(data,'base64url');if(bytes.toString('base64url')!==data)throw new Error();const p=JSON.parse(bytes.toString('utf8')) as TracePoint;
  if(!p||Object.keys(p).sort().join(',')!=='as_of,at,expires,key,scope,version'||p.version!==TRACE_VERSION||p.scope!==scope||!traceTimestamp(p.as_of)||!traceTimestamp(p.at)||p.at>p.as_of
    ||typeof p.key!=='string'||! /^[A-Z_]+[.][a-f0-9]{64}$/.test(p.key)||!Number.isSafeInteger(p.expires)||p.expires<=Date.now()||p.expires>Date.now()+901000)throw new Error();return p;
 }catch{throw new AppError('INVALID_CURSOR','追踪分页已失效，请重新查询',400);}
}
