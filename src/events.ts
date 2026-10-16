/**
 * Typed mirror of the Mailtea webhook event catalog. The source of truth is
 * `@mailtea/contracts` `webhook-events.ts` (zod schemas); these hand-written
 * types are kept mutually assignable with it by `contracts-parity.test.ts` so
 * the published package has no runtime or types dependency on that package.
 *
 * Wire format is snake_case and payloads are metadata only — never HTML/text
 * bodies. Fetch body content from the REST API using the ids carried here.
 */

export const webhookEventTypes = [
  "email.received",
  "email.sent",
  "email.delivered",
  "email.delivery_delayed",
  "email.bounced",
  "email.complained",
  "email.opened",
  "email.clicked",
  "email.failed",
  "email.suppressed",
  "contact.created",
  "contact.updated",
  "contact.deleted",
  "contact.unsubscribed",
  "contact.topic_subscribed",
  "contact.topic_unsubscribed",
  "automation.run.started",
  "automation.run.completed",
  "automation.run.failed",
  "automation.run.exited",
  "automation.step.completed"
] as const;

export type WebhookEventType = (typeof webhookEventTypes)[number];

/**
 * Pre-rename event names, kept accepted forever.
 *
 * This is an event STORE: `event_type` is plain TEXT with no CHECK constraint,
 * and rows persisted before the tag → topic rename must still parse and
 * dispatch. Nothing rewrites them. `webhookEventTypes` above stays canonical —
 * these are accepted on read, never emitted.
 */
export const legacyWebhookEventTypes = {
  "contact.tag_subscribed": "contact.topic_subscribed",
  "contact.tag_unsubscribed": "contact.topic_unsubscribed"
} as const satisfies Record<string, WebhookEventType>;

export type LegacyWebhookEventType = keyof typeof legacyWebhookEventTypes;

/** Canonical name for a stored event type, or the input when already canonical. */
export function normalizeWebhookEventType(type: string): string {
  return (legacyWebhookEventTypes as Record<string, string>)[type] ?? type;
}

export interface WebhookAttachment {
  id: string;
  filename: string;
  content_type: string;
  /** 'inline' for inline images (with `content_id` set), else 'attachment'. */
  content_disposition: string | null;
  content_id: string | null;
  size: number;
}

export interface EmailReceivedData {
  email_id: string;
  publication_id: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  reply_to: string[];
  subject: string;
  message_id: string | null;
  in_reply_to?: string | null;
  references?: string[];
  created_at: string;
  /**
   * True when the message was stored but some attachment parts could not be.
   * Optional/additive, so an older payload without it still parses; absent means
   * "no known problem". The raw message is always intact — this says the
   * extracted attachments are short of it.
   */
  attachments_incomplete?: boolean;
  /**
   * Scanning results from the receiving provider. Optional/additive: absent when
   * the source does not scan, null when it scanned and told us nothing useful.
   * Values seen in practice: PASS, FAIL, GRAY, PROCESSING_FAILED, DISABLED —
   * typed as string so a new one does not break parsing.
   */
  spam_verdict?: string | null;
  virus_verdict?: string | null;
  spf_verdict?: string | null;
  dkim_verdict?: string | null;
  dmarc_verdict?: string | null;
  /**
   * True when attachments were deliberately NOT stored — currently a virus
   * verdict. Distinct from `attachments_incomplete`, which is a storage failure:
   * this one is policy, that one is a fault.
   */
  attachments_withheld?: boolean;
  attachments: WebhookAttachment[];
}

interface TransactionalEmailBase {
  email_id: string;
  to: string;
  from: string;
  subject: string;
  /**
   * Recipients the message did not reach, and why. On EVERY transactional
   * lifecycle event, not only `email.sent` — the delivery event is the one
   * people reconcile from. `to` is the envelope actually delivered to, not the
   * recipients on the original request. Absent when nothing was dropped.
   */
  dropped_recipients?: DroppedRecipient[];
  /**
   * The Message-ID header recipients see, in angle brackets, once the provider
   * has the message; null before then (so `email.delivered` can carry null when
   * a Delivery beat the send report; read GET /v1/emails/:id). Absent on
   * payloads from older API versions.
   */
  message_id?: string | null;
}

