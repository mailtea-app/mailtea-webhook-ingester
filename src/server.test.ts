import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { signWebhook } from "./webhook-signing.js";
import { createIngesterServer } from "./server.js";
import type { EventStore } from "./store-postgres.js";
import type { WebhookEvent } from "./events.js";

const SECRET = "whsec_dGVzdC1zaWduaW5nLWtleS0zMi1ieXRlcy1sb25n";

function fakeStore(overrides: Partial<EventStore> = {}) {
  const inserted: { event: WebhookEvent; webhookId: string }[] = [];
  const store: EventStore = {
    async ensureSchema() {},
    async insertEvent(event, webhookId) {
      inserted.push({ event, webhookId });
      return "stored";
    },
    async close() {},
    ...overrides
  };
  return { store, inserted };
}

async function withServer(
  store: EventStore,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = createIngesterServer({ secret: SECRET, store });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function signedRequest(body: string, msgId = "whdel_1") {
  const timestamp = Math.floor(Date.now() / 1000);
  return {
    method: "POST",
    headers: {
      "webhook-id": msgId,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": signWebhook({ secret: SECRET, msgId, timestamp, payload: body })
    },
    body
  };
}

const EVENT_BODY = JSON.stringify({
  id: "evt_1",
  type: "email.delivered",
  created_at: "2026-07-13T00:00:00.000Z",
  data: { email_id: "em_1", to: "a@b.co", from: "c@d.co", subject: "hi", delivered_at: "2026-07-13T00:00:00.000Z" }
});

test("stores a verified delivery and reports it", async () => {
  const { store, inserted } = fakeStore();
  await withServer(store, async (base) => {
    const res = await fetch(base, signedRequest(EVENT_BODY));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "stored", event_id: "evt_1", type: "email.delivered" });
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0]?.webhookId, "whdel_1");
    assert.equal(inserted[0]?.event.type, "email.delivered");
  });
});

test("reports duplicates without failing the delivery", async () => {
  const { store } = fakeStore({ insertEvent: async () => "duplicate" });
  await withServer(store, async (base) => {
    const res = await fetch(base, signedRequest(EVENT_BODY));
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { status: string }).status, "duplicate");
  });
});

test("401 on a bad signature, nothing stored", async () => {
  const { store, inserted } = fakeStore();
  await withServer(store, async (base) => {
    const req = signedRequest(EVENT_BODY);
    req.headers["webhook-signature"] = "v1,bogus";
    const res = await fetch(base, req);
    assert.equal(res.status, 401);
    assert.equal(inserted.length, 0);
  });
});

test("500 when storage fails (Mailtea retries)", async () => {
  const { store } = fakeStore({
    insertEvent: async () => {
      throw new Error("db down");
    }
  });
  await withServer(store, async (base) => {
    const res = await fetch(base, signedRequest(EVENT_BODY));
    assert.equal(res.status, 500);
  });
});

test("routing: healthz 200, unknown path 404, GET / 405", async () => {
  const { store } = fakeStore();
  await withServer(store, async (base) => {
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    assert.equal((await fetch(`${base}/nope`, signedRequest(EVENT_BODY))).status, 404);
    assert.equal((await fetch(base)).status, 405);
  });
});
