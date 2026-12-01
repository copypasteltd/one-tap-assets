-- A rejected reference is not a publication/QC packet and never grants a video PASS.
CREATE FUNCTION ypcc_protect_early_reference_defect() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE adding boolean;
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.private ? 'early_reference_defect' THEN RAISE EXCEPTION 'early reference proof requires original live stage'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='DELETE' AND OLD.private ? 'early_reference_defect' THEN RAISE EXCEPTION 'early reference proof is immutable'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 adding := NOT (OLD.private ? 'early_reference_defect') AND NEW.private ? 'early_reference_defect';
 IF (OLD.private ? 'early_reference_defect' OR adding) AND ROW(NEW.id,NEW.tenant_id,NEW.job_id,NEW.scope_type,NEW.scope_id,NEW.stage_name,NEW.attempt,NEW.input_hash,NEW.deadline_at,NEW.dependencies)
  IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.job_id,OLD.scope_type,OLD.scope_id,OLD.stage_name,OLD.attempt,OLD.input_hash,OLD.deadline_at,OLD.dependencies)
 THEN RAISE EXCEPTION 'early reference source binding is immutable'; END IF;
 IF OLD.private ? 'early_reference_defect' AND NEW.private->'early_reference_defect' IS DISTINCT FROM OLD.private->'early_reference_defect'
  AND NOT ypcc_privacy_authorized('stage_runs',to_jsonb(OLD),to_jsonb(NEW))
 THEN RAISE EXCEPTION 'early reference proof is immutable'; END IF;
 IF adding AND (OLD.scope_type='ORDER' AND OLD.stage_name='PRODUCTION' AND OLD.attempt=1 AND OLD.state='RUNNING'
  AND NEW.state='RUNNING' AND OLD.lease_owner IS NOT NULL AND NEW.lease_owner=OLD.lease_owner AND NEW.fencing_token=OLD.fencing_token
  AND OLD.lease_expires_at>clock_timestamp() AND OLD.deadline_at>clock_timestamp()
  AND jsonb_typeof(NEW.private->'early_reference_defect')='object'
  AND NEW.private->'early_reference_defect'->>'hash' ~ '^[a-f0-9]{64}$'
  AND NEW.private->'early_reference_defect'->'proof'->>'version'='YPCC-EARLY-REFERENCE-1'
  AND NEW.private->'early_reference_defect'->'proof'->>'stage_id'=OLD.id
  AND NEW.private->'early_reference_defect'->'proof'->>'order_id'=OLD.scope_id
  AND NEW.private->'early_reference_defect'->'proof'->>'snapshot_hash'=OLD.input_hash
  AND NEW.private->'early_reference_defect'->'proof'->>'fencing_token'=OLD.fencing_token::text) IS NOT TRUE
 THEN RAISE EXCEPTION 'early reference proof requires original live stage'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER immutable_early_reference_defect BEFORE INSERT OR UPDATE OR DELETE ON stage_runs
 FOR EACH ROW EXECUTE FUNCTION ypcc_protect_early_reference_defect();
