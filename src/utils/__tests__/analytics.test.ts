import { describe, expect, it, vi } from "vitest";
import { visibleStatistics } from "../analytics";
import { fmtTimestamp } from "../format";

describe("visible log statistics", () => {
  const start = Date.UTC(2026, 0, 1);
  it("uses only the selected IDs and preserves histogram order, ties and span across late entries", () => {
    const metadata = new Map([
      [20, { level: "ERROR", logger: "z", timestamp: String(start + 40_000) }],
      [7, { level: "fatal", logger: "a", timestamp: new Date(start) }],
      [12, { level: "warning", logger: "z", timestamp: "invalid" }],
      [3, { level: "WARN", logger: "a", timestamp: start + 40_000 }],
      [99, { level: "", logger: "", timestamp: null }],
      [15, { level: "DEBUG", logger: "hidden", timestamp: start - 99_000 }],
    ]);
    const lookup = vi.fn((id: number) => metadata.get(id));
    const stats = visibleStatistics([20, 7, 12, 3, 99, 404], lookup);
    expect(lookup.mock.calls.flat()).not.toContain(15);
    expect(stats.summary).toEqual({
      total: 5,
      uniqueLoggers: 2,
      errorCount: 2,
      warnCount: 2,
      startMs: start,
      endMs: start + 40_000,
    });
    expect(stats.histogram.map((row) => row.level)).toEqual([
      "WARN",
      "ERROR",
      "FATAL",
      "UNKNOWN",
      "WARNING",
    ]);
    expect(
      stats.histogram.every((row) => row.count === 1 && row.share === 0.2),
    ).toBe(true);
    expect(stats.top).toEqual([
      { logger: "a", count: 2 },
      { logger: "z", count: 2 },
    ]);
    expect(stats.buckets).toEqual([
      { startMs: start, count: 1 },
      { startMs: start + 40_000, count: 2 },
    ]);
  });

  it("counts entries without inventing timestamps, including for an empty view", () => {
    const timestamps = [null, "", "not a timestamp", NaN, new Date(NaN)];
    for (const ids of [[], timestamps.map((_, i) => i)]) {
      const { summary, buckets } = visibleStatistics(ids, (id) => ({
        timestamp: timestamps[id],
      }));
      expect(summary).toMatchObject({
        total: ids.length,
        startMs: null,
        endMs: null,
        uniqueLoggers: 0,
      });
      expect(buckets).toEqual([]);
    }
  });

  it("keeps the top ten loggers and shares adding up to one", () => {
    const ids = Array.from({ length: 12 }, (_, id) => id);
    const result = visibleStatistics([...ids, 11], (id) => ({
      logger: `s${id}`,
      level: id % 2 ? "info" : "INFO",
      timestamp: 0,
    }));
    expect(result.top).toHaveLength(10);
    expect(result.top[0]).toEqual({ logger: "s11", count: 2 });
    expect(result.histogram).toEqual([{ level: "INFO", count: 13, share: 1 }]);
    expect(result.buckets).toEqual([{ startMs: 0, count: 13 }]);
    expect(fmtTimestamp(0)).toBe(fmtTimestamp(new Date(0)));
    expect(fmtTimestamp("0")).toBe(fmtTimestamp(0));
    expect(fmtTimestamp(String(start))).toBe(fmtTimestamp(start));
  });
});
