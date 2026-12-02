-- Add a new policy for NEW silent official generated plans. Existing receipt
-- bytes and the original photo policy keep their original identity/authority.
ALTER TABLE platform_plan_fallbacks DROP CONSTRAINT platform_plan_fallbacks_policy_version_check;
ALTER TABLE platform_plan_fallbacks ADD CONSTRAINT platform_plan_fallbacks_policy_version_check CHECK(policy_version IN ('YPCC-PLATFORM-PHOTO-TEXT-FALLBACK-1','YPCC-PLATFORM-SILENT-GENERATED-TEXT-FALLBACK-1'));
CREATE FUNCTION ypcc_check_generated_plan_fallback() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.policy_version='YPCC-PLATFORM-SILENT-GENERATED-TEXT-FALLBACK-1' THEN
  IF NOT EXISTS(SELECT 1 FROM plan_versions p WHERE p.tenant_id=NEW.tenant_id AND p.id=NEW.plan_id
   AND p.private->>'platform_fallback_policy'=NEW.policy_version
   AND p.private->'source'->>'engine'='PER_SHOT_AI' AND p.private->'source'->'audio_policy'->>'speech'='none'
   AND p.private->'source'->'audio_policy'->>'preserve_native_speech'='false' AND p.private->'source'->>'ai_disclosure_required'='true'
   AND ((p.private->'request'->>'preset_id'='quiet-luxury' AND p.private->'source'->>'variant_id'='quiet-luxury.ai-detail')
     OR (p.private->'request'->>'preset_id'='fresh-daily' AND p.private->'source'->>'variant_id'='fresh-daily.ai-scene'))
   AND NOT(p.private ? 'native_commercial')
   AND NOT EXISTS(SELECT 1 FROM jsonb_each(p.private->'source'->'creative_components') e WHERE e.key IN ('community_direction','plus_work','plus_render','plus_video') AND e.value NOT IN ('null'::jsonb,'false'::jsonb))
   AND NEW.evidence->>'version'=NEW.policy_version AND NEW.evidence->>'plan_id'=p.id AND NEW.evidence->>'input_hash'=NEW.input_hash) THEN
   RAISE EXCEPTION 'generated fallback must bind original silent official plan and evidence';
  END IF;
 END IF;RETURN NEW;
END $$;
CREATE TRIGGER check_generated_plan_fallback BEFORE INSERT ON platform_plan_fallbacks FOR EACH ROW EXECUTE FUNCTION ypcc_check_generated_plan_fallback();
