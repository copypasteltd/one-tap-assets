-- Reply bodies stay inside support_tickets.private and use the existing receipt-
-- authorized whole-private-field redaction. No body backfill or new content table.
CREATE FUNCTION ypcc_protect_support_reply_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE before_history jsonb; after_history jsonb; baseline jsonb; entries jsonb;
 old_count integer; new_count integer; item jsonb; position integer;
BEGIN
 IF TG_OP='DELETE' THEN
  IF OLD.private ? 'reply_history' THEN RAISE EXCEPTION 'retained support reply history cannot be deleted'; END IF;
  RETURN OLD;
 END IF;
 IF ypcc_privacy_authorized('support_tickets',to_jsonb(OLD),to_jsonb(NEW)) THEN RETURN NEW; END IF;
 before_history=OLD.private->'reply_history'; after_history=NEW.private->'reply_history';
 IF before_history IS NOT NULL AND (after_history IS NULL OR after_history='null'::jsonb) THEN
  RAISE EXCEPTION 'retained support reply history cannot be removed';
 END IF;
 IF after_history IS NULL THEN RETURN NEW; END IF;
 IF jsonb_typeof(after_history) IS DISTINCT FROM 'object' OR (after_history-'version'-'legacy_gap'-'entries')<>'{}'::jsonb
  OR after_history->>'version' IS DISTINCT FROM 'YPCC-PRIVATE-STAFF-REPLY-HISTORY-1'
  OR jsonb_typeof(after_history->'legacy_gap') IS DISTINCT FROM 'boolean' OR jsonb_typeof(after_history->'entries') IS DISTINCT FROM 'array'
  OR NOT(after_history ?& ARRAY['version','legacy_gap','entries']) OR octet_length(after_history::text)>128000 THEN
  RAISE EXCEPTION 'support reply history structure invalid';
 END IF;
 entries=after_history->'entries';new_count=jsonb_array_length(entries);
 IF new_count>100 THEN RAISE EXCEPTION 'support reply history capacity exceeded'; END IF;
 IF before_history IS NOT NULL THEN
  baseline=before_history->'entries';
  IF (after_history-'entries') IS DISTINCT FROM (before_history-'entries') THEN RAISE EXCEPTION 'support history metadata cannot be replaced'; END IF;
 ELSE
  baseline='[]'::jsonb;
  IF OLD.private ? 'response' AND OLD.private->'response'<>'null'::jsonb THEN
   IF after_history->>'legacy_gap'<>'true' THEN RAISE EXCEPTION 'legacy support reply gap cannot be hidden'; END IF;
   baseline=jsonb_build_array(jsonb_build_object('sequence',1,'ticket_revision',NULL,'action','LEGACY_LAST_RESPONSE',
    'message',OLD.private->'response'->>'message','updated_at',OLD.private->'response'->>'updated_at'));
  END IF;
 END IF;
 old_count=jsonb_array_length(baseline);
 IF new_count<old_count OR new_count>old_count+1 THEN RAISE EXCEPTION 'support reply history must append one original message'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(baseline) WITH ORDINALITY a(value,n)
  WHERE value IS DISTINCT FROM entries->(n::integer-1)) THEN RAISE EXCEPTION 'support reply history prefix is immutable'; END IF;
 IF new_count>old_count AND ((NEW.data->>'revision')::bigint IS DISTINCT FROM (COALESCE((OLD.data->>'revision')::bigint,0)+1)
  OR entries->(new_count-1)->>'ticket_revision' IS DISTINCT FROM NEW.data->>'revision') THEN
  RAISE EXCEPTION 'new support reply must bind the next original ticket revision';
 END IF;
 FOR item,position IN SELECT value,n::integer FROM jsonb_array_elements(entries) WITH ORDINALITY a(value,n) LOOP
  IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR NOT(item ?& ARRAY['sequence','ticket_revision','action','message','updated_at'])
   OR (item-'sequence'-'ticket_revision'-'action'-'message'-'updated_at')<>'{}'::jsonb
   OR item->>'sequence' IS DISTINCT FROM position::text OR jsonb_typeof(item->'message') IS DISTINCT FROM 'string'
   OR char_length(item->>'message') NOT BETWEEN 1 AND 2000 OR jsonb_typeof(item->'updated_at') IS DISTINCT FROM 'string'
   OR item->>'updated_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
   OR NOT pg_input_is_valid(item->>'updated_at','timestamp with time zone') THEN RAISE EXCEPTION 'support reply item invalid'; END IF;
  IF item->>'action'='LEGACY_LAST_RESPONSE' THEN
   IF position<>1 OR item->'ticket_revision'<>'null'::jsonb OR after_history->>'legacy_gap'<>'true' THEN RAISE EXCEPTION 'legacy reply marker invalid'; END IF;
  ELSE
   IF (item->>'action' IS NULL OR item->>'action' NOT IN ('REPLY','RESOLVE')) OR jsonb_typeof(item->'ticket_revision') IS DISTINCT FROM 'number'
    OR (item->>'ticket_revision') !~ '^[1-9][0-9]*$' OR (item->>'ticket_revision')::bigint>COALESCE((NEW.data->>'revision')::bigint,0)
    OR (position>1 AND entries->(position-2)->'ticket_revision'<>'null'::jsonb
      AND (item->>'ticket_revision')::bigint<=(entries->(position-2)->>'ticket_revision')::bigint) THEN RAISE EXCEPTION 'reply revision/action invalid'; END IF;
  END IF;
 END LOOP;
 IF new_count>0 THEN
  item=entries->(new_count-1);
  IF NEW.private->'response' IS DISTINCT FROM jsonb_build_object('message',item->>'message','updated_at',item->>'updated_at') THEN RAISE EXCEPTION 'latest reply must match retained history'; END IF;
 ELSIF NEW.private ? 'response' AND NEW.private->'response'<>'null'::jsonb THEN RAISE EXCEPTION 'latest reply missing from history';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER protect_support_reply_history BEFORE UPDATE OR DELETE ON support_tickets
 FOR EACH ROW EXECUTE FUNCTION ypcc_protect_support_reply_history();
