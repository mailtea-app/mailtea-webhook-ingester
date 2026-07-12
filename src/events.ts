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
  "contact.unsubscribed"
] as const;

export type WebhookEventType = (typeof webhookEventTypes)[number];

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
  attachments: WebhookAttachment[];
}

interface TransactionalEmailBase {
  email_id: string;
  to: string;
  from: string;
  subject: string;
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
}

/** Exactly one of `email_id` (transactional) or `issue_id` (issue send) is set. */
export interface EmailComplainedData {
  recipients: string[];
  complaint_type?: string;
  complained_at: string;
  email_id?: string;
  issue_id?: string;
  publication_id?: string;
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
}

/**
 * The full signed envelope a webhook endpoint receives. Without a type
 * argument this is a discriminated union over all event types, so switching on
 * `event.type` narrows `event.data` to the matching payload.
 */
export type WebhookEvent<T extends WebhookEventType = WebhookEventType> =
  T extends WebhookEventType
    ? {
        /** Event id, `evt_`-prefixed, stable across every endpoint the event fans out to. */
        id: string;
        type: T;
        created_at: string;
        data: WebhookEventDataMap[T];
      }
    : never;
