import test from "node:test";
import assert from "node:assert/strict";
import { signWebhook } from "./webhook-signing.js";
import { ingestWebhook, createIngester, WebhookVerificationError } from "./ingest.js";
import type { WebhookEvent } from "./events.js";

const SECRET = "whsec_dGVzdC1zaWduaW5nLWtleS0zMi1ieXRlcy1sb25n";
const MSG_ID = "whdel_0123456789abcdef";
const TIMESTAMP = 1_700_000_000; // Unix seconds

const BOUNCED_EVENT = {
  id: "evt_abc123",
  type: "email.bounced",
  created_at: "2026-07-13T00:00:00.000Z",
  data: {
    recipients: ["bounce@example.com"],
    bounce_type: "Permanent",
    bounced_at: "2026-07-13T00:00:00.000Z",
    email_id: "em_123"
  }
};

function signedDelivery(event: unknown = BOUNCED_EVENT, secret = SECRET) {
  const payload = JSON.stringify(event);
  const signature = signWebhook({ secret, msgId: MSG_ID, timestamp: TIMESTAMP, payload });
  return {
    payload,
    headers: {
      "webhook-id": MSG_ID,
      "webhook-timestamp": String(TIMESTAMP),
      "webhook-signature": signature
    }
  };
}

function expectVerificationError(fn: () => unknown, code: string) {
  try {
    fn();
    assert.fail("expected WebhookVerificationError");
  } catch (error) {
    assert.ok(error instanceof WebhookVerificationError, `got ${String(error)}`);
    assert.equal(error.code, code);
  }
}

test("ingestWebhook: verifies and parses a signed delivery", () => {
  const { payload, headers } = signedDelivery();
  const event = ingestWebhook({ secret: SECRET, payload, headers, now: TIMESTAMP + 10 });
  assert.equal(event.type, "email.bounced");
  assert.equal(event.id, "evt_abc123");
  if (event.type === "email.bounced") {
    assert.deepEqual(event.data.recipients, ["bounce@example.com"]);
  }
});

test("ingestWebhook: an envelope without mode ingests as live", () => {
  // The load-bearing case. A delivery row written before test mode shipped, or
  // a self-host on an older API, sends no `mode`. Requiring it would have
  // broken every deployed ingester on ship day.
  assert.ok(!("mode" in BOUNCED_EVENT), "fixture must not carry a mode");
  const { payload, headers } = signedDelivery();
  const event = ingestWebhook({ secret: SECRET, payload, headers, now: TIMESTAMP });
  assert.equal(event.mode, "live");
});

test("ingestWebhook: mode test is preserved", () => {
  const { payload, headers } = signedDelivery({ ...BOUNCED_EVENT, mode: "test" });
  const event = ingestWebhook({ secret: SECRET, payload, headers, now: TIMESTAMP });
  assert.equal(event.mode, "test");
});

test("ingestWebhook: an unrecognized mode is preserved verbatim", () => {
  // NOT folded into live. The column is plain text, so keeping the value is
  // lossless, and the server refuses an unknown mode outright rather than
  // guessing — filing a `sandbox` row as `live` would put it in every
  // live-only delivery report.
  const { payload, headers } = signedDelivery({ ...BOUNCED_EVENT, mode: "sandbox" });
  const event = ingestWebhook({ secret: SECRET, payload, headers, now: TIMESTAMP });
  assert.equal(event.mode, "sandbox");
});

test("ingestWebhook: a present-but-unusable mode reads as live", () => {
  // An empty string and a non-string carry nothing worth preserving, and the
  // server treats an empty mode as absent too.
  for (const bogus of ["", 5, null, {}]) {
    const { payload, headers } = signedDelivery({ ...BOUNCED_EVENT, mode: bogus });
    const event = ingestWebhook({ secret: SECRET, payload, headers, now: TIMESTAMP });
    assert.equal(event.mode, "live", `mode ${JSON.stringify(bogus)} should read as live`);
  }
});

test("ingestWebhook: accepts WHATWG Headers and array header values", () => {
  const { payload, headers } = signedDelivery();
  const whatwg = new Headers(headers as Record<string, string>);
  assert.equal(
    ingestWebhook({ secret: SECRET, payload, headers: whatwg, now: TIMESTAMP }).id,
    "evt_abc123"
  );
  const arrays = {
    "Webhook-Id": [headers["webhook-id"]],
    "WEBHOOK-TIMESTAMP": headers["webhook-timestamp"],
    "webhook-signature": [headers["webhook-signature"]]
  };
  assert.equal(
    ingestWebhook({ secret: SECRET, payload, headers: arrays, now: TIMESTAMP }).id,
    "evt_abc123"
  );
});

test("ingestWebhook: rejects a tampered payload", () => {
  const { payload, headers } = signedDelivery();
  expectVerificationError(
    () => ingestWebhook({ secret: SECRET, payload: payload.replace("bounce@", "evil@"), headers, now: TIMESTAMP }),
    "invalid_signature"
  );
});

test("ingestWebhook: rejects the wrong secret", () => {
  const { payload, headers } = signedDelivery();
  expectVerificationError(
    () =>
      ingestWebhook({
        secret: "whsec_b3RoZXIta2V5LW90aGVyLWtleS1vdGhlci1rZXk=",
        payload,
        headers,
        now: TIMESTAMP
      }),
    "invalid_signature"
  );
});

test("ingestWebhook: rejects a stale timestamp (replay protection)", () => {
  const { payload, headers } = signedDelivery();
  expectVerificationError(
    () => ingestWebhook({ secret: SECRET, payload, headers, now: TIMESTAMP + 301 }),
    "invalid_signature"
  );
  // Within tolerance passes.
  assert.equal(
    ingestWebhook({ secret: SECRET, payload, headers, now: TIMESTAMP + 299 }).id,
    "evt_abc123"
  );
});

