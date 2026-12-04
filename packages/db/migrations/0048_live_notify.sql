-- C2 live updates (finding W10): every outbox event also sends a small notification so open screens
-- refresh within a second. The payload is the workspace id and the event name only (no personal data,
-- well under the 8 KB NOTIFY limit). Production fans these out through Redis per regional cell.
CREATE OR REPLACE FUNCTION app_outbox_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('rh_live', json_build_object('t', NEW.tenant_id, 'n', NEW.name, 'k', split_part(NEW.key, ':', 1))::text);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER outbox_events_notify AFTER INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION app_outbox_notify();
