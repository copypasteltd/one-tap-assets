-- Platform fallback is independent of a failed Codex role. No successful run is
-- invented, no old plan or sold contract is backfilled.
CREATE TABLE planning_output_failures (
 id text PRIMARY KEY, tenant_id text NOT NULL, plan_id text NOT NULL, stage_run_id text NOT NULL,
 run_id text NOT NULL, instance_id text NOT NULL, input_hash text NOT NULL CHECK(input_hash ~ '^[a-f0-9]{64}$'),
 reason_code text NOT NULL CHECK(reason_code IN ('CODEX_OUTPUT_MISSING','CODEX_OUTPUT_INVALID')),
 diagnostic_hash text NOT NULL CHECK(diagnostic_hash ~ '^[a-f0-9]{64}$'), created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,plan_id) REFERENCES plan_versions(tenant_id,id),
 FOREIGN KEY(tenant_id,stage_run_id) REFERENCES stage_runs(tenant_id,id),
 FOREIGN KEY(tenant_id,run_id) REFERENCES agent_runs(tenant_id,id),
 FOREIGN KEY(tenant_id,instance_id) REFERENCES agent_instances(tenant_id,id), UNIQUE(tenant_id,run_id), UNIQUE(tenant_id,id)
);
CREATE TABLE platform_plan_fallbacks (
 id text PRIMARY KEY,tenant_id text NOT NULL,owner_id text NOT NULL,plan_id text NOT NULL,
 stage_run_id text NOT NULL,failure_id text NOT NULL,run_id text NOT NULL,
 input_hash text NOT NULL CHECK(input_hash ~ '^[a-f0-9]{64}$'),plan_hash text NOT NULL CHECK(plan_hash ~ '^[a-f0-9]{64}$'),
 policy_version text NOT NULL CHECK(policy_version='YPCC-PLATFORM-PHOTO-TEXT-FALLBACK-1'),
 evidence_hash text NOT NULL CHECK(evidence_hash ~ '^[a-f0-9]{64}$'),evidence jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(tenant_id,plan_id) REFERENCES plan_versions(tenant_id,id),
 FOREIGN KEY(tenant_id,stage_run_id) REFERENCES stage_runs(tenant_id,id),
 FOREIGN KEY(tenant_id,failure_id) REFERENCES planning_output_failures(tenant_id,id),
 FOREIGN KEY(tenant_id,run_id) REFERENCES agent_runs(tenant_id,id),UNIQUE(tenant_id,plan_id)
);
CREATE TRIGGER immutable_planning_output_failure BEFORE UPDATE OR DELETE ON planning_output_failures FOR EACH ROW EXECUTE FUNCTION ypcc_reject_mutation();
CREATE TRIGGER immutable_platform_plan_fallback BEFORE UPDATE OR DELETE ON platform_plan_fallbacks FOR EACH ROW EXECUTE FUNCTION ypcc_reject_mutation();
CREATE FUNCTION ypcc_validate_planning_output_failure() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM agent_runs r JOIN stage_runs s ON s.tenant_id=r.tenant_id AND s.id=NEW.stage_run_id
  WHERE r.tenant_id=NEW.tenant_id AND r.id=NEW.run_id AND r.instance_id=NEW.instance_id AND r.role='CONTENT'
  AND r.state='FAILED' AND r.input_hash=NEW.input_hash AND r.private->>'stage_run_id'=s.id
  AND s.scope_type='PLAN' AND s.stage_name='PLAN' AND s.scope_id=NEW.plan_id AND s.input_hash=NEW.input_hash) THEN
  RAISE EXCEPTION 'planning output failure must bind original failed content run';
 END IF;RETURN NEW;