/** A recipient the message did not reach, and why. */
export interface DroppedRecipient {
  address: string;
  field: string;
  reason: string;
}

export interface EmailSentData extends TransactionalEmailBase {
  sent_at: string;
  provider_message_id?: string | null;
}

export interface EmailDeliveredData extends TransactionalEmailBase {
  delivered_at: string;
}

export interface EmailDeliveryDelayedData extends TransactionalEmailBase {
  delayed_at: string;
  reason?: string;
}

export interface EmailFailedData extends TransactionalEmailBase {
  failed_at: string;
  reason: string;
}

export interface EmailSuppressedData extends TransactionalEmailBase {
  suppressed_at: string;
  reason: string;
}

/** Exactly one of `email_id` (transactional) or `issue_id` (issue send) is set. */
export interface EmailBouncedData {
  recipients: string[];
  bounce_type?: string;
  bounced_at: string;
  email_id?: string;
  issue_id?: string;
  publication_id?: string;
  /**
   * The Message-ID header recipients see, in angle brackets, once the provider
   * has the message; null before then. Transactional only. Absent on
   * payloads from older API versions.
   */
  message_id?: string | null;
}

/** Exactly one of `email_id` (transactional) or `issue_id` (issue send) is set. */
export interface EmailComplainedData {
  recipients: string[];
  complaint_type?: string;
  complained_at: string;
  email_id?: string;
  issue_id?: string;
  publication_id?: string;
  /**
   * The Message-ID header recipients see, in angle brackets, once the provider
   * has the message; null before then. Transactional only. Absent on
   * payloads from older API versions.
   */
  message_id?: string | null;
}

export interface EmailOpenedData {
  email_id: string;
  opened_at: string;
  user_agent?: string;
}

export interface EmailClickedData {
  email_id: string;
  clicked_at: string;
  link: string;
  user_agent?: string;
}

export interface ContactSnapshotData {
  contact_id: string;
  publication_id: string;
  email: string;
  status: "active" | "unsubscribed" | "suppressed";
  created_at: string;
  updated_at: string;
  unsubscribed_at?: string | null;
}

/** Only identifying fields — the contact row is gone post-delete. */
export interface ContactDeletedData {
  contact_id: string;
  publication_id: string;
  email: string;
}

/**
 * Shared by `contact.topic_subscribed` / `contact.topic_unsubscribed`.
 *
 * Both statuses are EFFECTIVE membership, not the presence of an override row:
 * an `opt_out` topic counts as subscribed for a contact who never touched it, so
 * a preference-centre save that re-asserts the default moved nothing and emits
 * nothing. `previous_status` is therefore always genuinely different from
 * `status` — these events fire only on real transitions, which is what makes
 * them safe to drive a downstream sync from. They are emitted in the same
 * transaction as the topic-subscription write.
 *
 * `source` names the route that made the change: a one-click List-Unsubscribe
 * is a legal signal, an automation step is your own workflow, and an API write
 * is an integration. New routes may add values over time — treat an
 * unrecognized `source` as informational, never as a reason to drop the event.
 */
export interface ContactTopicSubscriptionData {
  contact_id: string;
  publication_id: string;
  email: string;
  topic_id: string;
  /** Effective membership BEFORE the change. Always differs from `status`. */
  previous_status: "subscribed" | "unsubscribed";
  /** Effective membership AFTER the change. */
  status: "subscribed" | "unsubscribed";
  source: "preference_center" | "one_click" | "automation" | "api";
  occurred_at: string;
}

/**
 * Shared by every `automation.*` payload.
 *
 * `version` is the version number of the graph the run is PINNED to, not the
 * automation's current live version: an in-flight run keeps executing the graph
 * it started on, so naming the live version would misattribute every step a
 * run completes across an edit.
 */
export interface AutomationRunBaseData {
  run_id: string;
  automation_id: string;
  publication_id: string;
  contact_id: string | null;
  version: number | null;
  is_test: boolean;
}

export interface AutomationRunStartedData extends AutomationRunBaseData {
  started_at: string;
}

