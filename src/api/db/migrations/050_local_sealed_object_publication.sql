-- New local writes may transfer only a complete sealed original payload.
-- Existing protocol/null rows retain exact identity and recovery semantics.
ALTER TABLE private_object_writes DROP CONSTRAINT private_object_publication_protocol;
ALTER TABLE private_object_writes ADD CONSTRAINT private_object_publication_protocol CHECK(
 publication_protocol IS NULL OR publication_protocol IN ('YPCC-ATOMIC-PUBLICATION-1','YPCC-LOCAL-SEALED-PUBLICATION-2'));
CREATE INDEX private_object_sealed_recovery ON private_object_writes(updated_at,id)
 WHERE state='WRITING' AND publication_protocol='YPCC-LOCAL-SEALED-PUBLICATION-2';
