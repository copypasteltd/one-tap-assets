-- A protocol-bound original publication can recover WRITING after a process
-- crash. Historical writes remain unclassified and are never upgraded in place.
ALTER TABLE private_object_writes ADD COLUMN publication_protocol text;
ALTER TABLE private_object_writes ADD CONSTRAINT private_object_publication_protocol
 CHECK(publication_protocol IS NULL OR publication_protocol='YPCC-ATOMIC-PUBLICATION-1');
CREATE FUNCTION ypcc_protect_object_publication_protocol() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.publication_protocol IS DISTINCT FROM OLD.publication_protocol THEN
  RAISE EXCEPTION 'private object publication protocol is immutable';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER immutable_object_publication_protocol BEFORE UPDATE ON private_object_writes
 FOR EACH ROW EXECUTE FUNCTION ypcc_protect_object_publication_protocol();
CREATE INDEX private_object_publication_recovery ON private_object_writes(updated_at,id)
 WHERE state='WRITING' AND publication_protocol='YPCC-ATOMIC-PUBLICATION-1';
