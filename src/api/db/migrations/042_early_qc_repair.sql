-- Technical QC defects are not review packets or publication authority.
ALTER TABLE repair_cost_authorizations ALTER COLUMN source_packet_id DROP NOT NULL;
ALTER TABLE repair_cost_authorizations ADD COLUMN source_stage_id text;
ALTER TABLE repair_cost_authorizations ADD FOREIGN KEY(tenant_id,source_stage_id) REFERENCES stage_runs(tenant_id,id);
ALTER TABLE repair_cost_authorizations ADD CONSTRAINT repair_source_exclusive CHECK(
 (source_packet_id IS NOT NULL AND source_stage_id IS NULL) OR (source_packet_id IS NULL AND source_stage_id IS NOT NULL));
CREATE FUNCTION ypcc_protect_early_qc_defect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' AND OLD.private ? 'early_qc_defect' THEN RAISE EXCEPTION 'early QC defect is immutable'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF OLD.private ? 'early_qc_defect' AND (NEW.private->'early_qc_defect') IS DISTINCT FROM (OLD.private->'early_qc_defect')
   AND NOT ypcc_privacy_authorized('stage_runs',to_jsonb(OLD),to_jsonb(NEW))
 THEN RAISE EXCEPTION 'early QC defect is immutable'; END IF;
 IF NOT (OLD.private ? 'early_qc_defect') AND NEW.private ? 'early_qc_defect' AND NOT(
   OLD.scope_type='ORDER' AND OLD.stage_name='QC' AND OLD.attempt=1 AND OLD.state='RUNNING'
   AND NEW.state='RUNNING' AND OLD.lease_expires_at>clock_timestamp() AND OLD.deadline_at>clock_timestamp()
   AND NEW.fencing_token=OLD.fencing_token AND NEW.lease_owner=OLD.lease_owner)
 THEN RAISE EXCEPTION 'early QC defect requires original live QC'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER immutable_early_qc_defect BEFORE UPDATE OR DELETE ON stage_runs FOR EACH ROW EXECUTE FUNCTION ypcc_protect_early_qc_defect();
