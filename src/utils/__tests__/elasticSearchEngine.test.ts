import { describe, expect, it, vi } from "vitest";
import {
  assertElasticPaginationProgress,
  ElasticPaginationStalledError,
  executeElasticSearch,
  relatedLogsForm,
  type ExecuteElasticSearchDeps,
} from "../elasticSearchEngine";

function createDeps(
  appendCapped: ExecuteElasticSearchDeps["appendCapped"],
): ExecuteElasticSearchDeps {
  return {
    elasticUrl: "https://es.example",
    elasticSize: 100,
    search: vi.fn().mockResolvedValue({
      ok: true,
      entries: [{ source: "elastic://logs/1", message: "one" }],
      total: 1,
      hasMore: false,
    }),
    appendCapped,
    onReplaceReset: vi.fn(),
    setHasMore: vi.fn(),
    setNextSearchAfter: vi.fn(),
    setPitSessionId: vi.fn(),
    setTotal: vi.fn(),
    resetLoaded: vi.fn(),
    addLoaded: vi.fn(),
    onError: vi.fn(),
    errorUnknownText: "unknown",
  };
}

describe("executeElasticSearch", () => {
  it("requests related entries by trace without a range, or by a time window", async () => {
    const deps = createDeps(async (batch) => batch.length);
    const source = { index: "logs-*", timestampField: "event.created" };
    await executeElasticSearch(
      relatedLogsForm({ traceId: "t1" }, source),
      "append",
      deps,
    );
    await executeElasticSearch(
      relatedLogsForm(
        { timestampMs: Date.parse("2026-01-01T00:00:10Z"), seconds: 30 },
        source,
      ),
      "append",
      deps,
    );
    const [[trace], [time]] = vi.mocked(deps.search).mock.calls as [
      [Record<string, unknown>],
      [Record<string, unknown>],
    ];
    expect(trace).toMatchObject({ ...source, traceId: "t1" });
    expect(trace.from ?? trace.to ?? trace.duration).toBeUndefined();
    expect(time).toMatchObject({
      ...source,
      from: "2025-12-31T23:59:40.000Z",
      to: "2026-01-01T00:00:40.000Z",
    });
    expect(time.traceId).toBeUndefined();
  });

  it.each([
    { mode: "relative", duration: "15m" },
    { mode: "absolute", from: "2026-01-01T10:00", to: "2026-01-01T11:00" },
  ])(
    "sends the query range and chosen time field on every page: %j",
    async (form) => {
      const deps = createDeps(async (batch) => batch.length);
      deps.search = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          entries: [{ message: "first" }],
          hasMore: true,
          nextSearchAfter: ["one"],
          pitSessionId: "pit",
        })
        .mockResolvedValueOnce({
          ok: true,
          entries: [{ message: "second" }],
          hasMore: false,
        });
      await executeElasticSearch(
        { ...form, timestampField: "event.created" },
        "append",
        deps,
      );
      const { mode, ...range } = form;
      expect(deps.search).toHaveBeenCalledTimes(2);
      for (const [options] of vi.mocked(deps.search).mock.calls) {
        expect(options).toMatchObject({
          ...range,
          timestampField: "event.created",
        });
        if (mode === "relative") expect(options.from).toBeUndefined();
        else expect(options.duration).toBeUndefined();
      }
    },
  );
  it("does not finish or count entries before persistence completes", async () => {
    let release!: (count: number) => void;
    const persisted = new Promise<number>((resolve) => {
      release = resolve;
    });
    const deps = createDeps(() => persisted);
    let completed = false;

    const execution = executeElasticSearch(
      { index: "logs", mode: "relative", duration: "15m" },
      "append",
      deps,
    ).then(() => {
      completed = true;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(completed).toBe(false);
    expect(deps.addLoaded).not.toHaveBeenCalled();

    release(1);
    await execution;

    expect(deps.addLoaded).toHaveBeenCalledWith(1);
  });

  it("propagates persistence failures without reporting entries as loaded", async () => {
    const error = new Error("storage failed");
    const deps = createDeps(() => Promise.reject(error));

    await expect(
      executeElasticSearch(
        { index: "logs", mode: "relative", duration: "15m" },
        "append",
        deps,
      ),
    ).rejects.toBe(error);
    expect(deps.addLoaded).not.toHaveBeenCalled();
  });

  it("awaits the storage reset before appending replacement results", async () => {
    let release!: () => void;
    const reset = new Promise<void>((resolve) => {
      release = resolve;
    });
    const append = vi.fn().mockResolvedValue(1);
    const deps = createDeps(append);
    deps.onReplaceReset = () => reset;
    const execution = executeElasticSearch({ index: "logs" }, "replace", deps);
    await Promise.resolve();
    expect(append).not.toHaveBeenCalled();
    release();
    await execution;
    expect(append).toHaveBeenCalledOnce();
  });

  it("never appends replacement results after a failed storage reset", async () => {
    const append = vi.fn().mockResolvedValue(1);
    const deps = createDeps(append);
    deps.onReplaceReset = async () => {
      throw new Error("clear failed");
    };
    await expect(
      executeElasticSearch({ index: "logs" }, "replace", deps),
    ).rejects.toThrow("clear failed");
    expect(append).not.toHaveBeenCalled();
    expect(deps.addLoaded).not.toHaveBeenCalled();
  });

  it("stops when Elasticsearch repeats a search_after cursor", async () => {
    expect(() =>
      assertElasticPaginationProgress(["cursor-1"], {
        ok: true,
        entries: [{ message: "duplicate page" }],
        hasMore: true,
        nextSearchAfter: ["cursor-1"],
      }),
    ).toThrow(ElasticPaginationStalledError);
  });

  it("stops when Elasticsearch reports more hits with an empty page", async () => {
    expect(() =>
      assertElasticPaginationProgress(["cursor-1"], {
        ok: true,
        entries: [],
        hasMore: true,
        nextSearchAfter: ["cursor-2"],
      }),
    ).toThrow(ElasticPaginationStalledError);
  });

  it("aborts auto-pagination instead of looping on a repeated cursor", async () => {
    const deps = createDeps(async (batch, available) =>
      Math.min(batch.length, available),
    );
    deps.elasticSize = 2;
    deps.search = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        entries: [{ message: "first" }],
        hasMore: true,
        nextSearchAfter: ["cursor-1"],
        pitSessionId: "pit-1",
      })
      .mockResolvedValueOnce({
        ok: true,
        entries: [{ message: "same page" }],
        hasMore: true,
        nextSearchAfter: ["cursor-1"],
        pitSessionId: "pit-1",
      });

    await expect(
      executeElasticSearch(
        { index: "logs", mode: "relative", duration: "15m" },
        "append",
        deps,
      ),
    ).rejects.toBeInstanceOf(ElasticPaginationStalledError);
    expect(deps.search).toHaveBeenCalledTimes(2);
  });
});
