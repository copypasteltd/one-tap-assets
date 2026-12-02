-- Existing scene rows keep their original shape and bytes. New quotes alone
-- may seal scene/source mappings; no already-paid order is upgraded.
ALTER TABLE scene_locks ADD COLUMN quote_id text;
ALTER TABLE scene_locks ADD FOREIGN KEY(tenant_id,quote_id) REFERENCES quotes(tenant_id,id);
CREATE UNIQUE INDEX scene_reference_quote ON scene_locks(tenant_id,quote_id) WHERE quote_id IS NOT NULL;
CREATE FUNCTION ypcc_guard_scene_reference_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND ypcc_privacy_authorized(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RETURN NEW; END IF;
 IF TG_OP='DELETE' THEN
  IF OLD.quote_id IS NOT NULL THEN RAISE EXCEPTION 'sealed scene reference lock cannot be deleted'; END IF; RETURN OLD;
 END IF;
 IF TG_OP='UPDATE' AND (OLD.quote_id IS NOT NULL OR NEW.quote_id IS NOT NULL) THEN RAISE EXCEPTION 'sealed scene reference lock is immutable'; END IF;
 IF NEW.quote_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM quotes q JOIN plan_versions p ON p.tenant_id=q.tenant_id AND p.id=q.plan_id
  WHERE q.tenant_id=NEW.tenant_id AND q.id=NEW.quote_id AND q.plan_id=NEW.plan_id AND q.owner_id=p.owner_id
  AND q.state='OPEN' AND q.private->'contract'->'scene_reference_lock'=NEW.data
  AND NEW.data->>'version'='YPCC-SILENT-SCENE-REFERENCE-1' AND NEW.hash=NEW.data->>'content_hash'
  AND q.plan_hash=NEW.data->>'plan_hash' AND q.private->'contract'->'source'->>'engine'=NEW.data->>'engine') THEN
  RAISE EXCEPTION 'scene lock must bind its original quote and complete plan';
 END IF;RETURN NEW;
END $$;
CREATE TRIGGER guard_scene_reference_lock BEFORE INSERT OR UPDATE OR DELETE ON scene_locks FOR EACH ROW EXECUTE FUNCTION ypcc_guard_scene_reference_lock();
CREATE FUNCTION ypcc_guard_quote_scene_reference() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF ypcc_privacy_authorized(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RETURN NEW; END IF;
 IF OLD.private->'contract'->'scene_reference_lock' IS DISTINCT FROM NEW.private->'contract'->'scene_reference_lock'
 OR ((OLD.private->'contract' ? 'scene_reference_lock') AND (OLD.id,OLD.tenant_id,OLD.owner_id,OLD.plan_id,OLD.plan_hash) IS DISTINCT FROM (NEW.id,NEW.tenant_id,NEW.owner_id,NEW.plan_id,NEW.plan_hash)) THEN
  RAISE EXCEPTION 'quote scene reference authority cannot be changed or added';
 END IF;RETURN NEW;
END $$;
CREATE TRIGGER guard_quote_scene_reference BEFORE UPDATE ON quotes FOR EACH ROW EXECUTE FUNCTION ypcc_guard_quote_scene_reference();
CREATE FUNCTION ypcc_guard_order_scene_reference() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF ypcc_privacy_authorized(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RETURN NEW; END IF;
 IF (OLD.private->'contract' ? 'scene_reference_lock') OR (NEW.private->'contract' ? 'scene_reference_lock') THEN
  IF OLD.private->'contract'->'scene_reference_lock' IS DISTINCT FROM NEW.private->'contract'->'scene_reference_lock'
  OR (OLD.id,OLD.tenant_id,OLD.owner_id,OLD.quote_id) IS DISTINCT FROM (NEW.id,NEW.tenant_id,NEW.owner_id,NEW.quote_id) THEN
   RAISE EXCEPTION 'order scene reference authority and original quote are immutable';
  END IF;
 END IF;RETURN NEW;
END $$;
CREATE TRIGGER guard_order_scene_reference BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION ypcc_guard_order_scene_reference();
CREATE FUNCTION ypcc_verify_quote_scene_reference() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.private->'contract' ? 'scene_reference_lock' AND NOT EXISTS(SELECT 1 FROM scene_locks s WHERE s.tenant_id=NEW.tenant_id AND s.quote_id=NEW.id AND s.plan_id=NEW.plan_id
  AND s.data=NEW.private->'contract'->'scene_reference_lock' AND s.hash=s.data->>'content_hash' AND NEW.plan_hash=s.data->>'plan_hash') THEN
  RAISE EXCEPTION 'quote requires same-transaction frozen scene reference mapping';
 END IF;RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER verify_quote_scene_reference AFTER INSERT ON quotes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ypcc_verify_quote_scene_reference();
