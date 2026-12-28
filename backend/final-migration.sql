BEGIN;
-- Final administration and notification features.
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_account_status_check;
ALTER TABLE public.users ADD CONSTRAINT users_account_status_check
    CHECK (account_status IN ('ACTIVE','SUSPENDED','DEACTIVATED'));

ALTER TABLE public.parking_spaces ADD COLUMN IF NOT EXISTS admin_deactivated_at timestamptz;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS event_key text,
    ADD COLUMN IF NOT EXISTS booking_id integer REFERENCES public.bookings(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS notifications_user_event_idx ON public.notifications(user_id,event_key);
CREATE INDEX IF NOT EXISTS notifications_user_feed_idx ON public.notifications(user_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS notifications_user_unread_idx ON public.notifications(user_id) WHERE is_read = false;
CREATE INDEX IF NOT EXISTS confirmed_booking_arrival_idx ON public.bookings(date,start_time) WHERE status = 'CONFIRMED';

CREATE TABLE IF NOT EXISTS public.parking_reports (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parking_space_id integer NOT NULL REFERENCES public.parking_spaces(id) ON DELETE CASCADE,
    reporter_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    reason text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 1000),
    status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RESOLVED','DISMISSED')),
    created_at timestamptz NOT NULL DEFAULT NOW(),
    reviewed_at timestamptz,
    reviewed_by integer REFERENCES public.users(id) ON DELETE SET NULL,
    review_note text CHECK (char_length(review_note) <= 1000)
);
CREATE UNIQUE INDEX IF NOT EXISTS parking_reports_one_open_idx
    ON public.parking_reports(parking_space_id,reporter_id) WHERE status = 'OPEN';
CREATE INDEX IF NOT EXISTS parking_reports_status_idx ON public.parking_reports(status,created_at DESC);
COMMIT;
