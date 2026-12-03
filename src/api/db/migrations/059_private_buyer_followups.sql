-- Buyer follow-up text stays inside the existing private ticket field.
-- Whole-private redaction uses the original receipt-authorized privacy exception.
CREATE FUNCTION ypcc_protect_buyer_followups() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE before_history jsonb; after_history jsonb; previous_entries jsonb; entries jsonb;
 old_count integer; new_count integer; item jsonb; position integer; previous_revision bigint=0;
 next_state text; last_item jsonb;
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.private ? 'buyer_followups' THEN RAISE EXCEPTION 'buyer followups cannot be inserted as backfill'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='DELETE' THEN
  IF OLD.private ? 'buyer_followups' THEN RAISE EXCEPTION 'retained buyer followups cannot be deleted'; END IF;
  RETURN OLD;
 END IF;
 IF ypcc_privacy_authorized('support_tickets',to_jsonb(OLD),to_jsonb(NEW)) THEN RETURN NEW; END IF;
 before_history=OLD.private->'buyer_followups'; after_history=NEW.private->'buyer_followups';
 IF before_history IS NOT NULL AND (after_history IS NULL OR after_history='null'::jsonb) THEN
  RAISE EXCEPTION 'retained buyer followups cannot be removed';
 END IF;
 IF after_history IS NULL THEN RETURN NEW; END IF;
 IF jsonb_typeof(after_history) IS DISTINCT FROM 'object'
  OR (after_history-'version'-'entries')<>'{}'::jsonb
  OR NOT(after_history ?& ARRAY['version','entries'])
  OR after_history->>'version' IS DISTINCT FROM 'YPCC-PRIVATE-BUYER-FOLLOWUPS-1'
  OR jsonb_typeof(after_history->'entries') IS DISTINCT FROM 'array'
  OR octet_length(after_history::text)>128000 THEN RAISE EXCEPTION 'buyer followup history structure invalid'; END IF;
 entries=after_history->'entries';new_count=jsonb_array_length(entries);
 IF new_count>100 THEN RAISE EXCEPTION 'buyer followup history capacity exceeded'; END IF;
 IF before_history IS NULL THEN previous_entries='[]'::jsonb;
 ELSE
  previous_entries=before_history->'entries';
  IF (after_history-'entries') IS DISTINCT FROM (before_history-'entries') THEN RAISE EXCEPTION 'buyer followup metadata is immutable'; END IF;
 END IF;
 old_count=jsonb_array_length(previous_entries);
 IF new_count<old_count OR new_count>old_count+1 OR (before_history IS NULL AND new_count<>1) THEN
  RAISE EXCEPTION 'buyer followups must append one original message';
 END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(previous_entries) WITH ORDINALITY a(value,n)
  WHERE value IS DISTINCT FROM entries->(n::integer-1)) THEN RAISE EXCEPTION 'buyer followup prefix is immutable'; END IF;
 FOR item,position IN SELECT value,n::integer FROM jsonb_array_elements(entries) WITH ORDINALITY a(value,n) LOOP
  IF jsonb_typeof(item) IS DISTINCT FROM 'object'
   OR NOT(item ?& ARRAY['sequence','ticket_revision','state','message','submitted_at','request_hash'])
   OR (item-'sequence'-'ticket_revision'-'state'-'message'-'submitted_at'-'request_hash')<>'{}'::jsonb
   OR jsonb_typeof(item->'sequence') IS DISTINCT FROM 'number'
   OR item->>'sequence' IS DISTINCT FROM position::text
   OR jsonb_typeof(item->'ticket_revision') IS DISTINCT FROM 'number'
   OR item->>'ticket_revision' !~ '^[1-9][0-9]{0,9}$'
   OR (item->>'ticket_revision')::bigint NOT BETWEEN previous_revision+1 AND COALESCE((NEW.data->>'revision')::bigint,0)
   OR (item->>'ticket_revision')::bigint>2147483647
   OR item->>'state' IS NULL OR item->>'state' NOT IN ('OPEN','PROCESSING')
   OR jsonb_typeof(item->'message') IS DISTINCT FROM 'string' OR char_length(item->>'message') NOT BETWEEN 1 AND 2000
   OR jsonb_typeof(item->'request_hash') IS DISTINCT FROM 'string' OR item->>'request_hash' !~ '^[a-f0-9]{64}$'
   OR jsonb_typeof(item->'submitted_at') IS DISTINCT FROM 'string'
   OR item->>'submitted_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
   OR NOT pg_input_is_valid(item->>'submitted_at','timestamp with time zone') THEN
   RAISE EXCEPTION 'buyer followup item invalid';
  END IF;
  previous_revision=(item->>'ticket_revision')::bigint;
 END LOOP;
 IF new_count>old_count THEN
  last_item=entries->(new_count-1);next_state=CASE WHEN OLD.state='OPEN' THEN 'OPEN' ELSE 'PROCESSING' END;
  IF OLD.state NOT IN ('OPEN','PROCESSING','RESOLVED') OR NEW.state IS DISTINCT FROM next_state
   OR OLD.data->>'state' IS DISTINCT FROM OLD.state OR NEW.data->>'state' IS DISTINCT FROM NEW.state
   OR (NEW.data->>'revision')::bigint IS DISTINCT FROM COALESCE((OLD.data->>'revision')::bigint,0)+1
   OR last_item->>'ticket_revision' IS DISTINCT FROM NEW.data->>'revision'
   OR last_item->>'state' IS DISTINCT FROM NEW.state OR last_item->>'submitted_at' IS DISTINCT FROM NEW.data->>'updated_at'
   OR (last_item->>'submitted_at')::timestamptz IS DISTINCT FROM NEW.updated_at
   OR (to_jsonb(NEW)-'state'-'data'-'private'-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'state'-'data'-'private'-'updated_at')
   OR (NEW.data-'state'-'revision'-'updated_at') IS DISTINCT FROM (OLD.data-'state'-'revision'-'updated_at')
   OR (NEW.private-'buyer_followups') IS DISTINCT FROM (OLD.private-'buyer_followups')
   OR EXISTS(SELECT 1 FROM orders o WHERE o.tenant_id=OLD.tenant_id AND o.id=OLD.order_id AND o.private->>'media_revoked'='true')
   OR EXISTS(SELECT 1 FROM privacy_redactions p WHERE p.tenant_id=OLD.tenant_id AND p.target_table='support_tickets' AND p.target_id=OLD.id) THEN
   RAISE EXCEPTION 'buyer followup must bind only original ticket next revision and live private scope';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER protect_buyer_followups BEFORE INSERT OR UPDATE OR DELETE ON support_tickets
 FOR EACH ROW EXECUTE FUNCTION ypcc_protect_buyer_followups();
