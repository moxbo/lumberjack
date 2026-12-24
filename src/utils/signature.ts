import { logTimestampMs } from "./logTimestamp";

const LEGACY_PREFIX_LENGTH = 10 * 1024;

interface SignatureEntry {
  timestamp?: unknown;
  logger?: unknown;
  message?: unknown;
  _fullMessage?: unknown;
  _payloadRef?: unknown;
  signature?: unknown;
  source?: unknown;
}

/**
 * Source-independent key of an event: its time and complete message. Without a
 * time, an equal message is no evidence for the same event.
 */
export function eventKey(entry: {
  timestamp?: unknown;
  message?: unknown;
  _fullMessage?: unknown;
  _eventKey?: unknown;
}): number | null {
  if (typeof entry._eventKey === "number") return entry._eventKey;
  const time = String(
    logTimestampMs(entry.timestamp) ?? entry.timestamp ?? "",
  ).trim();
  if (!time) return null;
  const message = String(entry._fullMessage ?? entry.message ?? "")
    .replace(/\r\n?/g, "\n")
    .trim();
  const [high, low] = hashFields([time, message]);
  // 53 bits fit a plain number, which keeps millions of rows cheap.
  return (high >>> 0) * 2 ** 21 + (low >>> 11);
}

function legacySignatureMessage(entry: SignatureEntry): string {
  const message = String(entry._fullMessage ?? entry.message ?? "");
  return message.length > LEGACY_PREFIX_LENGTH
    ? message.slice(0, LEGACY_PREFIX_LENGTH) + `[len:${message.length}]`
    : message;
}

export function legacyEntrySignature(entry: SignatureEntry): string {
  const timestamp = entry.timestamp == null ? "" : String(entry.timestamp);
  const logger = entry.logger == null ? "" : String(entry.logger);
  const message = legacySignatureMessage(entry);
  return typeof entry.source === "string" &&
    entry.source.startsWith("elastic://")
    ? `${timestamp}|${logger}|${message}|${entry.source}`
    : `${timestamp}|${logger}|${message}`;
}

export function compactEntrySignature(entry: SignatureEntry): string {
  // Only a retained preview needs to borrow the original's identity.
  if (
    typeof entry._payloadRef === "string" &&
    typeof entry.signature === "string"
  )
    return entry.signature;
  const message = String(entry._fullMessage ?? entry.message ?? "");
  const version = message.length > LEGACY_PREFIX_LENGTH ? "v3" : "v2";
  return `${version}:${hashEntryFields(entry, message)}`;
}

/** Prefix-based v2 keys are only used to recover existing marks, never to deduplicate. */
export function legacyCompactEntrySignature(entry: SignatureEntry): string {
  return `v2:${hashEntryFields(entry, legacySignatureMessage(entry))}`;
}

function hashEntryFields(entry: SignatureEntry, message: string): string {
  const fields = [
    String(entry.timestamp ?? ""),
    String(entry.logger ?? ""),
    message,
  ];
  if (typeof entry.source === "string" && entry.source.startsWith("elastic://"))
    fields.push(entry.source);
  return hashFields(fields)
    .map((value) => (value >>> 0).toString(16).padStart(8, "0"))
    .join("");
}

function hashFields(
  fields: readonly string[],
): [number, number, number, number] {
  let h1 = 0x6a09e667;
  let h2 = 0xbb67ae85;
  let h3 = 0x3c6ef372;
  let h4 = 0xa54ff53a;

  for (const value of fields) {
    const length = value.length;
    for (let shift = 0; shift < 32; shift += 8) {
      const code = (length >>> shift) & 0xff;
      h1 = Math.imul(h1 ^ code, 0x85ebca6b);
      h2 = Math.imul(h2 ^ code, 0xc2b2ae35);
      h3 = Math.imul(h3 ^ code, 0x27d4eb2f);
      h4 = Math.imul(h4 ^ code, 0x165667b1);
    }
    for (let index = 0; index < length; index++) {
      const code = value.charCodeAt(index);
      h1 = Math.imul(h1 ^ code, 0x85ebca6b);
      h2 = Math.imul(h2 ^ code, 0xc2b2ae35);
      h3 = Math.imul(h3 ^ code, 0x27d4eb2f);
      h4 = Math.imul(h4 ^ code, 0x165667b1);
    }
  }

  h1 = Math.imul(h1 ^ (h1 >>> 16), 0x85ebca6b) ^ h2;
  h2 = Math.imul(h2 ^ (h2 >>> 13), 0xc2b2ae35) ^ h3;
  h3 = Math.imul(h3 ^ (h3 >>> 16), 0x27d4eb2f) ^ h4;
  h4 = Math.imul(h4 ^ (h4 >>> 13), 0x165667b1) ^ h1;

  return [h1, h2, h3, h4];
}
