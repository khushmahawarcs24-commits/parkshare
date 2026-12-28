BEGIN;
ALTER TABLE public.parking_spaces
    ADD COLUMN IF NOT EXISTS capacity integer NOT NULL DEFAULT 1 CHECK (capacity BETWEEN 1 AND 500),
    ADD COLUMN IF NOT EXISTS vehicle_types text[] NOT NULL DEFAULT ARRAY['car', 'bike']
        CHECK (cardinality(vehicle_types) BETWEEN 1 AND 2
               AND vehicle_types <@ ARRAY['car', 'bike']::text[]
               AND array_position(vehicle_types, NULL) IS NULL
               AND (cardinality(vehicle_types) = 1 OR vehicle_types[1] <> vehicle_types[2])),
    ADD COLUMN IF NOT EXISTS archived_at timestamptz;

CREATE TABLE IF NOT EXISTS public.parking_images (
    id uuid PRIMARY KEY,
    parking_space_id integer NOT NULL REFERENCES public.parking_spaces(id) ON DELETE CASCADE,
    content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif')),
    contents bytea NOT NULL CHECK (octet_length(contents) BETWEEN 1 AND 5242880)
);
CREATE INDEX IF NOT EXISTS parking_images_space_idx ON public.parking_images(parking_space_id);

ALTER TABLE public.availability_slots
    ADD COLUMN IF NOT EXISTS rule_id integer REFERENCES public.availability_rules(id) ON DELETE SET NULL;

UPDATE public.availability_slots s
SET rule_id = (
    SELECT MIN(r.id) FROM public.availability_rules r
    WHERE r.parking_space_id = s.parking_space_id AND r.start_time = s.start_time AND r.end_time = s.end_time
      AND s.date BETWEEN r.valid_from AND LEAST(COALESCE(r.valid_until, r.valid_from + 30), r.valid_from + 30)
      AND EXTRACT(DOW FROM s.date)::integer = ANY(r.days_of_week)
)
WHERE s.source = 'recurring' AND s.rule_id IS NULL;

CREATE INDEX IF NOT EXISTS parking_spaces_owner_idx ON public.parking_spaces(owner_id);
CREATE INDEX IF NOT EXISTS parking_availability_window_idx ON public.availability_slots(parking_space_id, date, status, start_time);
CREATE INDEX IF NOT EXISTS parking_booking_window_idx ON public.bookings(parking_space_id, date, start_time)
    WHERE status IN ('PENDING_PAYMENT', 'CONFIRMED', 'ACTIVE', 'CANCELLATION_PENDING');

CREATE OR REPLACE FUNCTION public.parking_peak_load(
    space_id integer, booking_date date, from_time time, until_time time
) RETURNS integer LANGUAGE sql STABLE AS $function$
    WITH reservations AS (
        SELECT b.start_time, b.end_time FROM public.bookings b
        WHERE b.parking_space_id = space_id AND b.date = booking_date
          AND b.status IN ('PENDING_PAYMENT', 'CONFIRMED', 'ACTIVE', 'CANCELLATION_PENDING')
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
INSERT INTO public.platform_config (key, value) VALUES ('commission_rate', 0.1000) ON CONFLICT (key) DO NOTHING;
COMMIT;
