import { verifyWebhookSignature } from "./webhook-signing.js";
import { normalizeWebhookEventType } from "./events.js";
import type { WebhookEvent, WebhookEventType } from "./events.js";

/** WHATWG `Headers` or a Node-style plain header record (`req.headers`). */
export type HeadersLike = Headers | Record<string, string | string[] | undefined>;

export type WebhookVerificationErrorCode =
  | "missing_header"
  | "invalid_signature"
  | "invalid_payload";

export class WebhookVerificationError extends Error {
  readonly code: WebhookVerificationErrorCode;

  constructor(code: WebhookVerificationErrorCode, message: string) {
    super(message);
    this.name = "WebhookVerificationError";
    this.code = code;
  }
}

function getHeader(headers: HeadersLike, name: string): string | undefined {
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name) ?? undefined;
  }
  const record = headers as Record<string, string | string[] | undefined>;
  const lower = name.toLowerCase();
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === lower) {
      const value = record[key];
      return Array.isArray(value) ? value[0] : value;
    }
  }
  return undefined;
}

export interface IngestWebhookInput {
  /** The endpoint's signing secret (`whsec_...`) from Mailtea Studio or the API. */
  secret: string;
  /** Raw request body, exactly as received — do not re-serialize parsed JSON. */
  payload: string;
  headers: HeadersLike;
  /** Allowed clock skew each way. Default 5 minutes. */
  toleranceSeconds?: number;
  /** Injectable for tests. Unix seconds. */
  now?: number;
}

/**
 * Verify a webhook delivery (Standard Webhooks signature + replay protection)
 * and parse it into a typed event. Throws `WebhookVerificationError` on any
 * failure — treat that as a 401.
 */
export function ingestWebhook(input: IngestWebhookInput): WebhookEvent {
  const msgId = getHeader(input.headers, "webhook-id");
  const timestampHeader = getHeader(input.headers, "webhook-timestamp");
  const signatureHeader = getHeader(input.headers, "webhook-signature");
  if (!msgId || !timestampHeader || !signatureHeader) {
    throw new WebhookVerificationError(
      "missing_header",
      "Missing webhook-id, webhook-timestamp, or webhook-signature header"
    );
  }

  const verified = verifyWebhookSignature({
    secret: input.secret,
    msgId,
    timestamp: Number(timestampHeader),
    payload: input.payload,
    signatureHeader,
    toleranceSeconds: input.toleranceSeconds,
    now: input.now
  });
  if (!verified) {
    throw new WebhookVerificationError(
      "invalid_signature",
      "Webhook signature verification failed (bad signature or timestamp outside tolerance)"
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(input.payload);
  } catch {
    throw new WebhookVerificationError("invalid_payload", "Webhook payload is not valid JSON");
  }
  const envelope = parsed as {
    id?: unknown;
    type?: unknown;
    created_at?: unknown;
    mode?: unknown;
    data?: unknown;
  };
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    typeof envelope.id !== "string" ||
    typeof envelope.type !== "string" ||
    typeof envelope.created_at !== "string" ||
    envelope.data === undefined
  ) {
    throw new WebhookVerificationError(
      "invalid_payload",
      "Webhook payload is not a Mailtea event envelope"
    );
  }

  // `mode` IS NOT REQUIRED, and must never become required. Two kinds of
  // envelope legitimately arrive without it and both have to keep ingesting: a
  // delivery row written before test mode shipped and replayed afterwards, and
  // a self-hosted Mailtea running an older API than this ingester. Making it
  // required would break every deployed receiver on ship day, over a feature
  // they are not using. Absent means live, which is what it has always meant —
  // the same `.default("live")` the server's own envelope schema applies.
  //
  // ONLY absent, though. An UNRECOGNIZED value passes through VERBATIM rather
  // than folding into `live`. The column is plain text, so keeping it is
  // lossless, and the server's own read path refuses an unknown mode with a 400
  // (`parseReadModeParam`) precisely so that a filter can never silently
  // misclassify. Coercing a future `sandbox` to `live` here would file a row
  // the server would not even answer for into every `WHERE mode = 'live'`
  // delivery report — the exact confusion this column exists to prevent.
  //
  // A present-but-unusable value is the one exception: a non-string, or an
  // empty string, reads as live. There is nothing to preserve, and the server
  // treats an empty `mode` as absent too.
  //
  // Normalized here rather than at each read site, so one door does it once and
  // `WebhookEvent.mode` can be non-optional for every consumer downstream.
  const rawMode = envelope.mode;
  const mode =
    typeof rawMode === "string" && rawMode !== "" ? rawMode : "live";

  // Unknown event types pass through rather than throw: the signature already
  // proves origin, and a new event type must not break an old receiver.
  return { ...(parsed as object), mode } as WebhookEvent;
}

