# mailtea-webhook-ingester

Receive [Mailtea](https://mailtea.app) webhooks safely: verify the
[Standard Webhooks](https://www.standardwebhooks.com) signature, protect
against replays, and route typed events to your handlers. Zero dependencies;
works in Node.js 18+, Bun, Deno, and edge runtimes.

## Install

```bash
npm install mailtea-webhook-ingester
```

## Usage

Create an ingester with your endpoint's signing secret (`whsec_...`, shown when
you create the webhook in the Mailtea dashboard or via `POST /v1/webhooks`),
register handlers, and wire it to your framework.

```ts
import { createIngester } from "mailtea-webhook-ingester";

const ingester = createIngester({ secret: process.env.MAILTEA_WEBHOOK_SECRET! })
  .on("email.bounced", async ({ data }) => {
    await crm.flagBounce(data.recipients);
  })
  .on("email.received", async ({ data }) => {
    console.log(`inbound from ${data.from}: ${data.subject}`);
  })
  .onAny((event) => console.log(event.type, event.id));
```

### Fetch-based runtimes (Next.js, Hono, Bun, Deno, Cloudflare Workers)

```ts
// app/api/webhooks/mailtea/route.ts (Next.js route handler)
export const POST = ingester.fetchHandler;
```

`fetchHandler` responds 204 on success, 401 on a bad signature, and 500 when a
handler throws — Mailtea retries any non-2xx.

### Express / Node

Pass the **raw** body (signature verification fails on re-serialized JSON):

```ts
import { WebhookVerificationError } from "mailtea-webhook-ingester";

app.post("/webhooks/mailtea", express.text({ type: "*/*" }), async (req, res) => {
  try {
    await ingester.ingest({ payload: req.body, headers: req.headers });
    res.status(204).end();
  } catch (error) {
    res.status(error instanceof WebhookVerificationError ? 401 : 500).end();
  }
});
```

### Just verify + parse

```ts
import { ingestWebhook } from "mailtea-webhook-ingester";

const event = ingestWebhook({ secret, payload: rawBody, headers });
// event is a discriminated union — switching on event.type narrows event.data
```

## Events

| Type | Payload highlights |
| --- | --- |
| `email.received` | Inbound email metadata: `from`, `to`, `subject`, `attachments` |
| `email.sent` / `email.delivered` / `email.delivery_delayed` / `email.failed` / `email.suppressed` | Transactional lifecycle for one recipient |
| `email.bounced` / `email.complained` | `recipients` + exactly one of `email_id` (transactional) or `issue_id` (newsletter send) |
| `email.opened` / `email.clicked` | Engagement, `email.clicked` carries the `link` |
| `contact.created` / `contact.updated` / `contact.unsubscribed` | Full contact snapshot |
| `contact.deleted` | Identifying fields only |

Payloads are metadata only — no HTML/text bodies. Fetch content from the REST
API with the ids in the event. Unknown event types are passed through to
`onAny` rather than rejected, so new Mailtea events never break your receiver.

## Verification details

Mailtea signs each delivery per Standard Webhooks: HMAC-SHA256 over
`{webhook-id}.{webhook-timestamp}.{body}` sent as `webhook-signature:
v1,<base64>`. Verification is constant-time, supports rotated (multiple)
signatures, and rejects timestamps more than 5 minutes out (configurable via
`toleranceSeconds`).

To fake deliveries in your own tests, `signWebhook` is exported:

```ts
import { signWebhook } from "mailtea-webhook-ingester";

const payload = JSON.stringify(event);
const signature = signWebhook({ secret, msgId: "test_1", timestamp: Math.floor(Date.now() / 1000), payload });
```

## License

[MIT](./LICENSE)

---

This repo is a read-only mirror synced from the Mailtea monorepo. Issues are
welcome here.
