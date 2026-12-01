import {requireThat} from '../lib/errors.js';
import {sha256} from '../lib/crypto.js';

export const PUBLICATION_PROTOCOL='YPCC-ATOMIC-PUBLICATION-1' as const;
export const SEALED_LOCAL_PROTOCOL='YPCC-LOCAL-SEALED-PUBLICATION-2' as const;
export type PublicationProtocol=typeof PUBLICATION_PROTOCOL|typeof SEALED_LOCAL_PROTOCOL;
export const isPublicationProtocol=(value:unknown):value is PublicationProtocol=>value===PUBLICATION_PROTOCOL||value===SEALED_LOCAL_PROTOCOL;
export interface ObjectWriteIdentity {write_id:string;sha256:string}
export interface ObjectPublicationProof extends ObjectWriteIdentity {protocol:PublicationProtocol;key_sha256:string}
export function publicationProof(key:string,identity:ObjectWriteIdentity,protocol:PublicationProtocol=PUBLICATION_PROTOCOL):ObjectPublicationProof {
  requireThat(/^object_[a-f0-9]{32}$/.test(identity.write_id)&&/^[a-f0-9]{64}$/.test(identity.sha256),
    'OBJECT_PUBLICATION_IDENTITY_INVALID','原对象发布身份无效',503);
  return {protocol,key_sha256:sha256(key),write_id:identity.write_id,sha256:identity.sha256};
}
export function checkPublication(value:unknown,key:string,identity:ObjectWriteIdentity,protocol:PublicationProtocol=PUBLICATION_PROTOCOL):ObjectPublicationProof {
  const expected=publicationProof(key,identity,protocol),v=value as Record<string,unknown>|null;
  requireThat(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===4
    &&Object.entries(expected).every(([name,value])=>v[name]===value),
    'OBJECT_PUBLICATION_PROOF_MISMATCH','原对象发布证明不匹配，不能恢复或重传',503);
  return expected;
}
