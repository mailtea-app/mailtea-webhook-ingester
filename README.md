# Mailtea Webhook Ingester

A self-hosted webhook ingester for [Mailtea](https://mailtea.app) that verifies
and stores email and contact events in your own database — an append-only,
idempotent event log you can query however you like. Deploy it as a tiny
service (Docker, Railway, Render, any Node host), or use it as a
zero-dependency TypeScript library inside your own app.

## Features

- Receives and verifies Mailtea webhooks ([Standard Webhooks](https://www.standardwebhooks.com) signatures, replay protection)
- Stores every event in your database (append-only log, full payload as JSONB)
- Idempotent — duplicate and retried deliveries are safely ignored
- Supports all Mailtea event types: email lifecycle, engagement, inbound, and contacts
- Type-safe, with a discriminated-union event model
- No framework — plain `node:http`, boots instantly

## Supported databases

| Connector | Config | Best for |
|-----------|--------|----------|
| PostgreSQL | `DATABASE_URL` | Supabase, Neon, Railway, Render, RDS, self-hosted |

More connectors are additive — implement the small `EventStore` interface
(`ensureSchema` / `insertEvent` / `close`) and pass it to `createIngesterServer`.

## Quick start

```bash
git clone https://github.com/mailtea-app/mailtea-webhook-ingester
cd mailtea-webhook-ingester
docker build -t mailtea-webhook-ingester .
docker run -p 8790:8790 \
  -e MAILTEA_WEBHOOK_SECRET=whsec_... \
  -e DATABASE_URL=postgres://user:pass@host:5432/db \
  mailtea-webhook-ingester
```

Or without Docker: `npm install && npm run build && node dist/server.js` (Node 18+),
with the same environment variables (see `.env.example`).

The server auto-creates the `mailtea_webhook_events` table on boot. If your
database user lacks DDL privileges, run [`schemas/postgresql.sql`](./schemas/postgresql.sql)
manually first.

## Configuring the Mailtea webhook

1. In Mailtea Studio, go to **Settings → Webhooks** (or `POST /v1/webhooks`)
   and add an endpoint pointing at your deployed ingester's root URL, e.g.
   `https://ingester.yourdomain.com/`.
2. Copy the signing secret (`whsec_...`) into `MAILTEA_WEBHOOK_SECRET`.
3. Send yourself a test email — the event rows appear within seconds.

Endpoints: `POST /` ingests events; `GET /healthz` is the health check.
Responses: `200` stored or duplicate, `401` bad signature, `500` storage
failure (Mailtea retries any non-2xx).

## Supported event types

| Type | Payload highlights |
| --- | --- |
| `email.received` | Inbound email metadata: `from`, `to`, `subject`, `attachments` |
| `email.sent` / `email.delivered` / `email.delivery_delayed` / `email.failed` / `email.suppressed` | Transactional lifecycle for one recipient |
| `email.bounced` / `email.complained` | `recipients` + exactly one of `email_id` (transactional) or `issue_id` (newsletter send) |
| `email.opened` / `email.clicked` | Engagement, `email.clicked` carries the `link` |
| `contact.created` / `contact.updated` / `contact.unsubscribed` | Full contact snapshot |
| `contact.deleted` | Identifying fields only |

Payloads are metadata only — no HTML/text bodies. Fetch content from the REST
API with the ids in the event. Unknown event types are stored rather than
rejected, so new Mailtea events never break your ingester.

Every event also carries `mode` on the envelope — `live` for real mail, `test`
for a message sent with a Mailtea test key (`mt_test_…`), which is recorded and
webhook-emitting but never delivered. Only transactional emails have a mode;
contact and automation events always arrive as `live`. **An envelope with no
`mode` is ingested as `live`**, so a replayed historical delivery and a
self-host on an older API both keep working. It is stored in its own `mode`
column, indexed with `event_created_at`.

## Example queries

```sql
-- Bounce activity in the last 7 days
SELECT event_created_at, data->'recipients' AS recipients, data->>'bounce_type' AS bounce_type
FROM mailtea_webhook_events
WHERE event_type = 'email.bounced' AND received_at > NOW() - INTERVAL '7 days';

-- Full delivery timeline for one email
SELECT event_type, event_created_at
FROM mailtea_webhook_events
WHERE email_id = 'em_123'
ORDER BY event_created_at;

-- Real mail only, keeping test-mode traffic out of a delivery report
SELECT event_type, COUNT(*)
FROM mailtea_webhook_events
WHERE mode = 'live' AND event_created_at > NOW() - INTERVAL '30 days'
GROUP BY event_type;
```

## Use as a library

The verification and routing core ships on npm with zero dependencies and runs
in Node.js 18+, Bun, Deno, and edge runtimes:

```bash
npm install mailtea-webhook-ingester
```

```ts
import { createIngester } from "mailtea-webhook-ingester";

const ingester = createIngester({ secret: process.env.MAILTEA_WEBHOOK_SECRET! })
  .on("email.bounced", async ({ data }) => {
    await crm.flagBounce(data.recipients);
  })
  .onAny((event) => console.log(event.type, event.id));

// Next.js / Hono / Bun / Deno / Cloudflare Workers:
export const POST = ingester.fetchHandler;
```

For Express, pass the **raw** body (verification fails on re-serialized JSON):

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

Lower-level pieces are exported too: `ingestWebhook` (verify + parse one
delivery), `verifyWebhookSignature`, and `signWebhook` (fake deliveries in your
own tests). The storage server is available as
`mailtea-webhook-ingester/server` (requires `pg`).

## Verification details

Mailtea signs each delivery per Standard Webhooks: HMAC-SHA256 over
`{webhook-id}.{webhook-timestamp}.{body}` sent as `webhook-signature:
v1,<base64>`. Verification is constant-time, supports rotated (multiple)
signatures, and rejects timestamps more than 5 minutes out (configurable via
`toleranceSeconds`).

## License

[MIT](./LICENSE)

