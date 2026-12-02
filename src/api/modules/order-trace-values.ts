import {sha256} from '../lib/crypto.js';
export const TRACE_VERSION='YPCC-ORDER-TRACE-2' as const;
export const TRACE_SOURCES=['PLAN','QUOTE','ORDER','SNAPSHOT','SNAPSHOT_SHOT','SHOT','SCENE','REFERENCE','JOB','REVISION','STAGE','PROVIDER','RESERVATION','REVISION_BUDGET','REVISION_RESERVATION','INFERENCE','INSTANCE','RUN','TOOL','MEDIA','ARTIFACT','QC','REVIEW_PACKET','REVIEW_REPORT','MANIFEST','PAYMENT','PAYMENT_EVENT','REFUND','LEDGER','REPAIR','STORAGE_WRITE','ERASURE','CLEANUP','OUTBOX','SUPPORT','AUDIT'] as const;
export type TraceSource=typeof TRACE_SOURCES[number];
const states=new Set(['OPEN','CONSUMED','EXPIRED','INVALIDATED','PENDING','CONFIRMED','UNPAID','PAID','NOT_PAID','CLOSED','CANCELLED','QUEUED','IN_PROGRESS','DELIVERED','FAILED','REFUNDING','REFUNDED','PARTIALLY_REFUNDED','READY','CLAIMED','RUNNING','UNKNOWN','SUCCEEDED','FAILED_FINAL','SUBMITTING','PREPARING','ACKNOWLEDGED','RESERVED','SETTLED','RELEASED','RELEASING','DRAINING','CLEANUP_FAILED','ACTIVE','CREATED','STARTING','STOPPING','STOPPED','CLEANING','PROCESSING','REQUESTED','COMPLETED','RECORDED','PASS','FAIL','PASSED','BLOCKED','WRITING','STORED','DELETED','VERIFIED','REJECTED','UNVERIFIED','INSUFFICIENT','CHANGES_REQUESTED','RESOLVED','CANCEL_REQUESTED','REFUND_PENDING','RECEIVED','ACCEPTED','RETRY','UNRECOGNIZED']);
const phases=new Set(['PLAN','CONTENT','PRODUCTION','POST','QC','REVIEW_FACTS','REVIEW_STYLE','DELIVER','REPAIR_PLAN','REFERENCE_REVIEW','IMAGE','VIDEO','ASR','LISTENING','AUDIO_REVIEW','FIRST_PASS','REPAIR','PAYMENT','REFUND','USER','PLATFORM','COVER','ORDER','REVISION','PLATFORM_ERROR','IMAGE_TEXT','COPY','REORDER','INPUT','MEDIA','RECEIPT']);
export function traceState(value:unknown):string|null{return value===null||value===undefined?null:typeof value==='string'&&states.has(value)?value:'UNRECOGNIZED';}
export function tracePhase(value:unknown):string|null{return value===null||value===undefined?null:typeof value==='string'&&phases.has(value)?value:'UNRECOGNIZED';}
export function traceId(value:unknown):string|null{return typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)?value:null;}
export function traceMoney(value:unknown):string|null{if(typeof value!=='string'||!/^(?:0|[1-9][0-9]{0,18})$/.test(value))return null;return value;}
export const traceReference=(source:string,value:string)=>'ref_'+sha256(source+':'+value);

const auditActions=new Set(['requestOriginalOrderCompensation','requestPlatformErrorRepair','requestPlatformMediaRefund','PLATFORM_MEDIA_REFUND_REQUESTED','ORDER_CREATED','ORDER_CANCELLED','PAYMENT_CONFIRMED','REFUND_REQUESTED','REFUND_CONFIRMED','DELIVERED','ORDER_STOPPED']);
export function traceAuditAction(value:unknown):string{return typeof value==='string'&&auditActions.has(value)?value:'UNRECOGNIZED';}
