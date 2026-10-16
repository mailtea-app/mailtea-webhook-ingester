# Changelog

All notable changes to the Mailtea webhook ingester are documented here.

## 0.5.0 (2026-10-16)

- Added: `message_id` on the data of every transactional lifecycle event
  (`email.sent`, `email.delivered`, `email.delivery_delayed`, `email.failed`,
  `email.suppressed`) and on `email.bounced` / `email.complained` that carry
  `email_id`. It is the Message-ID header recipients see, in angle brackets, or
  `null` when the provider has not reported it yet (always `null` in test mode).
  When a Delivery notification wins the race with the send report,
  `email.delivered` carries `null`: a consumer subscribed only to it reads
  `GET /v1/emails/:id` for the id, and `email.sent` carries it once the late
  report lands. Optional, so older payloads still parse.

## 0.4.0 (2026-09-15)

- Added: `mode` on the event envelope — `"live"` for real mail, `"test"` for a
  message sent with a Mailtea test key (`mt_test_…`), which is recorded and
  webhook-emitting but never delivered. Only transactional emails carry a mode;
  contact and automation events always arrive as `"live"`.
- **An envelope with no `mode` is ingested as `"live"`**, and it will never
  become required. A delivery row written before test mode shipped and replayed
  afterwards, and a self-host running an older API, both send no `mode`.
- A mode this version does not recognize is stored **verbatim**, not folded into
  `"live"`. The column is plain text, so keeping it is lossless, and filing an
  unknown mode as live would put a row into every live-only delivery report.
  `WebhookEventMode` names the two values Mailtea emits today for autocomplete,
  so branch on `mode === "test"` rather than writing an exhaustive switch that
  assumes anything not `"test"` is `"live"`. A present-but-unusable value — an
  empty string, or a non-string — still reads as `"live"`.
- Breaking for TypeScript consumers who CONSTRUCT event literals:
  `WebhookEvent.mode` is non-optional, so a hand-written `WebhookEvent` in your
  own tests or fixtures now needs `mode: "live"`. Nothing changes for code that
  only receives events — the door fills the field in.
- Added: a `mode` column on `mailtea_webhook_events`, defaulting to `'live'`,
  with an index on `(mode, event_created_at)`. The schema adds it with `ALTER
  TABLE … ADD COLUMN IF NOT EXISTS`, because `CREATE TABLE IF NOT EXISTS` does
  nothing to a table that already exists: without it an upgraded ingester would
  boot clean and then fail on its first event. Existing rows backfill as
  `'live'`, which is what they were.
- Added: `email.received` gains `spam_verdict`, `virus_verdict`,
  `spf_verdict`, `dkim_verdict`, `dmarc_verdict` and `attachments_withheld`.
  All optional, so existing handlers and older payloads keep working. A
  `virus_verdict` of `FAIL` means the attachments were deliberately not stored
  and `attachments` is empty — distinct from `attachments_incomplete`, which
  means storing them was attempted and failed.

## 0.3.0 (2026-08-24)

- Added: `dropped_recipients` on every transactional lifecycle event
  (`email.sent`, `email.delivered`, `email.delivery_delayed`,
  `email.failed`, `email.suppressed`), naming any recipient
  the message did not reach and why, plus a `DroppedRecipient` type. The `to`
  on those events is the envelope actually delivered to, not the recipients on
  the original request — a suppressed or unusable address is filtered out
  before sending. If you reconcile deliveries from these events, read `to`
  rather than the recipients you submitted.

## 0.2.0 (2026-07-29)
- Changed: `contact.tag_subscribed` / `contact.tag_unsubscribed` are now
  `contact.topic_subscribed` / `contact.topic_unsubscribed`, and the payload
  field `tag_id` is now `topic_id`. The old names stay **accepted forever** —
  this is an event store, `event_type` is plain `TEXT` with no `CHECK`, and it
  must parse rows it already persisted. `normalizeWebhookEventType` and
  `legacyWebhookEventTypes` are exported, and a handler registered for the new
  name also fires for a stored event carrying the old one. No data migration.
- Added: the five automation lifecycle events — `automation.run.started`,
  `automation.run.completed`, `automation.run.failed`, `automation.run.exited`
  and `automation.step.completed` — with typed payloads. `automation.run.exited`
  is distinct from `completed` on purpose: it carries the `exit_reason` for a
  contact who left a journey early (unsubscribed, suppressed, archived) rather
  than reaching its end. `automation.step.completed` fires only for
  side-effecting steps.
- Added: the two per-topic subscription events — `contact.tag_subscribed` and
  `contact.tag_unsubscribed` — with a typed `ContactTagSubscriptionData`
  payload (`tag_id`, `previous_status`, `status`, `source`, `occurred_at`).
  They are the granular sibling of `contact.unsubscribed`: a reader leaving one
  topic is not leaving the publication. Both statuses are EFFECTIVE membership,
  so a tag with an `opt_out` default already counts as subscribed and
  re-asserting that default emits nothing — these fire only on real
  transitions, which is what makes them safe to drive a downstream sync from.

## 0.1.1 (2026-07-13)

- Self-contained tsconfig so the mirror repo builds standalone.

## 0.1.0 (2026-07-13)

- Initial public release: Postgres-backed webhook event-log service and zero-dependency ingestion library with signature verification.
