CREATE TABLE IF NOT EXISTS users (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username       TEXT NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9_]{3,32}$'),
  password_hash  TEXT NOT NULL,
  public_key     TEXT NOT NULL,
  key_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Profiles & privacy settings
ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT '' CHECK (char_length(display_name) <= 40);
ALTER TABLE users ADD COLUMN IF NOT EXISTS bio TEXT NOT NULL DEFAULT 'Hey there! I am using Riot.' CHECK (char_length(bio) <= 140);
ALTER TABLE users ADD COLUMN IF NOT EXISTS show_presence BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS salt TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS encrypted_keys TEXT;

-- Cloud-synced encrypted history (encrypted client-side with user's password-derived key)
CREATE TABLE IF NOT EXISTS user_sync (
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id         TEXT NOT NULL,
  kind       TEXT NOT NULL, -- 'msg', 'contact', 'group'
  peer_id    TEXT NOT NULL,
  data       TEXT NOT NULL,
  created_at BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, kind, id)
);

-- Server-enforced blocking (blocker will not receive anything from blocked)
CREATE TABLE IF NOT EXISTS blocks (
  blocker    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker, blocked)
);

-- User reports. Messages are E2EE, so evidence is whatever the reporter chooses to attach (unverifiable).
CREATE TABLE IF NOT EXISTS reports (
  id         BIGSERIAL PRIMARY KEY,
  reporter   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reported   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason     TEXT NOT NULL,
  details    TEXT NOT NULL DEFAULT '',
  evidence   TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Persistent login sessions (survives Redis restarts & mobile app reopening for 30 days)
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Persistent server key-value store (e.g., VAPID keys for Web Push)
CREATE TABLE IF NOT EXISTS app_kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

-- Mobile & desktop Web Push subscriptions
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Native Android Firebase Cloud Messaging (FCM) device tokens
CREATE TABLE IF NOT EXISTS fcm_tokens (
  token      TEXT PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
