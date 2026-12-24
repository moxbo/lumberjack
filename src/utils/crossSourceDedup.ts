import type { PagedEntryMetadata } from "../hooks/useEntryManagement";
import { logTimestampMs } from "./logTimestamp";
import type { ReadonlySequence } from "./readonlySequence";
import { messageIdentity } from "./signature";

const PAYLOAD_PAGE_SIZE = 256;

interface EventEntry {
  timestamp?: unknown;
  logger?: unknown;
  thread?: unknown;
  traceId?: unknown;
  mdc?: Record<string, unknown> | null;
  message?: unknown;
  _fullMessage?: unknown;
  _messageHash?: unknown;
  _payloadMdcTruncated?: unknown;
}

interface EventContext {
  logger?: unknown;
  thread?: unknown;
  traceId?: unknown;
}

function timeKey(timestamp: unknown): string {
  const ms = logTimestampMs(timestamp);
  return ms === null ? `raw:${String(timestamp ?? "")}` : String(ms);
}

function eventKey(entry: EventEntry): string {
  return `${timeKey(entry.timestamp)}\0${messageIdentity(entry)}`;
}

function contextOf(entry: EventEntry): EventContext {
  return {
    logger: entry.logger,
    thread: entry.thread,
    // A clipped context may only hold a prefix of the ID.
    traceId: entry._payloadMdcTruncated
      ? undefined
      : (entry.mdc?.TraceID ?? entry.traceId),
  };
}

/** Formats omit different fields, so only two known, different values conflict. */
function isCompatible(a: EventContext, b: EventContext): boolean {
  return (["logger", "thread", "traceId"] as const).every((field) => {
    const left = String(a[field] ?? "").trim();
    const right = String(b[field] ?? "").trim();
    return !left || !right || left === right;
  });
}

/** Snapshots sort by time; entries without a valid time come last. */
function firstRowAt(
  rows: ReadonlySequence<PagedEntryMetadata>,
  ms: number,
): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((logTimestampMs(rows.at(middle)?.timestamp) ?? Infinity) < ms)
      low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Drop entries whose event is already present, whichever source it came from. */
export async function withoutKnownEvents<T extends EventEntry>(
  incoming: readonly T[],
  rows: ReadonlySequence<PagedEntryMetadata>,
  getPayloads: (ids: readonly number[]) => Promise<ReadonlyMap<number, object>>,
): Promise<T[]> {
  const known = new Map<string, EventContext[]>();
  const remember = (key: string, context: EventContext) => {
    const contexts = known.get(key);
    if (contexts) contexts.push(context);
    else known.set(key, [context]);
  };

  const candidates: PagedEntryMetadata[] = [];
  const times = new Map(
    incoming.map((entry) => [timeKey(entry.timestamp), entry.timestamp]),
  );
  for (const [key, timestamp] of times) {
    const ms = logTimestampMs(timestamp) ?? Infinity;
    for (let index = firstRowAt(rows, ms); index < rows.length; index++) {
      const row = rows.at(index)!;
      if ((logTimestampMs(row.timestamp) ?? Infinity) !== ms) break;
      if (timeKey(row.timestamp) === key) candidates.push(row);
    }
  }
  for (let start = 0; start < candidates.length; start += PAYLOAD_PAGE_SIZE) {
    const page = candidates.slice(start, start + PAYLOAD_PAGE_SIZE);
    const payloads = await getPayloads(page.map((row) => row._id));
    for (const row of page) {
      const payload = payloads.get(row._id);
      if (payload)
        remember(`${timeKey(row.timestamp)}\0${messageIdentity(payload)}`, row);
    }
  }

  return incoming.filter((entry) => {
    const key = eventKey(entry);
    const context = contextOf(entry);
    if (known.get(key)?.some((other) => isCompatible(other, context)))
      return false;
    remember(key, context);
    return true;
  });
}