END $$;
CREATE TRIGGER validate_planning_output_failure BEFORE INSERT ON planning_output_failures FOR EACH ROW EXECUTE FUNCTION ypcc_validate_planning_output_failure();
CREATE FUNCTION ypcc_validate_platform_plan_fallback() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM planning_output_failures f JOIN agent_runs r ON r.tenant_id=f.tenant_id AND r.id=f.run_id
  JOIN agent_instances i ON i.tenant_id=r.tenant_id AND i.id=r.instance_id
  JOIN plan_versions p ON p.tenant_id=f.tenant_id AND p.id=f.plan_id
  WHERE f.tenant_id=NEW.tenant_id AND f.id=NEW.failure_id AND f.run_id=NEW.run_id
  AND f.plan_id=NEW.plan_id AND f.stage_run_id=NEW.stage_run_id AND f.input_hash=NEW.input_hash
  AND r.state='FAILED' AND i.state='RELEASED' AND p.owner_id=NEW.owner_id AND p.state='PLANNING'
  AND p.private->>'plan_input_hash'=NEW.input_hash AND p.private->>'platform_fallback_policy'=NEW.policy_version
  AND NOT(p.private ? 'content_run_id') AND r.output_hash IS NULL AND NOT(r.private ? 'stage_result')
  AND EXISTS(SELECT 1 FROM stage_runs s WHERE s.tenant_id=NEW.tenant_id AND s.id=NEW.stage_run_id AND s.state='RUNNING' AND s.scope_type='PLAN' AND s.scope_id=NEW.plan_id AND s.input_hash=NEW.input_hash AND s.deadline_at>clock_timestamp() AND s.lease_expires_at>clock_timestamp())
  AND EXISTS(SELECT 1 FROM product_drafts d WHERE d.tenant_id=p.tenant_id AND d.id=p.product_id AND d.owner_id=NEW.owner_id AND d.deleted_at IS NULL AND d.expires_at>clock_timestamp())) THEN RAISE EXCEPTION 'platform fallback must bind original released failed planning run'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER validate_platform_plan_fallback BEFORE INSERT ON platform_plan_fallbacks FOR EACH ROW EXECUTE FUNCTION ypcc_validate_platform_plan_fallback();
CREATE INDEX planning_failure_stage ON planning_output_failures(tenant_id,stage_run_id);

CREATE FUNCTION ypcc_protect_platform_planning() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF ypcc_privacy_authorized(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RETURN NEW; END IF;
 IF (OLD.private->'platform_fallback_policy') IS DISTINCT FROM (NEW.private->'platform_fallback_policy') THEN RAISE EXCEPTION 'planning fallback authority cannot be added or changed after creation'; END IF;
 IF OLD.private ? 'platform_fallback_policy' AND
 (OLD.private->'plan_input_hash' IS DISTINCT FROM NEW.private->'plan_input_hash' OR OLD.private->'request' IS DISTINCT FROM NEW.private->'request'
 OR OLD.private->'source' IS DISTINCT FROM NEW.private->'source' OR OLD.private->'runtime_admission' IS DISTINCT FROM NEW.private->'runtime_admission'
 OR OLD.private->'inference_limits' IS DISTINCT FROM NEW.private->'inference_limits' OR OLD.private->'bundle_hash' IS DISTINCT FROM NEW.private->'bundle_hash') THEN RAISE EXCEPTION 'original fallback planning input is immutable'; END IF;
 IF OLD.private ? 'platform_fallback_id' AND (to_jsonb(OLD) IS DISTINCT FROM to_jsonb(NEW)) THEN RAISE EXCEPTION 'sealed platform fallback plan is immutable'; END IF;
 IF NEW.private ? 'platform_fallback_id' AND NOT EXISTS(SELECT 1 FROM platform_plan_fallbacks f WHERE f.tenant_id=NEW.tenant_id AND f.plan_id=NEW.id
 AND f.id=NEW.private->>'platform_fallback_id' AND f.plan_hash=NEW.plan_hash AND f.evidence_hash=NEW.private->>'platform_fallback_hash'
 AND NEW.state='READY' AND NEW.data->>'state'='READY' AND NEW.data->>'plan_hash'=f.plan_hash AND NOT(NEW.private ? 'content_run_id')
 AND NEW.data->'reason_codes' ? 'PLATFORM_RULE_TEXT_FALLBACK') THEN RAISE EXCEPTION 'platform plan must bind its independent fallback receipt'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER protect_platform_planning BEFORE UPDATE ON plan_versions FOR EACH ROW EXECUTE FUNCTION ypcc_protect_platform_planning();
CREATE FUNCTION ypcc_verify_platform_planning_commit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM plan_versions p WHERE p.tenant_id=NEW.tenant_id AND p.id=NEW.plan_id AND p.owner_id=NEW.owner_id AND p.state='READY'
 AND p.plan_hash=NEW.plan_hash AND p.data->>'plan_hash'=NEW.plan_hash AND p.private->>'platform_fallback_id'=NEW.id
 AND p.private->>'platform_fallback_hash'=NEW.evidence_hash AND p.private->>'platform_fallback_policy'=NEW.policy_version
 AND NOT(p.private ? 'content_run_id') AND p.data->'reason_codes' ? 'PLATFORM_RULE_TEXT_FALLBACK') THEN RAISE EXCEPTION 'fallback receipt requires same-transaction sealed platform plan'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER verify_platform_planning_commit AFTER INSERT ON platform_plan_fallbacks DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ypcc_verify_platform_planning_commit();

