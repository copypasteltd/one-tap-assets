import {it,expect} from 'vitest';
import {validate,apiDocument,managementDocument} from '../../src/api/lib/validation';
import {hash} from '../../src/api/lib/crypto';
const request={ticket_id:'ticket_original',expected_ticket_revision:1,manifest_revision:1,issue_code:'PRODUCT_VISUAL_FACT',deliverable_ids:['artifact_original'],responsibility_ack:true,resolution:'ORIGINAL_FULL_REFUND_NO_REGENERATION',reason:'平台责任事实错误核对，选择原单退款而不重制。'};
it('freezes an explicit no-regeneration full-original-refund instruction with an unchanged schema in both authorities',()=>{
 expect(validate('PlatformMediaRefundRequest',request)).toEqual(request);
 expect(hash(apiDocument.components.schemas.PlatformMediaRefundRequest)).toBe(hash(managementDocument.components.schemas.PlatformMediaRefundRequest));
});
it('refuses caller-selected money/provider/owner or a hidden purchase and enforces bounded exact evidence fields',()=>{
 for(const patch of [{amount_fen:1},{provider:'other'},{tenant_id:'foreign'},{owner_id:'foreign'},{resolution:'REGENERATE'},{responsibility_ack:false},{deliverable_ids:[]},{deliverable_ids:['artifact_original','artifact_original']},{deliverable_ids:Array.from({length:6},(_,i)=>'artifact_'+i)},{issue_code:'CHANGE_STYLE'},{expected_ticket_revision:-1},{manifest_revision:0},{reason:'short'},{reason:'x'.repeat(2001)}])expect(()=>validate('PlatformMediaRefundRequest',{...request,...patch})).toThrow();
 for(const name of Object.keys(request)){const copy={...request} as Record<string,unknown>;delete copy[name];expect(()=>validate('PlatformMediaRefundRequest',copy)).toThrow();}
});
it('exposes a finance permission and original refund response without adding a buyer-paid endpoint or mutating the old correction',()=>{
 const current=managementDocument.paths['/orders/{order_id}/platform-media-refunds']!.post!;
 expect(current['x-required-permission']).toBe('finance:compensate');expect(current['x-idempotency-required']).toBe(true);
 expect(managementDocument.paths['/orders/{order_id}/platform-repairs']!.post!['operationId']).toBe('requestPlatformErrorRepair');
 expect(apiDocument.paths['/orders/{order_id}/platform-media-refunds']).toBeUndefined();
});
