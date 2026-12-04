import { logTimestampMs } from "./logTimestamp";
import type { ReadonlySequence } from "./readonlySequence";
import { LOG_LEVELS } from "../constants/logViewer";

interface AnalyticsEntry {
  level?: string | null;
  logger?: string | null;
  timestamp?: number | string | Date | null;
}

const BUCKET_SIZES = [
  1000, 10_000, 30_000, 60_000, 300_000, 900_000, 3_600_000, 21_600_000,
  86_400_000,
];

function bucketSize(first: number, last: number): number {
  return (
    BUCKET_SIZES.find((step) => step >= (last - first) / 40) ??
    BUCKET_SIZES[BUCKET_SIZES.length - 1]!
  );
}

function countTimestamp(
  counts: Map<number, number>,
  ms: number,
  first: number,
  size: number,
) {
  const start = first + Math.floor((ms - first) / size) * size;
  counts.set(start, (counts.get(start) ?? 0) + 1);
}

/** IDs are a repeatable snapshot. Neither pass hydrates payloads or retains row data. */
export function visibleStatistics(
  ids: ReadonlySequence<number>,
  lookup: (id: number) => AnalyticsEntry | undefined,
) {
  const levels = new Map<string, number>();
  const loggers = new Map<string, number>();
  let total = 0;
  let timed = 0;
  let first = Infinity;
  let last = -Infinity;
  // The published view is normally chronological. Verify the bounds while counting;
  // missing endpoints or a differently ordered view only require re-bucketing.
  const endpoint = (i: number) => {
    const id = ids.at(i);
    return id === undefined ? null : logTimestampMs(lookup(id)?.timestamp);
  };
  const startHint = endpoint(0);
  const endHint = endpoint(ids.length - 1);
  const step =
    startHint !== null && endHint !== null && endHint >= startHint
      ? bucketSize(startHint, endHint)
      : null;
  const counts = new Map<number, number>();
  for (const id of ids) {
    const entry = lookup(id);
    if (!entry) continue;
    total++;
    const level = entry.level?.toUpperCase() || "UNKNOWN";
    levels.set(level, (levels.get(level) ?? 0) + 1);
    if (entry.logger)
      loggers.set(entry.logger, (loggers.get(entry.logger) ?? 0) + 1);
    const ms = logTimestampMs(entry.timestamp);
    if (ms !== null) {
      first = Math.min(first, ms);
      last = Math.max(last, ms);
      timed++;
      if (
        step !== null &&
        startHint !== null &&
        endHint !== null &&
        ms >= startHint &&
        ms <= endHint
      )
        countTimestamp(counts, ms, startHint, step);
    }
  }
  const summary = {
    total,
    uniqueLoggers: loggers.size,
    errorCount: (levels.get("ERROR") ?? 0) + (levels.get("FATAL") ?? 0),
    warnCount: (levels.get("WARN") ?? 0) + (levels.get("WARNING") ?? 0),
    startMs: timed ? first : null,
    endMs: timed ? last : null,
  };
  const orderedLevels = [
    ...LOG_LEVELS.filter((level) => levels.has(level)),
    ...[...levels.keys()]
      .filter((level) => !LOG_LEVELS.some((known) => known === level))
      .sort(),
  ];
  const histogram = orderedLevels.map((level) => {
    const count = levels.get(level)!;
    return { level, count, share: count / total };
  });
  const top = Array.from(loggers, ([logger, count]) => ({ logger, count }))
    .sort((a, b) => b.count - a.count || a.logger.localeCompare(b.logger))
    .slice(0, 10);
  if (timed && (first !== startHint || last !== endHint)) {
    counts.clear();
    const size = bucketSize(first, last);
    if (last - first < size) {
      counts.set(first, timed);
    } else {
      for (const id of ids) {
        const ms = logTimestampMs(lookup(id)?.timestamp);
        if (ms !== null) countTimestamp(counts, ms, first, size);
      }
    }
  }
  const buckets = Array.from(counts, ([startMs, count]) => ({
    startMs,
    count,
  })).sort((a, b) => a.startMs - b.startMs);
  return { summary, histogram, top, buckets };
}
