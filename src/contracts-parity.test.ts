import test from "node:test";
import assert from "node:assert/strict";
import { signWebhook, verifyWebhookSignature } from "./webhook-signing.js";
import {
  signWebhook as contractsSignWebhook,
  verifyWebhookSignature as contractsVerifyWebhookSignature,
  webhookEventTypes as contractsWebhookEventTypes
} from "@mailtea/contracts";
import type {
  WebhookEventData as ContractsWebhookEventData,
  WebhookEventType as ContractsWebhookEventType
} from "@mailtea/contracts";
import { webhookEventTypes } from "./events.js";
import type { WebhookEventDataMap, WebhookEventType } from "./events.js";

// The ingester ships self-contained copies of the contracts signing helpers and
// hand-written event types (no runtime dependency on @mailtea/contracts). These
// guards catch drift: signing is cross-checked byte-for-byte, the event catalog
// is compared as data, and the envelope types must stay mutually assignable.
// `@mailtea/contracts` is a devDependency only — it never ships with the package.

const SECRET = "whsec_dGVzdC1zaWduaW5nLWtleS0zMi1ieXRlcy1sb25n";
const MSG_ID = "whdel_0123456789abcdef";
const TIMESTAMP = 1_700_000_000;
const PAYLOAD = '{"id":"evt_abc","type":"email.sent","data":{}}';

test("signing copy matches @mailtea/contracts byte-for-byte (both directions)", () => {
  const input = { secret: SECRET, msgId: MSG_ID, timestamp: TIMESTAMP, payload: PAYLOAD };
  const localHeader = signWebhook(input);
  const contractsHeader = contractsSignWebhook(input);
  assert.equal(localHeader, contractsHeader);

  assert.equal(
    contractsVerifyWebhookSignature({ ...input, signatureHeader: localHeader, now: TIMESTAMP }),
    true
  );
  assert.equal(
    verifyWebhookSignature({ ...input, signatureHeader: contractsHeader, now: TIMESTAMP }),
    true
  );
});

test("event type catalog matches @mailtea/contracts", () => {
  assert.deepEqual([...webhookEventTypes], [...contractsWebhookEventTypes]);
});

// Compile-time drift guards: every event's data type must be mutually
// assignable with the zod-inferred contracts type. (The contracts envelope
// itself types `data` as `any`, so parity is checked per event instead.)
type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type DataParity = {
  [T in WebhookEventType]: MutuallyAssignable<ContractsWebhookEventData<T>, WebhookEventDataMap[T]>;
};
// Fails to compile — naming the drifted event type — when any entry is false.
const _dataParityOk: { [T in WebhookEventType]: true } = null as unknown as DataParity;
const _typeToContracts: ContractsWebhookEventType = null as unknown as WebhookEventType;
const _typeFromContracts: WebhookEventType = null as unknown as ContractsWebhookEventType;
void _dataParityOk;
void _typeToContracts;
void _typeFromContracts;
