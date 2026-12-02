-- Assignment-only handoff evidence. No private reply/message/credential bodies.
CREATE TABLE support_ticket_transfers (
 id text PRIMARY KEY, tenant_id text NOT NULL, owner_id text NOT NULL, order_id text NOT NULL, ticket_id text NOT NULL,
 from_actor text NOT NULL CHECK(from_actor ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
 to_actor text NOT NULL CHECK(to_actor ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
 from_revision integer NOT NULL CHECK(from_revision>=0 AND from_revision<2147483647),
 to_revision integer NOT NULL CHECK(to_revision=from_revision+1),
 previous_assigned_at timestamptz, transferred_at timestamptz NOT NULL,
 request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'), reason_hash text NOT NULL CHECK(reason_hash ~ '^[a-f0-9]{64}$'),
 CHECK(from_actor<>to_actor), CHECK(transferred_at=date_trunc('milliseconds',transferred_at)),
 CHECK(previous_assigned_at IS NULL OR previous_assigned_at<=transferred_at),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(tenant_id,order_id) REFERENCES orders(tenant_id,id),
 FOREIGN KEY(tenant_id,ticket_id) REFERENCES support_tickets(tenant_id,id),
 UNIQUE(tenant_id,ticket_id,from_revision), UNIQUE(tenant_id,ticket_id,from_actor,request_hash)
);
CREATE TRIGGER immutable_support_transfer BEFORE UPDATE OR DELETE ON support_ticket_transfers
 FOR EACH ROW EXECUTE FUNCTION ypcc_reject_mutation();
CREATE FUNCTION ypcc_validate_support_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ticket support_tickets%ROWTYPE;
BEGIN
 SELECT * INTO ticket FROM support_tickets WHERE tenant_id=NEW.tenant_id AND id=NEW.ticket_id FOR UPDATE;
 IF NOT FOUND OR ticket.owner_id<>NEW.owner_id OR ticket.order_id<>NEW.order_id
  OR ticket.state NOT IN ('PROCESSING','RESOLVED') OR ticket.data->>'state' IS DISTINCT FROM ticket.state
  OR ticket.private->>'assigned_actor' IS DISTINCT FROM NEW.from_actor
  OR COALESCE((ticket.data->>'revision')::integer,0)<>NEW.from_revision
  OR (ticket.private->>'assigned_at')::timestamptz IS DISTINCT FROM NEW.previous_assigned_at THEN
  RAISE EXCEPTION 'support transfer must bind original assignee and revision';
 END IF;
 IF EXISTS(SELECT 1 FROM orders o WHERE o.tenant_id=NEW.tenant_id AND o.id=NEW.order_id AND o.private->>'media_revoked'='true')
 OR EXISTS(SELECT 1 FROM privacy_redactions r WHERE r.tenant_id=NEW.tenant_id AND r.target_table='support_tickets' AND r.target_id=NEW.ticket_id) THEN
  RAISE EXCEPTION 'revoked support content cannot be transferred';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER validate_support_transfer BEFORE INSERT ON support_ticket_transfers
 FOR EACH ROW EXECUTE FUNCTION ypcc_validate_support_transfer();
CREATE FUNCTION ypcc_protect_support_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE handoff support_ticket_transfers%ROWTYPE;
BEGIN
 IF ypcc_privacy_authorized('support_tickets',to_jsonb(OLD),to_jsonb(NEW)) THEN RETURN NEW; END IF;
 IF (NEW.private->>'assigned_actor') IS NOT DISTINCT FROM (OLD.private->>'assigned_actor') THEN
  IF EXISTS(SELECT 1 FROM support_ticket_transfers WHERE tenant_id=OLD.tenant_id AND ticket_id=OLD.id)
   AND (NEW.private->'assigned_at') IS DISTINCT FROM (OLD.private->'assigned_at') THEN
   RAISE EXCEPTION 'transferred assignment start cannot be rewritten';
  END IF;
  RETURN NEW;
 END IF;
 -- Preserve original first-CLAIM behavior; old assigned rows are not backfilled.
 IF OLD.state='OPEN' AND OLD.private->>'assigned_actor' IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO handoff FROM support_ticket_transfers WHERE tenant_id=OLD.tenant_id AND ticket_id=OLD.id
  AND from_revision=COALESCE((OLD.data->>'revision')::integer,0) AND from_actor=OLD.private->>'assigned_actor'
  AND to_actor=NEW.private->>'assigned_actor';
 IF NOT FOUND OR (NEW.data->>'revision')::integer IS DISTINCT FROM handoff.to_revision
  OR (NEW.private->>'assigned_at')::timestamptz IS DISTINCT FROM handoff.transferred_at
  OR NEW.updated_at IS DISTINCT FROM handoff.transferred_at
  OR NEW.data->>'updated_at' IS DISTINCT FROM to_char(handoff.transferred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  OR (to_jsonb(NEW)-'private'-'data'-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'private'-'data'-'updated_at')
  OR (NEW.data-'revision'-'updated_at') IS DISTINCT FROM (OLD.data-'revision'-'updated_at')
  OR (NEW.private-'assigned_actor'-'assigned_at') IS DISTINCT FROM (OLD.private-'assigned_actor'-'assigned_at') THEN
  RAISE EXCEPTION 'support assignment change requires exact assignment-only receipt';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER protect_support_assignment BEFORE UPDATE ON support_tickets
 FOR EACH ROW EXECUTE FUNCTION ypcc_protect_support_assignment();
CREATE FUNCTION ypcc_verify_support_transfer_commit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM support_tickets t WHERE t.tenant_id=NEW.tenant_id AND t.id=NEW.ticket_id
  AND t.owner_id=NEW.owner_id AND t.order_id=NEW.order_id AND t.private->>'assigned_actor'=NEW.to_actor
  AND (t.private->>'assigned_at')::timestamptz=NEW.transferred_at AND (t.data->>'revision')::integer=NEW.to_revision) THEN
  RAISE EXCEPTION 'support transfer receipt requires same-transaction assignment';
 END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER support_transfer_commit AFTER INSERT ON support_ticket_transfers
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ypcc_verify_support_transfer_commit();
CREATE INDEX support_transfer_ticket_scope ON support_ticket_transfers(tenant_id,ticket_id,transferred_at DESC,id DESC);
