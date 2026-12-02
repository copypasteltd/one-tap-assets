-- New authenticated evidence is append-only; legacy rows are not certified or upgraded.
CREATE TABLE admission_evidence_imports (
 id text PRIMARY KEY REFERENCES admission_evidence(id), variant_version_id text NOT NULL REFERENCES execution_variants(id),
 evidence_hash text NOT NULL UNIQUE CHECK(evidence_hash ~ '^[a-f0-9]{64}$'),
 binding_hash text NOT NULL CHECK(binding_hash ~ '^[a-f0-9]{64}$'),
 inventory_hash text NOT NULL CHECK(inventory_hash ~ '^[a-f0-9]{64}$'),
 trust_hash text NOT NULL CHECK(trust_hash ~ '^[a-f0-9]{64}$'),
 certificate jsonb NOT NULL, inventory jsonb NOT NULL, summary jsonb NOT NULL, report_manifest jsonb NOT NULL, imported_by text NOT NULL,
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE admission_evidence_revocations (
 evidence_id text PRIMARY KEY REFERENCES admission_evidence_imports(id), actor text NOT NULL,
 reason_hash text NOT NULL CHECK(reason_hash ~ '^[a-f0-9]{64}$'), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER immutable_admission_import BEFORE UPDATE OR DELETE ON admission_evidence_imports FOR EACH ROW EXECUTE FUNCTION ypcc_reject_mutation();
CREATE TRIGGER immutable_admission_revocation BEFORE UPDATE OR DELETE ON admission_evidence_revocations FOR EACH ROW EXECUTE FUNCTION ypcc_reject_mutation();
CREATE FUNCTION ypcc_protect_imported_admission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM admission_evidence_imports WHERE id=OLD.id) THEN RAISE EXCEPTION 'imported admission evidence is immutable'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER protect_imported_admission BEFORE UPDATE OR DELETE ON admission_evidence FOR EACH ROW EXECUTE FUNCTION ypcc_protect_imported_admission();
CREATE INDEX admission_import_variant ON admission_evidence_imports(variant_version_id,expires_at);
