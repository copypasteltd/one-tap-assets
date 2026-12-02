-- Operational labor is separate from buyer money and original execution budgets.
CREATE TABLE support_labor_records (
 id text PRIMARY KEY, tenant_id text NOT NULL, owner_id text NOT NULL, order_id text NOT NULL, ticket_id text NOT NULL,
 actor text NOT NULL, work_kind text NOT NULL CHECK(work_kind IN ('TICKET_SUPPORT','FACT_ERROR_REVIEW','PLATFORM_REPAIR_SUPPORT')),
 started_at timestamptz NOT NULL, ended_at timestamptz NOT NULL,
 duration_ms bigint NOT NULL CHECK(duration_ms>0 AND duration_ms<=28800000),
 rate_id text NOT NULL, ratebook_sha256 text NOT NULL CHECK(ratebook_sha256 ~ '^[a-f0-9]{64}$'),
 hourly_rate_micro bigint NOT NULL CHECK(hourly_rate_micro>0 AND hourly_rate_micro<=1000000000000),
 cost_micro bigint NOT NULL CHECK(cost_micro>0), rate_snapshot jsonb NOT NULL, activity_evidence jsonb NOT NULL,
 evidence_hash text NOT NULL CHECK(evidence_hash ~ '^[a-f0-9]{64}$'), request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(tenant_id,order_id) REFERENCES orders(tenant_id,id),
 FOREIGN KEY(tenant_id,ticket_id) REFERENCES support_tickets(tenant_id,id), UNIQUE(tenant_id,id), UNIQUE(actor,request_hash),
 CHECK(ended_at>started_at AND extract(epoch FROM ended_at-started_at)*1000=duration_ms),
 CHECK(cost_micro=ceil(duration_ms::numeric*hourly_rate_micro::numeric/3600000)),
 CHECK(created_at=date_trunc('milliseconds',created_at))
);
CREATE TABLE support_labor_reviews (
 labor_id text PRIMARY KEY REFERENCES support_labor_records(id), actor text NOT NULL,
 decision text NOT NULL CHECK(decision IN ('APPROVE','REJECT')), reason_hash text NOT NULL CHECK(reason_hash ~ '^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp())
);
CREATE TABLE support_labor_voids (
 labor_id text PRIMARY KEY REFERENCES support_labor_reviews(labor_id), actor text NOT NULL,
 reason_hash text NOT NULL CHECK(reason_hash ~ '^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp())
);
CREATE TRIGGER immutable_support_labor BEFORE UPDATE OR DELETE ON support_labor_records FOR EACH ROW EXECUTE FUNCTION ypcc_reject_mutation();
CREATE TRIGGER immutable_support_labor_review BEFORE UPDATE OR DELETE ON support_labor_reviews FOR EACH ROW EXECUTE FUNCTION ypcc_reject_mutation();
CREATE TRIGGER immutable_support_labor_void BEFORE UPDATE OR DELETE ON support_labor_voids FOR EACH ROW EXECUTE FUNCTION ypcc_reject_mutation();
CREATE FUNCTION ypcc_check_labor_review_actor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM support_labor_records r WHERE r.id=NEW.labor_id AND r.actor=NEW.actor) THEN
  RAISE EXCEPTION 'labor recorder cannot review or void own record';
 END IF;
 IF TG_TABLE_NAME='support_labor_voids' AND NOT EXISTS(SELECT 1 FROM support_labor_reviews WHERE labor_id=NEW.labor_id AND decision='APPROVE') THEN
  RAISE EXCEPTION 'only approved labor can be voided';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER check_support_labor_reviewer BEFORE INSERT ON support_labor_reviews FOR EACH ROW EXECUTE FUNCTION ypcc_check_labor_review_actor();
CREATE TRIGGER check_support_labor_voider BEFORE INSERT ON support_labor_voids FOR EACH ROW EXECUTE FUNCTION ypcc_check_labor_review_actor();
CREATE INDEX support_labor_actor_interval ON support_labor_records(actor,started_at,ended_at);
CREATE INDEX support_labor_ticket_page ON support_labor_records(tenant_id,ticket_id,created_at DESC,id DESC);
CREATE INDEX support_labor_ended ON support_labor_records(ended_at,tenant_id,owner_id);

CREATE FUNCTION ypcc_check_labor_interval() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE recorder text;
BEGIN
 IF TG_TABLE_NAME='support_labor_records' THEN recorder=NEW.actor;
 ELSE SELECT actor INTO recorder FROM support_labor_records WHERE id=NEW.labor_id;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('support-labor-actor:'||recorder,0));
 IF TG_TABLE_NAME='support_labor_records' THEN
 IF EXISTS(
  SELECT 1 FROM support_labor_records r
  WHERE r.actor=NEW.actor AND r.started_at<NEW.ended_at AND r.ended_at>NEW.started_at
   AND NOT EXISTS(SELECT 1 FROM support_labor_reviews v WHERE v.labor_id=r.id AND v.decision='REJECT')
   AND NOT EXISTS(SELECT 1 FROM support_labor_voids v WHERE v.labor_id=r.id)
 ) THEN RAISE EXCEPTION 'labor interval overlaps an existing pending or approved record'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER check_support_labor_interval BEFORE INSERT ON support_labor_records FOR EACH ROW EXECUTE FUNCTION ypcc_check_labor_interval();
CREATE TRIGGER lock_support_labor_review BEFORE INSERT ON support_labor_reviews FOR EACH ROW EXECUTE FUNCTION ypcc_check_labor_interval();
CREATE TRIGGER lock_support_labor_void BEFORE INSERT ON support_labor_voids FOR EACH ROW EXECUTE FUNCTION ypcc_check_labor_interval();