type AnyHandler = (event: WebhookEvent) => void | Promise<void>;

export interface CreateIngesterOptions {
  /** The endpoint's signing secret (`whsec_...`). */
  secret: string;
  /** Allowed clock skew each way. Default 5 minutes. */
  toleranceSeconds?: number;
}

export interface MailteaIngester {
  /** Register a handler for one event type. Chainable. */
  on<T extends WebhookEventType>(
    type: T,
    handler: (event: WebhookEvent<T>) => void | Promise<void>
  ): MailteaIngester;
  /** Register a handler for every event (runs after type-specific handlers). Chainable. */
  onAny(handler: AnyHandler): MailteaIngester;
  /**
   * Verify a delivery and dispatch it to registered handlers. Throws
   * `WebhookVerificationError` (→ respond 401) or whatever a handler throws
   * (→ respond 5xx so Mailtea retries).
   */
  ingest(input: { payload: string; headers: HeadersLike }): Promise<WebhookEvent>;
  /**
   * Fetch-API request handler (Next.js route handlers, Hono, Bun, Deno,
   * Cloudflare Workers): 204 on success, 401 on verification failure, 405 on
   * non-POST, 500 when a handler throws (Mailtea retries non-2xx).
   */
  fetchHandler(request: Request): Promise<Response>;
}

export function createIngester(options: CreateIngesterOptions): MailteaIngester {
  const handlers = new Map<WebhookEventType, AnyHandler[]>();
  const anyHandlers: AnyHandler[] = [];

  const ingester: MailteaIngester = {
    on(type, handler) {
      const list = handlers.get(type) ?? [];
      list.push(handler as AnyHandler);
      handlers.set(type, list);
      return ingester;
    },

    onAny(handler) {
      anyHandlers.push(handler);
      return ingester;
    },

    async ingest(input) {
      const event = ingestWebhook({
        secret: options.secret,
        toleranceSeconds: options.toleranceSeconds,
        payload: input.payload,
        headers: input.headers
      });
      // A handler registered for `contact.topic_subscribed` must also fire for
      // a payload that arrived (or was replayed from the store) under the
      // pre-rename `contact.tag_subscribed` name. Canonicalize on dispatch;
      // `event.type` itself is left exactly as received, because this is an
      // event store and the stored row is the record of what was sent.
      const dispatchType = normalizeWebhookEventType(event.type) as WebhookEventType;
      for (const handler of handlers.get(dispatchType) ?? []) {
        await handler(event);
      }
      for (const handler of anyHandlers) {
        await handler(event);
      }
      return event;
    },

    async fetchHandler(request) {
      if (request.method !== "POST") {
        return new Response(null, { status: 405 });
      }
      const payload = await request.text();
      try {
        await ingester.ingest({ payload, headers: request.headers });
      } catch (error) {
        if (error instanceof WebhookVerificationError) {
          return new Response(error.message, { status: 401 });
        }
        return new Response(null, { status: 500 });
      }
      return new Response(null, { status: 204 });
    }
  };

  return ingester;
}
