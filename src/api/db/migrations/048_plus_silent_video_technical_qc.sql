-- v4 freezes silent Plus video source/range/captions; no new provider purchases.
-- Preserve v1/v2 bytes, INSERT denial and audited privacy redaction.
CREATE OR REPLACE FUNCTION ypcc_protect_early_qc_defect() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE adding boolean;
BEGIN
 IF TG_OP='DELETE' AND OLD.private ? 'early_qc_defect' THEN RAISE EXCEPTION 'early QC defect is immutable'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 adding := NOT (OLD.private ? 'early_qc_defect') AND NEW.private ? 'early_qc_defect';
 IF (OLD.private ? 'early_qc_defect' OR adding) AND ROW(NEW.id,NEW.tenant_id,NEW.job_id,NEW.scope_type,NEW.scope_id,NEW.stage_name,NEW.attempt,NEW.input_hash,NEW.deadline_at,NEW.dependencies)
   IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.job_id,OLD.scope_type,OLD.scope_id,OLD.stage_name,OLD.attempt,OLD.input_hash,OLD.deadline_at,OLD.dependencies)
 THEN RAISE EXCEPTION 'early QC source binding is immutable'; END IF;
 IF OLD.private ? 'early_qc_defect' AND (NEW.private->'early_qc_defect') IS DISTINCT FROM (OLD.private->'early_qc_defect')
   AND NOT ypcc_privacy_authorized('stage_runs',to_jsonb(OLD),to_jsonb(NEW))
 THEN RAISE EXCEPTION 'early QC defect is immutable'; END IF;
 IF adding AND (OLD.scope_type='ORDER' AND OLD.stage_name='QC' AND OLD.attempt=1 AND OLD.state='RUNNING'
   AND NEW.state='RUNNING' AND OLD.lease_expires_at>clock_timestamp() AND OLD.deadline_at>clock_timestamp()
   AND NEW.fencing_token=OLD.fencing_token AND NEW.lease_owner=OLD.lease_owner AND OLD.lease_owner IS NOT NULL
   AND jsonb_typeof(NEW.private->'early_qc_defect')='object'
   AND jsonb_typeof(NEW.private->'early_qc_defect'->'proof')='object'
   AND NEW.private->'early_qc_defect'->>'hash' ~ '^[a-f0-9]{64}$'
   AND (NEW.private->'early_qc_defect'->'proof'->>'version'='YPCC-EARLY-QC-1'
      OR (NEW.private->'early_qc_defect'->'proof'->>'version'='YPCC-EARLY-QC-2'
       AND jsonb_typeof(NEW.private->'early_qc_defect'->'proof'->'generated')='object'
       AND jsonb_typeof(NEW.private->'early_qc_defect'->'proof'->'generated'->'sources')='array'
       AND jsonb_array_length(NEW.private->'early_qc_defect'->'proof'->'generated'->'sources')>0)
      OR (NEW.private->'early_qc_defect'->'proof'->>'version'='YPCC-EARLY-QC-3'
       AND jsonb_typeof(NEW.private->'early_qc_defect'->'proof'->'plus_image')='object'
       AND NEW.private->'early_qc_defect'->'proof'->'plus_image'->>'binding_hash' ~ '^[a-f0-9]{64}$'
       AND NEW.private->'early_qc_defect'->'proof'->'plus_image'->>'source_sha256' ~ '^[a-f0-9]{64}$'
       AND NEW.private->'early_qc_defect'->'proof'->'plus_image'->>'settings_hash' ~ '^[a-f0-9]{64}$'
       AND NOT (NEW.private->'early_qc_defect'->'proof' ? 'generated'))
      OR (NEW.private->'early_qc_defect'->'proof'->>'version'='YPCC-EARLY-QC-4'
       AND jsonb_typeof(NEW.private->'early_qc_defect'->'proof'->'plus_video')='object'
       AND NEW.private->'early_qc_defect'->'proof'->'plus_video'->>'binding_hash' ~ '^[a-f0-9]{64}$'
       AND NEW.private->'early_qc_defect'->'proof'->'plus_video'->>'source_sha256' ~ '^[a-f0-9]{64}$'
       AND NEW.private->'early_qc_defect'->'proof'->'plus_video'->>'settings_hash' ~ '^[a-f0-9]{64}$'
       AND NEW.private->'early_qc_defect'->'proof'->'plus_video'->>'source_inspection_hash' ~ '^[a-f0-9]{64}$'
       AND NEW.private->'early_qc_defect'->'proof'->'plus_video'->>'trim_hash' ~ '^[a-f0-9]{64}$'
       AND NEW.private->'early_qc_defect'->'proof'->'plus_video'->>'captions_hash' ~ '^[a-f0-9]{64}$'
       AND NEW.private->'early_qc_defect'->'proof'->'plus_video'->>'requires_listening'='false'
       AND (NEW.private->'early_qc_defect'->'proof'->'plus_video'->>'source_has_audio'='false'
         OR NEW.private->'early_qc_defect'->'proof'->'plus_video'->>'audio_mode'='MUTE')
       AND NOT (NEW.private->'early_qc_defect'->'proof' ? 'generated')
       AND NOT (NEW.private->'early_qc_defect'->'proof' ? 'plus_image')))
   AND NEW.private->'early_qc_defect'->'proof'->>'stage_id'=OLD.id
   AND NEW.private->'early_qc_defect'->'proof'->>'order_id'=OLD.scope_id
   AND NEW.private->'early_qc_defect'->'proof'->>'snapshot_hash'=OLD.input_hash
   AND NEW.private->'early_qc_defect'->'proof'->>'fencing_token'=OLD.fencing_token::text) IS NOT TRUE
 THEN RAISE EXCEPTION 'early QC defect requires original live QC'; END IF;
 RETURN NEW;
END $$;
