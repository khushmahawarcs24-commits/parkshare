BEGIN;
CREATE TABLE IF NOT EXISTS phone_changes (
    user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    phone text NOT NULL, session_id text NOT NULL, code_hash text NOT NULL,
    attempts integer NOT NULL DEFAULT 0, sent_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refund_checks integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS refund_next_check timestamptz,
    ADD COLUMN IF NOT EXISTS refund_generation integer NOT NULL DEFAULT 0;
ALTER TABLE parking_spaces ADD COLUMN IF NOT EXISTS proposed_edit jsonb;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS listing_snapshot jsonb,
    ADD COLUMN IF NOT EXISTS extension_of integer REFERENCES bookings(id),
    ADD COLUMN IF NOT EXISTS overtime_minutes integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS order_started_at timestamptz;
CREATE INDEX IF NOT EXISTS booking_extensions ON bookings(extension_of) WHERE extension_of IS NOT NULL;
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_status_check;
ALTER TABLE bookings ADD CONSTRAINT bookings_status_check CHECK (status IN
    ('PENDING_PAYMENT','CONFIRMED','ACTIVE','COMPLETED','CANCELLED',
     'CANCELLATION_PENDING','PAYMENT_FAILED','EXPIRED','NO_SHOW','EXTENSION_PAID'));
CREATE OR REPLACE FUNCTION snapshot_listing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    SELECT jsonb_build_object('title',title,'address',address,'latitude',latitude,
        'longitude',longitude,'price_per_hour',price_per_hour,
        'terms','Cancellation available before start') INTO NEW.listing_snapshot
    FROM parking_spaces WHERE id=NEW.parking_space_id;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS booking_snapshot ON bookings;
CREATE TRIGGER booking_snapshot BEFORE INSERT ON bookings
    FOR EACH ROW EXECUTE FUNCTION snapshot_listing();
UPDATE users SET refresh_token=NULL WHERE account_status <> 'ACTIVE' AND refresh_token IS NOT NULL;
-- Reserve physical capacity for overdue vehicles in the next hour.
CREATE OR REPLACE FUNCTION parking_effective_load(space integer, day_requested date, starts time, ends time, zone_name text)
RETURNS integer LANGUAGE sql STABLE AS $load$
    SELECT parking_peak_load(space,day_requested,starts,ends) +
        (SELECT count(*)::integer FROM bookings b WHERE b.parking_space_id=space AND b.status='ACTIVE'
          AND (b.date+b.end_time) AT TIME ZONE zone_name <= now()
          AND (b.date+b.end_time) <= (day_requested+starts)
          AND (day_requested+starts) AT TIME ZONE zone_name < now()+interval '1 hour');
$load$;
COMMIT;
