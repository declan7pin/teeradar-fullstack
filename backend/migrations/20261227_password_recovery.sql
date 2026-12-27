BEGIN;

ALTER TABLE users
ADD COLUMN IF NOT EXISTS
  auth_session_version BIGINT NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS auth_password_resets (
  id BIGSERIAL PRIMARY KEY,

  user_id INTEGER NOT NULL
    REFERENCES users(id) ON DELETE CASCADE,

  code_hash TEXT NOT NULL,

  expires_at TIMESTAMPTZ NOT NULL,

  attempts INTEGER NOT NULL DEFAULT 0
    CHECK (attempts BETWEEN 0 AND 5),

  verified_at TIMESTAMPTZ,

  reset_token_hash TEXT UNIQUE,

  reset_token_expires_at TIMESTAMPTZ,

  used_at TIMESTAMPTZ,

  invalidated_at TIMESTAMPTZ,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS
  idx_auth_password_resets_user_created
ON auth_password_resets (
  user_id,
  created_at DESC
);

CREATE UNIQUE INDEX IF NOT EXISTS
  idx_auth_password_resets_active_user
ON auth_password_resets (user_id)
WHERE used_at IS NULL
  AND invalidated_at IS NULL;

CREATE TABLE IF NOT EXISTS auth_password_reset_limits (
  scope TEXT NOT NULL,

  identifier_hash TEXT NOT NULL,

  window_started_at TIMESTAMPTZ
    NOT NULL DEFAULT NOW(),

  request_count INTEGER NOT NULL DEFAULT 0
    CHECK (request_count >= 0),

  last_request_at TIMESTAMPTZ,

  PRIMARY KEY (scope, identifier_hash)
);

COMMIT;
