# Changelog

All notable changes to the Mailtea webhook ingester are documented here.

## Unreleased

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
