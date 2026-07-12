import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { ingestWebhook, WebhookVerificationError } from "./ingest.js";
import { createPostgresStore, type EventStore } from "./store-postgres.js";

/**
 * Self-hosted ingester service: verifies each Mailtea delivery and appends it
 * to the configured event store. Plain node:http — no framework — so the Docker
 * image stays small and boot is instant.
 *
 * Responses: 200 {status: stored|duplicate}, 401 bad signature, 404 unknown
 * path, 405 non-POST, 413 oversized body, 500 storage failure (any non-2xx
 * makes Mailtea retry the delivery).
 */

// Mailtea payloads are metadata-only; 1 MB is generous headroom.
const MAX_BODY_BYTES = 1024 * 1024;

class BodyTooLargeError extends Error {}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new BodyTooLargeError("Request body exceeds 1 MB"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}

export interface CreateIngesterServerOptions {
  secret: string;
  store: EventStore;
  /** Allowed clock skew each way. Default 5 minutes. */
  toleranceSeconds?: number;
}

export function createIngesterServer(options: CreateIngesterServerOptions) {
  return createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;

    if (path === "/healthz") {
      json(res, 200, { status: "ok" });
      return;
    }
    if (path !== "/") {
      json(res, 404, { error: "Not found" });
      return;
    }
    if (req.method !== "POST") {
      json(res, 405, { error: "Method not allowed — POST Mailtea webhooks to /" });
      return;
    }

    try {
      const payload = await readBody(req);
      const event = ingestWebhook({
        secret: options.secret,
        payload,
        headers: req.headers,
        toleranceSeconds: options.toleranceSeconds
      });
      const webhookIdHeader = req.headers["webhook-id"];
      const webhookId = Array.isArray(webhookIdHeader) ? webhookIdHeader[0]! : webhookIdHeader!;
      const status = await options.store.insertEvent(event, webhookId);
      json(res, 200, { status, event_id: event.id, type: event.type });
    } catch (error) {
      if (error instanceof WebhookVerificationError) {
        json(res, 401, { error: error.message, code: error.code });
        return;
      }
      if (error instanceof BodyTooLargeError) {
        json(res, 413, { error: error.message });
        return;
      }
      console.error("event storage failed", error);
      json(res, 500, { error: "Event storage failed — Mailtea will retry" });
    }
  });
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const secret = process.env.MAILTEA_WEBHOOK_SECRET;
  const connectionString = process.env.DATABASE_URL;
  if (!secret || !connectionString) {
    console.error("Set MAILTEA_WEBHOOK_SECRET and DATABASE_URL to run the ingester");
    process.exit(1);
  }
  const store = createPostgresStore({ connectionString });
  await store.ensureSchema();
  const port = Number(process.env.PORT ?? 8790);
  createIngesterServer({ secret, store }).listen(port, () => {
    console.log(`mailtea-webhook-ingester listening on :${port}`);
  });
}
