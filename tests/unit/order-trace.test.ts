import {it,expect,vi,afterEach} from 'vitest';
import {encodeTraceCursor,decodeTraceCursor,traceLimit,traceTimestamp,type TracePoint} from '../../src/api/modules/order-trace-cursor';
import {TRACE_VERSION,traceMoney,traceState,tracePhase,traceAuditAction} from '../../src/api/modules/order-trace-values';
import {projectTraceRow,type TraceRow} from '../../src/api/modules/order-trace';
import {validate} from '../../src/api/lib/validation';
import type {Config} from '../../src/api/config';
const cfg={signingKey:'synthetic-order-trace-unit-key-not-an-operational-key'} as Config;
afterEach(()=>vi.restoreAllMocks());
it('roundtrips 1000 canonical microsecond positions with scope and exact timestamp digits unchanged',()=>{
 const now=Date.now();vi.spyOn(Date,'now').mockReturnValue(now);
 for(let n=0;n<1000;n++){const at='2026-10-01T00:00:00.'+String(n).padStart(6,'0')+'Z',point:TracePoint={version:TRACE_VERSION,scope:'synthetic-scope-'+n,as_of:'2026-10-01T00:00:01.000000Z',at,key:'STAGE.'+n.toString(16).padStart(64,'0'),expires:now+900000};
  const encoded=encodeTraceCursor(cfg,point);expect(decodeTraceCursor(cfg,encoded,point.scope)).toEqual(point);expect(()=>decodeTraceCursor(cfg,encoded,point.scope+'other')).toThrowError(expect.objectContaining({code:'INVALID_CURSOR'}));}
});
it('rejects tampering, expiry, noncanonical microseconds, extra keys and invalid signed boundaries',()=>{
 const now=Date.now();vi.spyOn(Date,'now').mockReturnValue(now);const p:TracePoint={version:TRACE_VERSION,scope:'scope',as_of:'2026-10-01T00:00:01.000000Z',at:'2026-10-01T00:00:00.123456Z',key:'PROVIDER.'+'a'.repeat(64),expires:now+900000};
 const valid=encodeTraceCursor(cfg,p);for(const x of ['',null,[],valid+'.x',valid.slice(0,-4)+'AAAA', 'x'.repeat(2049)])expect(()=>decodeTraceCursor(cfg,x,'scope')).toThrowError(expect.objectContaining({code:'INVALID_CURSOR'}));
 for(const extra of [{expires:now},{expires:now+1000000},{at:'2026-10-01T00:00:00.123Z'},{at:'2026-10-01T00:00:02.000000Z'},{at:'2026-02-30T00:00:00.000000Z'},{key:'STAGE.invalid'}, {unknown:'field'}])expect(()=>decodeTraceCursor(cfg,encodeTraceCursor(cfg,{...p,...extra}),'scope')).toThrowError(expect.objectContaining({code:'INVALID_CURSOR'}));
 expect(decodeTraceCursor(cfg,undefined,'scope')).toBeNull();
});
it('accepts each valid page size and rejects alternate numeric syntaxes, repeats and zero/negative sizes',()=>{
 expect(traceLimit(undefined)).toBe(20);for(let n=1;n<=100;n++)expect(traceLimit(String(n))).toBe(n);
 for(const n of ['0','101',' 1','1 ','1e2','01','1.0','-1',1,['1','2'],null])expect(()=>traceLimit(n)).toThrowError(expect.objectContaining({code:'INVALID_LIMIT'}));
 for(const at of ['2026-10-01T00:00:00.123456Z','2000-02-29T23:59:59.999999Z'])expect(traceTimestamp(at)).toBe(true);
 for(const at of ['2026-02-30T00:00:00.123456Z','2026-10-01T00:00:00.123456+00:00','2026-10-01T00:00:00.123Z'])expect(traceTimestamp(at)).toBe(false);
});
const base:TraceRow={source:'RESERVATION',record_id:'reserve_synthetic',key:'RESERVATION.'+'a'.repeat(64),at:'2026-10-01T00:00:00.123456Z',updated_at:null,time_basis:'RECORD_CREATED',state:'UNKNOWN',phase:'FIRST_PASS',parent_id:'provider_synthetic',parent_source:'PROVIDER',attempt:null,amount:'9007199254740993',amount_unit:'MICRO',audit_trace:null,audit_action:null,shot_id:null,start_frame:null,end_frame:null};
it('projects only fixed metadata, preserves big integer units and UNKNOWN, and suppresses free-form states/actions/fields',()=>{
 const marker='SYNTHETIC_PRIVATE_UNTRUSTED_CONTENT',r=projectTraceRow({...base,data:{secret:marker},private:{secret:marker},state:marker,phase:marker} as TraceRow);
 expect(r).toMatchObject({state:'UNRECOGNIZED',phase:'UNRECOGNIZED',amount:'9007199254740993',amount_basis:'RESERVED_CEILING',amount_unit:'MICRO',trace_id_origin:'RECORD_CORRELATION'});expect(JSON.stringify(r)).not.toContain(marker);expect(projectTraceRow(base).state).toBe('UNKNOWN');
 const audit=projectTraceRow({...base,source:'AUDIT',audit_trace:'trace_original',audit_action:'requestOriginalOrderCompensation',amount:null});expect(audit).toMatchObject({kind:'requestOriginalOrderCompensation',trace_id:'trace_original',trace_id_origin:'ORIGINAL_AUDIT'});
 expect(projectTraceRow({...base,source:'AUDIT',audit_trace:marker+'/',audit_action:marker,amount:null})).toMatchObject({kind:'UNRECOGNIZED',trace_id_origin:'RECORD_CORRELATION'});
 for(const value of [marker,'',null,{},123]){expect(traceState(value)).not.toBe(marker);expect(tracePhase(value)).not.toBe(marker);expect(traceAuditAction(value)).not.toBe(marker);}
 for(const value of ['-1','01','1e2','9007199254740993.0','99999999999999999999'])expect(traceMoney(value)).toBeNull();
 expect(()=>projectTraceRow({...base,at:'invalid'})).toThrowError(expect.objectContaining({code:'ORDER_TRACE_SOURCE_INVALID'}));
});
it('keeps the old minimal trace shape valid and forbids arbitrary new response content',()=>{
 const minimal={order_id:'order_synthetic',events:[{event_id:'event_synthetic',kind:'legacy',trace_id:'trace_synthetic',occurred_at:'2026-10-01T00:00:00.123Z'}],next_cursor:null};expect(validate('OrderTrace',minimal,true)).toEqual(minimal);
 expect(()=>validate('OrderTrace',{...minimal,private:{token:'synthetic'}},true)).toThrowError(expect.objectContaining({code:'RESPONSE_CONTRACT_ERROR'}));
});
