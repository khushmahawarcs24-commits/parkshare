BEGIN;
ALTER TABLE public.bookings ADD COLUMN IF NOT EXISTS request_key uuid,
    ADD COLUMN IF NOT EXISTS pass_nonce uuid, ADD COLUMN IF NOT EXISTS vehicle_number_snapshot text;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS captured_at timestamptz,
    ADD COLUMN IF NOT EXISTS currency varchar(3) NOT NULL DEFAULT 'INR';

CREATE UNIQUE INDEX IF NOT EXISTS booking_request_unique
    ON public.bookings(seeker_id, request_key) WHERE request_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS bookings_seeker_window_idx ON public.bookings(seeker_id, date, start_time);
CREATE INDEX IF NOT EXISTS payments_booking_idx ON public.payments(booking_id, id DESC);

CREATE TABLE IF NOT EXISTS public.razorpay_webhook_events (
    event_id text PRIMARY KEY,
    received_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.razorpay_payment_attempts (
    provider_payment_id text PRIMARY KEY,
    payment_id integer NOT NULL REFERENCES public.payments(id) ON DELETE CASCADE,
    status text NOT NULL CHECK (status IN ('FAILED', 'CAPTURED')),
    recorded_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS razorpay_attempt_order_idx ON public.razorpay_payment_attempts(payment_id, recorded_at);

UPDATE public.bookings b SET pass_nonce = gen_random_uuid()
WHERE b.pass_nonce IS NULL AND b.status IN ('CONFIRMED','ACTIVE');
UPDATE public.bookings b SET vehicle_number_snapshot = v.vehicle_number
FROM public.vehicles v WHERE v.id = b.vehicle_id AND b.vehicle_number_snapshot IS NULL;

CREATE OR REPLACE FUNCTION public.parking_peak_load(
    space_id integer, booking_date date, from_time time, until_time time
) RETURNS integer LANGUAGE sql STABLE AS $function$
    WITH reservations AS (
        SELECT b.start_time, b.end_time FROM public.bookings b
        WHERE b.parking_space_id = space_id AND b.date = booking_date
          AND (b.status IN ('CONFIRMED', 'ACTIVE', 'CANCELLATION_PENDING')
            OR b.status = 'PENDING_PAYMENT' AND (b.expires_at IS NULL OR b.expires_at > NOW()))
          AND b.start_time < until_time AND b.end_time > from_time
    ), change_points AS (
        SELECT from_time AS point
        UNION
        SELECT start_time FROM reservations WHERE start_time > from_time
    )
    SELECT COALESCE(MAX(n), 0)::integer FROM (
        SELECT COUNT(*) AS n FROM change_points p
        JOIN reservations r ON r.start_time <= p.point AND r.end_time > p.point
        GROUP BY p.point
    ) loads;
$function$;
COMMIT;
