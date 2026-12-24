import type { PagedEntryMetadata } from "../hooks/useEntryManagement";
import { isElasticSource } from "./entryUtils";
import type { MetadataSnapshot } from "./metadataSnapshot";

interface EventContext {
  logger?: unknown;
  thread?: unknown;
  traceId?: unknown;
}

interface EventEntry extends EventContext {
  source?: unknown;
  mdc?: Record<string, unknown> | null;
  _payloadMdcTruncated?: unknown;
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

/** Count equal fields. Formats omit fields, so only two known values conflict (-1). */
function similarity(a: EventContext, b: EventContext): number {
  let equal = 0;
  for (const field of ["logger", "thread", "traceId"] as const) {
    const left = String(a[field] ?? "").trim();
    const right = String(b[field] ?? "").trim();
    if (!left || !right) continue;
    if (left !== right) return -1;
    equal++;
  }
  return equal;
}

/**
 * Pairs Elasticsearch hits one-to-one with equal events from other sources, in
 * whichever order they arrive. A row stands for at most one skipped entry, so
 * repeated events keep their count.
 */
export class CrossSourceIndex {
  /** Unpaired rows by event key; built once both kinds of sources meet. */
  private rows: Map<number, PagedEntryMetadata | PagedEntryMetadata[]> | null =
    null;

  add(rows: Iterable<PagedEntryMetadata>): void {
    if (!this.rows) return;
    for (const row of rows) {
      if (row.eventKey == null) continue;
      const known = this.rows.get(row.eventKey);
      if (!known) this.rows.set(row.eventKey, row);
      else if (Array.isArray(known)) known.push(row);
      else this.rows.set(row.eventKey, [known, row]);
    }
  }

  /** Claim the row that already shows this event, if there is one. */
  take(
    entry: EventEntry,
    eventKey: number | null,
    snapshot: MetadataSnapshot,
  ): PagedEntryMetadata | undefined {
    const elastic = isElasticSource(entry);
    const counterparts = elastic
      ? snapshot.length - snapshot.elasticCount
      : snapshot.elasticCount;
    if (eventKey === null || counterparts === 0) return undefined;
    if (!this.rows) {
      this.rows = new Map();
      this.add(snapshot);
    }

    const known = this.rows.get(eventKey);
    if (!known) return undefined;
    const context = contextOf(entry);
    const candidates = Array.isArray(known) ? known : [known];
    let best = -1;
    let bestIndex = -1;
    for (let index = 0; index < candidates.length; index++) {
      const row = candidates[index]!;
      if (isElasticSource(row) === elastic) continue;
      const score = similarity(row, context);
      if (score > best) {
        best = score;
        bestIndex = index;
      }
    }
    if (bestIndex < 0) return undefined;
    const [row] = Array.isArray(known) ? known.splice(bestIndex, 1) : [known];
    if (!Array.isArray(known) || known.length === 0) this.rows.delete(eventKey);
    return row;
  }

  clear(): void {
    this.rows = null;
  }
}
