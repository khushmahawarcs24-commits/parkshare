BEGIN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS bio varchar(500) NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique ON users (lower(email));
COMMIT;
