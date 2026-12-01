-- Completion evidence never replaces original ledgers or authorizes a purchase.
CREATE TABLE financial_recovery_completions (
 id text PRIMARY KEY, source_id text NOT NULL REFERENCES privacy_journal_state(source_id),
 recovery_id text NOT NULL CHECK(recovery_id ~ '^recovery_[a-f0-9]{32}$'),
 anchor_sha256 text NOT NULL CHECK(anchor_sha256 ~ '^[a-f0-9]{64}$'),
 inventory_sha256 text NOT NULL CHECK(inventory_sha256 ~ '^[a-f0-9]{64}$'),
 certificate_sha256 text NOT NULL CHECK(certificate_sha256 ~ '^[a-f0-9]{64}$'),
 trust_sha256 text NOT NULL CHECK(trust_sha256 ~ '^[a-f0-9]{64}$'),
 certificate jsonb NOT NULL, report jsonb NOT NULL, completed_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(source_id,recovery_id), UNIQUE(source_id,id)
);
CREATE TRIGGER immutable_financial_recovery_completion BEFORE UPDATE OR DELETE ON financial_recovery_completions
 FOR EACH ROW EXECUTE FUNCTION ypcc_reject_mutation();
ALTER TABLE privacy_journal_state ADD COLUMN financial_recovery_id text;
ALTER TABLE privacy_journal_state ADD COLUMN financial_completion_id text;
ALTER TABLE privacy_journal_state ADD FOREIGN KEY(source_id,financial_completion_id)
 REFERENCES financial_recovery_completions(source_id,id);
CREATE FUNCTION ypcc_protect_financial_restore_gate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.financial_completion_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM financial_recovery_completions c
   WHERE c.id=NEW.financial_completion_id AND c.source_id=NEW.source_id AND c.recovery_id=NEW.financial_recovery_id)
 THEN RAISE EXCEPTION 'financial completion does not bind this recovery'; END IF;
 IF TG_OP='UPDATE' AND OLD.financial_recovery_required AND NOT NEW.financial_recovery_required
  AND (NEW.financial_completion_id IS NULL OR NEW.financial_recovery_id IS NULL)
 THEN RAISE EXCEPTION 'financial restore requires immutable completion evidence'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER protect_financial_restore_gate BEFORE INSERT OR UPDATE ON privacy_journal_state
 FOR EACH ROW EXECUTE FUNCTION ypcc_protect_financial_restore_gate();
