import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPostgresStore, POSTGRES_SCHEMA_SQL, type PoolLike } from "./store-postgres.js";
import type { WebhookEvent } from "./events.js";

function fakePool(rowCount = 1) {
  const calls: { text: string; values?: unknown[] }[] = [];
  const pool: PoolLike = {
    async query(text, values) {
      calls.push({ text, values });
      return { rowCount };
    },
    async end() {}
  };
  return { pool, calls };
}

const BOUNCED: WebhookEvent = {
  id: "evt_abc123",
  type: "email.bounced",
  created_at: "2026-07-13T00:00:00.000Z",
  data: {
    recipients: ["bounce@example.com"],
    bounced_at: "2026-07-13T00:00:00.000Z",
    issue_id: "iss_9",
    publication_id: "pub_1"
  }
};

test("ensureSchema issues the schema SQL", async () => {
  const { pool, calls } = fakePool();
  await createPostgresStore({ pool }).ensureSchema();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.text, POSTGRES_SCHEMA_SQL);
});

test("insertEvent extracts id columns and stores the full payload as JSON", async () => {
  const { pool, calls } = fakePool();
  const status = await createPostgresStore({ pool }).insertEvent(BOUNCED, "whdel_1");
  assert.equal(status, "stored");
  const values = calls[0]?.values;
  assert.deepEqual(values?.slice(0, 4), [
    "evt_abc123",
    "whdel_1",
    "email.bounced",
    "2026-07-13T00:00:00.000Z"
  ]);
  // email_id, issue_id, contact_id, publication_id
  assert.deepEqual(values?.slice(4, 8), [null, "iss_9", null, "pub_1"]);
  assert.deepEqual(JSON.parse(values?.[8] as string), BOUNCED.data);
  assert.match(calls[0]?.text ?? "", /ON CONFLICT \(event_id\) DO NOTHING/);
});

test("insertEvent reports a duplicate when the insert is skipped", async () => {
  const { pool } = fakePool(0);
  assert.equal(await createPostgresStore({ pool }).insertEvent(BOUNCED, "whdel_1"), "duplicate");
});

test("contact events populate contact_id", async () => {
  const { pool, calls } = fakePool();
  await createPostgresStore({ pool }).insertEvent(
    {
      id: "evt_c1",
      type: "contact.deleted",
      created_at: "2026-07-13T00:00:00.000Z",
      data: { contact_id: "ct_7", publication_id: "pub_1", email: "a@b.co" }
    },
    "whdel_2"
  );
  assert.deepEqual(calls[0]?.values?.slice(4, 8), [null, null, "ct_7", "pub_1"]);
});

test("createPostgresStore without pool or connectionString rejects on use", async () => {
  await assert.rejects(() => createPostgresStore({}).ensureSchema(), /connectionString/);
});

test("schemas/postgresql.sql matches the embedded schema", () => {
  const file = readFileSync(new URL("../schemas/postgresql.sql", import.meta.url), "utf8");
  assert.ok(
    file.includes(POSTGRES_SCHEMA_SQL.trim()),
    "schemas/postgresql.sql drifted from POSTGRES_SCHEMA_SQL in store-postgres.ts"
  );
});