test("ingestWebhook: rejects missing headers", () => {
  const { payload, headers } = signedDelivery();
  const { "webhook-signature": _dropped, ...withoutSignature } = headers;
  expectVerificationError(
    () => ingestWebhook({ secret: SECRET, payload, headers: withoutSignature, now: TIMESTAMP }),
    "missing_header"
  );
});

test("ingestWebhook: accepts rotated signatures (multiple space-delimited tokens)", () => {
  const { payload, headers } = signedDelivery();
  const rotated = { ...headers, "webhook-signature": `v1,AAAA ${headers["webhook-signature"]}` };
  assert.equal(ingestWebhook({ secret: SECRET, payload, headers: rotated, now: TIMESTAMP }).id, "evt_abc123");
});

test("ingestWebhook: rejects a signed body that is not an event envelope", () => {
  const { payload, headers } = signedDelivery("not an envelope");
  expectVerificationError(
    () => ingestWebhook({ secret: SECRET, payload, headers, now: TIMESTAMP }),
    "invalid_payload"
  );
});

test("ingestWebhook: passes unknown event types through (forward compatibility)", () => {
  const { payload, headers } = signedDelivery({
    id: "evt_new",
    type: "email.landed_on_the_moon",
    created_at: "2026-07-13T00:00:00.000Z",
    data: {}
  });
  const event = ingestWebhook({ secret: SECRET, payload, headers, now: TIMESTAMP });
  assert.equal(event.id, "evt_new");
});

test("createIngester: dispatches to matching and onAny handlers only", async () => {
  const seen: string[] = [];
  const ingester = createIngester({ secret: SECRET })
    .on("email.bounced", (event) => {
      seen.push(`bounced:${event.data.recipients[0]}`);
    })
    .on("email.opened", () => {
      seen.push("opened");
    })
    .onAny((event) => {
      seen.push(`any:${event.type}`);
    });

  const { payload, headers } = signedDelivery();
  // now is not injectable through ingest() — createIngester verifies against the
  // real clock, so re-sign with a current timestamp for the dispatch tests.
  const nowSeconds = Math.floor(Date.now() / 1000);
  const freshSignature = signWebhook({ secret: SECRET, msgId: MSG_ID, timestamp: nowSeconds, payload });
  const event = await ingester.ingest({
    payload,
    headers: { ...headers, "webhook-timestamp": String(nowSeconds), "webhook-signature": freshSignature }
  });
  assert.equal(event.type, "email.bounced");
  assert.deepEqual(seen, ["bounced:bounce@example.com", "any:email.bounced"]);
});

test("fetchHandler: 204 on success, 401 on bad signature, 405 on GET, 500 on handler throw", async () => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify(BOUNCED_EVENT);
  const signature = signWebhook({ secret: SECRET, msgId: MSG_ID, timestamp: nowSeconds, payload });
  const makeRequest = (sig: string) =>
    new Request("https://receiver.example/webhooks/mailtea", {
      method: "POST",
      headers: {
        "webhook-id": MSG_ID,
        "webhook-timestamp": String(nowSeconds),
        "webhook-signature": sig
      },
      body: payload
    });

  const ok = createIngester({ secret: SECRET });
  assert.equal((await ok.fetchHandler(makeRequest(signature))).status, 204);
  assert.equal((await ok.fetchHandler(makeRequest("v1,bogus"))).status, 401);
  assert.equal(
    (await ok.fetchHandler(new Request("https://receiver.example/", { method: "GET" }))).status,
    405
  );

  const throwing = createIngester({ secret: SECRET }).onAny(() => {
    throw new Error("handler exploded");
  });
  assert.equal((await throwing.fetchHandler(makeRequest(signature))).status, 500);
});

// Compile-time: switching on type narrows data.
export function _narrowingCheck(event: WebhookEvent): string {
  switch (event.type) {
    case "email.clicked":
      return event.data.link;
    case "contact.deleted":
      return event.data.contact_id;
    default:
      return event.id;
  }
}

test("a pre-rename event name dispatches to the renamed handler", async () => {
  // This is an event store: `event_type` is plain TEXT with no CHECK, so rows
  // persisted before the tag → topic rename must still reach a handler.
  const seen: string[] = [];
  const ingester = createIngester({ secret: SECRET }).on("contact.topic_subscribed", (event) => {
    seen.push(event.type);
  });

  const delivery = signedDelivery({
    id: "evt_legacy",
    type: "contact.tag_subscribed",
    created_at: "2026-07-13T00:00:00.000Z",
    data: {
      contact_id: "con_1",
      publication_id: "pub_1",
      email: "reader@example.com",
      topic_id: "tag_1",
      previous_status: "unsubscribed",
      status: "subscribed",
      source: "api",
      occurred_at: "2026-07-13T00:00:00.000Z"
    }
  });

  // createIngester verifies against the real clock, so re-sign with a current
  // timestamp (same shape as the dispatch tests above).
  const nowSeconds = Math.floor(Date.now() / 1000);
  await ingester.ingest({
    payload: delivery.payload,
    headers: {
      "webhook-id": MSG_ID,
      "webhook-timestamp": String(nowSeconds),
      "webhook-signature": signWebhook({
        secret: SECRET,
        msgId: MSG_ID,
        timestamp: nowSeconds,
        payload: delivery.payload
      })
    }
  });

  // `event.type` is left exactly as received — the stored row is the record of
  // what was sent — but the renamed handler still fires.
  assert.deepEqual(seen, ["contact.tag_subscribed"]);
});
