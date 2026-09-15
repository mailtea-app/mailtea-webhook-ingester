-- Mailtea Webhook Ingester — PostgreSQL schema
-- The server auto-creates this on boot; run it manually only if your database
-- user lacks DDL privileges.

CREATE TABLE IF NOT EXISTS mailtea_webhook_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  webhook_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_created_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  email_id TEXT,
  issue_id TEXT,
  contact_id TEXT,
  publication_id TEXT,
  mode TEXT NOT NULL DEFAULT 'live',
  data JSONB NOT NULL
);

-- CREATE TABLE IF NOT EXISTS does nothing to a table that already exists, so a
-- column added after the first release needs its own idempotent statement or an
-- upgraded ingester inserts into a column its database does not have. The
-- DEFAULT backfills every historical row as live, which is what they were.
ALTER TABLE mailtea_webhook_events
  ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'live';

CREATE INDEX IF NOT EXISTS idx_mailtea_wh_events_event_type ON mailtea_webhook_events(event_type);
CREATE INDEX IF NOT EXISTS idx_mailtea_wh_events_email_id ON mailtea_webhook_events(email_id);
CREATE INDEX IF NOT EXISTS idx_mailtea_wh_events_contact_id ON mailtea_webhook_events(contact_id);
CREATE INDEX IF NOT EXISTS idx_mailtea_wh_events_received_at ON mailtea_webhook_events(received_at);
CREATE INDEX IF NOT EXISTS idx_mailtea_wh_events_mode_created ON mailtea_webhook_events(mode, event_created_at);
