-- C0: two-step verification (TOTP + backup codes) for staff logins, via better-auth's two-factor plugin,
-- and a step-up timestamp on sessions for sensitive actions (refunds, exports, ID documents, payout details).
ALTER TABLE users ADD COLUMN two_factor_enabled boolean NOT NULL DEFAULT false;
--> statement-breakpoint
-- The app role may only update listed user columns (0008); the plugin sets this flag.
GRANT UPDATE (two_factor_enabled) ON users TO rental_app;
--> statement-breakpoint
-- Login table like users/sessions (outside tenant RLS; finding W5 moves these behind definer functions).
-- The secret and backup codes are encrypted by better-auth with BETTER_AUTH_SECRET.
CREATE TABLE two_factors (
  id text PRIMARY KEY,
  secret text NOT NULL,
  backup_codes text NOT NULL,
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  verified boolean DEFAULT true,
  failed_verification_count integer DEFAULT 0,
  locked_until timestamptz
);
--> statement-breakpoint
CREATE INDEX two_factors_user_id ON two_factors (user_id);
--> statement-breakpoint
CREATE INDEX two_factors_secret ON two_factors (secret);
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN step_up_at timestamptz;
--> statement-breakpoint
GRANT UPDATE (step_up_at) ON sessions TO rental_app;
