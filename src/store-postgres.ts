import type { WebhookEvent } from "./events.js";

/**
 * PostgreSQL event store: one append-only `mailtea_webhook_events` table with
 * the full payload as JSONB plus indexed id columns for the hot lookups.
 * Idempotent on the envelope `event_id` (stable across retries and endpoints),
 * so replayed deliveries are safely ignored.
 */

/** What the server needs from a store — implement this to add other databases. */
export interface EventStore {
  ensureSchema(): Promise<void>;
  insertEvent(event: WebhookEvent, webhookId: string): Promise<"stored" | "duplicate">;
  close(): Promise<void>;
}

/** Kept in sync with schemas/postgresql.sql (guarded by store-postgres.test.ts). */
export const POSTGRES_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS mailtea_webhook_events (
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
`;

const INSERT_SQL = `INSERT INTO mailtea_webhook_events (
  event_id, webhook_id, event_type, event_created_at,
  email_id, issue_id, contact_id, publication_id, mode, data
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
ON CONFLICT (event_id) DO NOTHING`;

/** Minimal pg.Pool surface — injectable for tests. */
export interface PoolLike {
  query(text: string, values?: unknown[]): Promise<{ rowCount: number | null }>;
  end(): Promise<void>;
}

export interface CreatePostgresStoreOptions {
  connectionString?: string;
  /** Injectable for tests; defaults to a real pg.Pool over `connectionString`. */
  pool?: PoolLike;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function createPostgresStore(options: CreatePostgresStoreOptions): EventStore {
  let pool: PoolLike | undefined = options.pool;

  async function getPool(): Promise<PoolLike> {
    if (!pool) {
      if (!options.connectionString) {
        throw new Error("createPostgresStore requires a connectionString or a pool");
      }
      // Dynamic import keeps `pg` out of the library bundle — it is only loaded
      // when the store is actually used (the server), never by lib consumers.
      const { default: pg } = await import("pg");
      pool = new pg.Pool({ connectionString: options.connectionString }) as unknown as PoolLike;
    }
    return pool;
  }

  return {
    async ensureSchema() {
      await (await getPool()).query(POSTGRES_SCHEMA_SQL);
    },

    async insertEvent(event, webhookId) {
      const data = event.data as unknown as Record<string, unknown>;
      const result = await (await getPool()).query(INSERT_SQL, [
        event.id,
        webhookId,
        event.type,
        event.created_at,
        stringOrNull(data.email_id),
        stringOrNull(data.issue_id),
        stringOrNull(data.contact_id),
        stringOrNull(data.publication_id),
        // From the ENVELOPE, not from `data` — one field covers all 21 event
        // types. `verifyAndParse` has already defaulted an absent value to
        // `live`, so this is never undefined. The column is plain `TEXT` with
        // no CHECK, so a mode a newer server adds is stored as sent: the type
        // names today's two values, the database keeps whatever arrived.
        event.mode as string,
        JSON.stringify(event.data)
      ]);
      return (result.rowCount ?? 0) > 0 ? "stored" : "duplicate";
    },

    async close() {
      if (pool) {
        await pool.end();
      }
    }
  };
}