export interface AutomationRunCompletedData extends AutomationRunBaseData {
  completed_at: string;
  /** `explicit_exit` when an `exit` step ended the journey, else null. */
  exit_reason?: string | null;
  steps_completed: number;
}

export interface AutomationRunFailedData extends AutomationRunBaseData {
  failed_at: string;
  step_key: string | null;
  error: string;
}

/**
 * A run that left early rather than reaching its end — distinct from
 * `completed` because "they unsubscribed" and "they finished" are the two
 * outcomes operators most need to tell apart. `exit_reason` is why:
 * `contact_unsubscribed`, `contact_suppressed`, `contact_deleted`,
 * `automation_archived`, `automation_stopped`, …
 */
export interface AutomationRunExitedData extends AutomationRunBaseData {
  exited_at: string;
  exit_reason: string;
  step_key: string | null;
}

/**
 * Emitted for SIDE-EFFECTING steps only (send_email, topic_add, topic_remove,
 * contact_update, http_request). condition/delay/exit are resolved server-side
 * and would otherwise make this the highest-volume event in the catalog.
 */
export interface AutomationStepCompletedData extends AutomationRunBaseData {
  step_key: string;
  step_type: string;
  status: "succeeded" | "failed" | "skipped";
  completed_at: string;
}

export interface WebhookEventDataMap {
  "email.received": EmailReceivedData;
  "email.sent": EmailSentData;
  "email.delivered": EmailDeliveredData;
  "email.delivery_delayed": EmailDeliveryDelayedData;
  "email.bounced": EmailBouncedData;
  "email.complained": EmailComplainedData;
  "email.opened": EmailOpenedData;
  "email.clicked": EmailClickedData;
  "email.failed": EmailFailedData;
  "email.suppressed": EmailSuppressedData;
  "contact.created": ContactSnapshotData;
  "contact.updated": ContactSnapshotData;
  "contact.deleted": ContactDeletedData;
  "contact.unsubscribed": ContactSnapshotData;
  "contact.topic_subscribed": ContactTopicSubscriptionData;
  "contact.topic_unsubscribed": ContactTopicSubscriptionData;
  "automation.run.started": AutomationRunStartedData;
  "automation.run.completed": AutomationRunCompletedData;
  "automation.run.failed": AutomationRunFailedData;
  "automation.run.exited": AutomationRunExitedData;
  "automation.step.completed": AutomationStepCompletedData;
}

/**
 * The full signed envelope a webhook endpoint receives. Without a type
 * argument this is a discriminated union over all event types, so switching on
 * `event.type` narrows `event.data` to the matching payload.
 */
/**
 * Real mail, or a simulated test-mode send?
 *
 * Only transactional emails carry a mode; contact and automation events always
 * arrive as `live`, because no non-email object has one.
 *
 * These are the two values Mailtea emits today, and they are named so a handler
 * gets autocomplete and a typo is caught. They are NOT a closed set at runtime:
 * a value this version does not recognize is passed through verbatim rather
 * than rewritten (see `verifyAndParse`), so a newer server can add one without
 * this package misfiling its events. Branch on `mode === "test"` or compare
 * against the value you want; do not write an exhaustive switch that assumes
 * anything not `"test"` is `"live"`.
 */
export type WebhookEventMode =
  | "live"
  | "test"
  // eslint-disable-next-line @typescript-eslint/ban-types
  | (string & {});

export type WebhookEvent<T extends WebhookEventType = WebhookEventType> =
  T extends WebhookEventType
    ? {
        /** Event id, `evt_`-prefixed, stable across every endpoint the event fans out to. */
        id: string;
        type: T;
        created_at: string;
        /**
         * `live` for real mail, `test` for a message sent with a test key —
         * recorded and webhook-emitting, but never delivered.
         *
         * Non-optional here although the wire field is optional: an envelope
         * that arrives without it is normalized to `live` at the door (see
         * `verifyAndParse`), so nothing downstream has to remember the default.
         * A value this version does not recognize reaches you unchanged — see
         * `WebhookEventMode`.
         */
        mode: WebhookEventMode;
        data: WebhookEventDataMap[T];
      }
    : never;
