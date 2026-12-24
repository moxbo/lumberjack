/* eslint-disable @typescript-eslint/unbound-method -- Repository methods are mocked and inspected, not invoked unbound. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getMetadataPublishDelay,
  useEntryManagement,
} from "../useEntryManagement";
import { pagedLogRepository } from "../../store/paged/session";
import { IPC_BATCH_SIZE } from "../../constants";
import type { IngestionLimits } from "../ingestionBudget";
import type { LogEntry } from "../../types/ipc";
import { compactEntrySignature } from "../../utils/signature";
import {
  DEFAULT_LIVE_ENTRY_LIMIT,
  LiveIngestionLimitError,
} from "../../utils/liveIngestionLimit";

const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  cleanup: undefined as (() => void) | undefined,
}));

// Exercise the actual asynchronous ingestion hook without a DOM test dependency.
vi.mock("preact/hooks", () => ({
  useRef: <T>(initial: T) => {
    const index = hooks.cursor++;
    return (hooks.slots[index] ??= { current: initial }) as { current: T };
  },
  useState: <T>(initial: T | (() => T)) => {
    const index = hooks.cursor++;
    if (!(index in hooks.slots)) {
      hooks.slots[index] =
        typeof initial === "function" ? (initial as () => T)() : initial;
    }
    return [
      hooks.slots[index],
      (next: T | ((previous: T) => T)) => {
        hooks.slots[index] =
          typeof next === "function"
            ? (next as (previous: T) => T)(hooks.slots[index] as T)
            : next;
      },
    ];
  },
  useCallback: <T>(callback: T) => callback,
  useMemo: <T>(compute: () => T) => compute(),
  useEffect: (effect: () => () => void) => {
    const index = hooks.cursor++;
    if (!(index in hooks.slots)) {
      hooks.slots[index] = true;
      hooks.cleanup = effect();
    }
  },
}));
vi.mock("../../store/paged/session", async () => {
  const { InMemoryLogRepository } =
    await import("../../store/paged/InMemoryLogRepository");
  const repository = new InMemoryLogRepository();
  return {
    pagedLogRepository: {
      databaseName: "test-paged",
      isAvailable: vi.fn(() => true),
      clear: vi.fn(() => repository.clear()),
      destroy: vi.fn(() => repository.destroy()),
      putMany: vi.fn(repository.putMany.bind(repository)),
      sealMessageSearchTail: vi.fn(async () => {}),
      findExistingSignatures: vi.fn(
        repository.findExistingSignatures.bind(repository),
      ),
      getPayloads: vi.fn(repository.getPayloads.bind(repository)),
      registerPayloadReferences: vi.fn(),
    },
    startPagedSessionLifecycle: () => () => undefined,
  };
});
vi.mock("../../store/loggingStore", () => ({
  LoggingStore: { addEvents: vi.fn(), reset: vi.fn() },
}));
vi.mock("../../renderer/LogRow", () => ({ clearHighlightCache: vi.fn() }));
vi.mock("../../utils/logger", () => ({
  default: { warn: vi.fn(), error: vi.fn() },
}));

function render(
  ingestionLimits?: Partial<IngestionLimits>,
  liveEntryLimit = DEFAULT_LIVE_ENTRY_LIMIT,
  marksMap: Record<string, string> = {},
  onRestoreMarks: (marks: Record<string, string>) => void = vi.fn(),
) {
  hooks.cursor = 0;
  return useEntryManagement({
    marksMap,
    ingestionLimits,
    liveEntryLimit,
    onRestoreMarks,
  });
}

function input(timestamp: number, message = `message-${timestamp}`): LogEntry {
  return { timestamp, message, source: "test.log" };
}

beforeEach(() => {
  hooks.slots = [];
  hooks.cursor = 0;
  hooks.cleanup = undefined;
  vi.mocked(pagedLogRepository.isAvailable).mockReturnValue(true);
  vi.useFakeTimers();
});

afterEach(() => {
  hooks.cleanup?.();
  vi.unstubAllGlobals();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("cross-source deduplication", () => {
  const event = {
    timestamp: "2026-01-01T10:00:00.123Z",
    logger: "app",
    message: "paid",
    mdc: { TraceID: "t1" },
  };
  const from = (source: string, changes: Partial<LogEntry> = {}): LogEntry => ({
    ...event,
    source,
    ...changes,
  });
  const elastic = (id: string, changes?: Partial<LogEntry>) =>
    from(`elastic://logs/${id}`, changes);
  const sameEvent = {
    timestamp: String(Date.parse(event.timestamp)),
    message: "paid\r\n",
    logger: null,
  };

  it.each(["app.log", "https://host/logs", "tcp:1"])(
    "pairs Elasticsearch hits with entries from %s in either order",
    async (source) => {
      const hook = render();
      const other = from(source, sameEvent);
      await hook.appendEntriesAsync([input(1), other]);
      await expect(hook.appendEntriesAsync([elastic("1")])).resolves.toBe(0);

      await hook.clearEntries();
      await hook.appendEntriesAsync([input(1), elastic("1")]);
      await expect(hook.appendEntriesAsync([other])).resolves.toBe(0);
    },
  );

  it("lets a row stand for one entry only and recognizes that entry again", async () => {
    const hook = render();
    await hook.appendEntriesAsync([from("a.log")]);
    const hits = [elastic("1"), elastic("2")];
    await expect(hook.appendEntriesAsync(hits)).resolves.toBe(1);
    await expect(hook.appendEntriesAsync(hits)).resolves.toBe(0);
    // The remaining hit covers one more server, but not a third one.
    const servers = [from("b.log"), from("c.log")];
    await expect(hook.appendEntriesAsync(servers)).resolves.toBe(1);
    await expect(hook.appendEntriesAsync(servers)).resolves.toBe(0);

    await hook.clearEntries();
    await expect(hook.appendEntriesAsync([hits[0]!])).resolves.toBe(1);
  });

  it("keeps different events and equal lines of different files", async () => {
    const hook = render();
    await hook.appendEntriesAsync([from("a.log"), from("b.log")]);
    await expect(
      hook.appendEntriesAsync([
        elastic("1", { message: "refunded" }),
        elastic("2", { mdc: { TraceID: "t2" } }),
        elastic("3", { timestamp: "2026-01-01T10:00:00.124Z" }),
        elastic("4", { logger: "other" }),
      ]),
    ).resolves.toBe(4);
    await expect(hook.appendEntriesAsync([from("c.log")])).resolves.toBe(1);
  });

  it("prefers the counterpart sharing more known fields", async () => {
    const hook = render();
    await hook.appendEntriesAsync([
      from("a.log", { logger: null }),
      from("b.log"),
    ]);
    await expect(
      hook.appendEntriesAsync([
        elastic("1"),
        elastic("2", { logger: "other" }),
      ]),
    ).resolves.toBe(0);
  });

  it("never pairs entries without a time", async () => {
    const hook = render();
    await hook.appendEntriesAsync([from("a.log", { timestamp: null })]);
    await expect(
      hook.appendEntriesAsync([elastic("1", { timestamp: null })]),
    ).resolves.toBe(1);
  });

  it("compares complete messages, not retained previews", async () => {
    const hook = render();
    const retained = (key: number) => ({
      message: "preview",
      _payloadRef: `ref-${key}`,
      _eventKey: key,
    });
    await hook.appendEntriesAsync([from("app.log", retained(1))]);
    await expect(
      hook.appendEntriesAsync([
        elastic("1", retained(1)),
        elastic("2", retained(2)),
      ]),
    ).resolves.toBe(1);
  });

  it("moves the mark of a skipped entry to the row that stays", async () => {
    const onRestoreMarks = vi.fn();
    const hook = render(undefined, undefined, {}, onRestoreMarks);
    await hook.appendEntriesAsync([elastic("1")]);
    await hook.appendEntriesAsync([from("export.json", { _mark: "#f00" })]);
    expect(onRestoreMarks).toHaveBeenCalledWith({
      [compactEntrySignature(elastic("1"))]: "#f00",
    });
  });
});

describe("getMetadataPublishDelay", () => {
  it("does not finalize a stale import or pause its replacement dataset", async () => {
    const hook = render();
    const generation = hook.getDataGeneration();
    await hook.appendEntriesAsync([input(1)], { deferPartialSearchPage: true });
    expect(pagedLogRepository.putMany).toHaveBeenCalledWith(expect.any(Array), {
      deferPartialSearchPage: true,
    });
    await hook.clearEntries();
    await expect(hook.finishStreamedImport(generation)).rejects.toThrow(
      "dataset changed",
    );
    expect(pagedLogRepository.sealMessageSearchTail).not.toHaveBeenCalled();
    expect(render().storageError).toBeNull();
  });

  it("pauses ingestion if the final search page fails, leaving acknowledged rows readable", async () => {
    const hook = render();
    await hook.appendEntriesAsync([input(1)]);
    vi.mocked(pagedLogRepository.sealMessageSearchTail).mockRejectedValueOnce(
      new Error("seal failed"),
    );
    await expect(
      hook.finishStreamedImport(hook.getDataGeneration()),
    ).rejects.toThrow("seal failed");
    await expect(hook.appendEntriesAsync([input(2)])).rejects.toThrow(
      "Ingestion is paused",
    );
    expect((await hook.repository.getPayloads([1])).size).toBe(1);
  });

  it("waits for an in-flight seal on clear and does not acknowledge the old import", async () => {
    const hook = render();
    await hook.appendEntriesAsync([input(1)], { deferPartialSearchPage: true });
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    vi.mocked(pagedLogRepository.sealMessageSearchTail).mockImplementationOnce(
      () => {
        started();
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    );
    const finish = hook.finishStreamedImport(hook.getDataGeneration());
    await entered;
    const clear = hook.clearEntries();
    expect(render().clearPhase).toBe("waiting");
    release();
    await expect(finish).rejects.toThrow("dataset changed");
    await clear;
    expect(render().storageError).toBeNull();
    expect(render().entries.length).toBe(0);
  });
  it("drops pending hidden metadata publication when the dataset is cleared", async () => {
    const document = Object.assign(new EventTarget(), { hidden: true });
    vi.stubGlobal("document", document);
    const hook = render();
    await hook.appendEntriesAsync([input(1)], { live: true });
    await hook.clearEntries();
    await vi.advanceTimersByTimeAsync(1000);
    expect(render().entries.length).toBe(0);
    await hook.appendEntriesAsync([input(2)], { live: true });
    document.hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(render().entries.length).toBe(1);
    expect(render().entries.at(0)?.timestamp).toBe(2);
  });
  it("persists and acknowledges hidden intake without waiting for UI publication, including the live cap", async () => {
    const document = Object.assign(new EventTarget(), { hidden: true });
    vi.stubGlobal("document", document);
    const hook = render(undefined, 4);
    await expect(
      hook.appendEntriesAsync([input(2), input(3)], { live: true }),
    ).resolves.toBe(2);
    await expect(
      hook.appendEntriesAsync([input(1)], { live: true }),
    ).resolves.toBe(1);
    expect(render(undefined, 4).entries.length).toBe(0);
    expect((await hook.repository.getPayloads([1, 2, 3])).size).toBe(3);
    document.hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect([...render(undefined, 4).entries.ids]).toEqual([3, 1, 2]);
    document.hidden = true;
    await expect(
      hook.appendEntriesAsync([input(4)], { live: true }),
    ).resolves.toBe(1);
    expect(render(undefined, 4).liveLimitReached).toBe(true);
    expect(render(undefined, 4).entries.length).toBe(4);
  });
  it("reduces render frequency as the dataset grows", () => {
    expect(getMetadataPublishDelay(99_999)).toBe(50);
    expect(getMetadataPublishDelay(100_000)).toBe(100);
    expect(getMetadataPublishDelay(499_999)).toBe(100);
    expect(getMetadataPublishDelay(500_000)).toBe(250);
  });

  describe("live intake limit", () => {
    it("pauses exactly at the limit without poisoning storage or deleting rows", async () => {
      const hook = render(undefined, 3);
      await expect(
        hook.appendEntriesAsync([input(1), input(2), input(3)], { live: true }),
      ).resolves.toBe(3);
      expect(render(undefined, 3).liveLimitReached).toBe(true);
      expect(render(undefined, 3).liveEntryCount).toBe(3);
      const previous = render(undefined, 3).entries;
      await expect(
        hook.appendEntriesAsync([input(4)], { live: true }),
      ).rejects.toBeInstanceOf(LiveIngestionLimitError);
      expect(render(undefined, 3).storageError).toBeNull();
      expect(render(undefined, 3).entries).toBe(previous);
      expect(pagedLogRepository.putMany).toHaveBeenCalledTimes(1);
    });

    it("persists only the available prefix and reports how many live rows were stored", async () => {
      const hook = render(undefined, 3);
      const append = hook.appendEntriesAsync(
        [input(1), input(2), input(3), input(4), input(5)],
        { live: true },
      );
      await expect(append).rejects.toMatchObject({
        name: "LiveIngestionLimitError",
        storedEntries: 3,
        limit: 3,
      });
      expect([...render(undefined, 3).entries.ids]).toEqual([1, 2, 3]);
      expect(render(undefined, 3).storageError).toBeNull();
      expect((await hook.repository.getPayloads([4])).size).toBe(0);
    });

    it("serializes concurrent live producers while still admitting queued imports", async () => {
      const hook = render(undefined, 3);
      const results = await Promise.allSettled([
        hook.appendEntriesAsync([input(1), input(2)], { live: true }),
        hook.appendEntriesAsync([input(3), input(4)], { live: true }),
        hook.appendEntriesAsync([input(5), input(6), input(7)]),
        hook.appendEntriesAsync([input(8)], { live: true }),
      ]);
      expect(results.map((result) => result.status)).toEqual([
        "fulfilled",
        "rejected",
        "fulfilled",
        "rejected",
      ]);
      await vi.advanceTimersByTimeAsync(100);
      expect(render(undefined, 3).liveEntryCount).toBe(3);
      expect(render(undefined, 3).entries.length).toBe(6);
      expect(render(undefined, 3).storageError).toBeNull();
    });

    it("counts only persisted unique live entries, not duplicates or imports", async () => {
      const hook = render(undefined, 3);
      await hook.appendEntriesAsync([input(1), input(2), input(3), input(4)]);
      await expect(
        hook.appendEntriesAsync([input(1), input(5), input(5)], { live: true }),
      ).resolves.toBe(1);
      await vi.advanceTimersByTimeAsync(100);
      expect(render(undefined, 3).liveEntryCount).toBe(1);
      expect(render(undefined, 3).liveLimitReached).toBe(false);
      expect(render(undefined, 3).entries.length).toBe(5);
    });

    it("does not classify file imports by source name or persist transport markers", async () => {
      const hook = render(undefined, 1);
      await hook.appendEntriesAsync([input(1)], { live: true });
      await expect(
        hook.appendEntriesAsync([
          { ...input(2), source: "tcp:imported", _ingestionKind: "live" },
          { ...input(3), source: "http:imported", _ingestionKind: "import" },
        ]),
      ).resolves.toBe(2);
      expect(render(undefined, 1).liveEntryCount).toBe(1);
      for (const call of vi.mocked(pagedLogRepository.putMany).mock.calls) {
        for (const entry of call[0]) {
          expect(entry).not.toHaveProperty("_ingestionKind");
        }
      }
    });

    it("counts prefixes across multiple persistence transactions", async () => {
      const limit = IPC_BATCH_SIZE + 1;
      const hook = render(undefined, limit);
      const rows = Array.from({ length: limit + 2 }, (_, index) =>
        input(index),
      );
      await expect(
        hook.appendEntriesAsync(rows, { live: true }),
      ).rejects.toMatchObject({ storedEntries: limit });
      expect(render(undefined, limit).liveEntryCount).toBe(limit);
      expect(
        vi
          .mocked(pagedLogRepository.putMany)
          .mock.calls.map(([batch]) => batch.length),
      ).toEqual([IPC_BATCH_SIZE, 1]);
    });

    it("can raise or lower the limit without discarding existing data", async () => {
      let hook = render(undefined, 2);
      await hook.appendEntriesAsync([input(1), input(2)], { live: true });
      hook = render(undefined, 3);
      expect(hook.liveLimitReached).toBe(false);
      await expect(
        hook.appendEntriesAsync([input(3)], { live: true }),
      ).resolves.toBe(1);
      hook = render(undefined, 1);
      expect(hook.liveLimitReached).toBe(true);
      expect(hook.entries.length).toBe(3);
      await expect(
        hook.appendEntriesAsync([input(4)], { live: true }),
      ).rejects.toBeInstanceOf(LiveIngestionLimitError);
    });

    it("resets the live budget only after a successful clear", async () => {
      const hook = render(undefined, 1);
      await hook.appendEntriesAsync([input(1)], { live: true });
      vi.mocked(pagedLogRepository.clear).mockRejectedValueOnce(
        new Error("clear failed"),
      );
      await expect(hook.clearEntries()).rejects.toThrow("clear failed");
      expect(render(undefined, 1).liveEntryCount).toBe(1);
      await hook.clearEntries();
      expect(render(undefined, 1).liveEntryCount).toBe(0);
      expect(render(undefined, 1).liveLimitReached).toBe(false);
      await expect(
        hook.appendEntriesAsync([input(2)], { live: true }),
      ).resolves.toBe(1);
    });

    it("keeps storage failures distinct from the live limit", async () => {
      const hook = render(undefined, 1);
      vi.mocked(pagedLogRepository.putMany).mockRejectedValueOnce(
        new Error("quota"),
      );
      await expect(
        hook.appendEntriesAsync([input(1)], { live: true }),
      ).rejects.toThrow("quota");
      expect(render(undefined, 1).liveEntryCount).toBe(0);
      expect(render(undefined, 1).liveLimitReached).toBe(false);
      expect(render(undefined, 1).storageError?.message).toContain("quota");
    });
  });

  describe("useEntryManagement publications", () => {
    it("keeps different long messages and deduplicates exact repeats within and across batches", async () => {
      const hook = render();
      const prefix = "x".repeat(12 * 1024);
      const a = input(42, prefix + "A");
      const b = input(42, prefix + "B");
      const c = input(42, prefix + "C");
      await expect(hook.appendEntriesAsync([a, b, a])).resolves.toBe(2);
      await expect(hook.appendEntriesAsync([b, c, a])).resolves.toBe(1);
      const rows = await hook.repository.getPayloads([1, 2, 3]);
      expect([...rows.values()].map((row) => row.message)).toEqual([
        prefix + "A",
        prefix + "B",
        prefix + "C",
      ]);
    });

    it("restores a v2 prefix-based mark without using it for new deduplication", async () => {
      const oldKey = "v2:5cd6f6cd85ac6c5554cfc16ae4b8fb11";
      const restored = vi.fn();
      const hook = render(undefined, undefined, { [oldKey]: "blue" }, restored);
      await hook.appendEntriesAsync([input(42, "x".repeat(12 * 1024) + "A")]);
      expect(restored).toHaveBeenCalledWith({
        [hook.getMetadata(1)!.signature]: "blue",
      });
      expect(hook.getMetadata(1)?.legacyMarkKey).toBe(oldKey);
      expect(
        (await hook.repository.getPayloads([1])).get(1)?._mark,
      ).toBeFalsy();
      expect(hook.getMetadata(1)?.signature).not.toBe(oldKey);
      expect(hook.getIdsBySignature(oldKey)).toBe(1);
    });

    it("publishes stable snapshots and preserves metadata/signature lookups", async () => {
      let hook = render();
      const empty = hook.entries;
      await hook.appendEntriesAsync([input(1)]);
      hook = render();
      const first = hook.entries;
      const signature = first.at(0)!.signature;
      expect(hook.getMetadata(1)).toBe(first.at(0));
      expect(hook.getIdsBySignature(signature)).toBe(1);
      await hook.appendEntriesAsync([input(2)]);
      expect(render().entries).toBe(first);
      await vi.advanceTimersByTimeAsync(50);
      hook = render();
      expect(empty.length).toBe(0);
      expect(first.length).toBe(1);
      expect([...first.ids]).toEqual([1]);
      expect([...hook.entries.ids]).toEqual([1, 2]);
      expect(hook.entries.isAppendOf(first)).toBe(true);
    });

    it("reorders late entries and clears pending publications before reusing IDs", async () => {
      let hook = render();
      await hook.appendEntriesAsync([input(10), input(30)]);
      hook = render();
      const previous = hook.entries;
      await hook.appendEntriesAsync([input(20)]);
      await vi.advanceTimersByTimeAsync(50);
      hook = render();
      expect([...hook.entries.ids]).toEqual([1, 3, 2]);
      expect(hook.entries.isAppendOf(previous)).toBe(false);
      await hook.appendEntriesAsync([input(40)]);
      await hook.clearEntries();
      const cleared = render();
      expect(cleared.entries.length).toBe(0);
      expect(cleared.getMetadata(1)).toBeUndefined();
      expect(
        cleared.getIdsBySignature(previous.at(0)!.signature),
      ).toBeUndefined();
      await cleared.appendEntriesAsync([input(100)]);
      await vi.advanceTimersByTimeAsync(50);
      hook = render();
      expect([...hook.entries.ids]).toEqual([1]);
      expect(hook.entries.at(0)?.timestamp).toBe(100);
      expect([...previous.ids]).toEqual([1, 2]);
      expect(hook.entries.isAppendOf(previous)).toBe(false);
    });

    it("pauses on quota without loading history and preserves readable rows and snapshots", async () => {
      let hook = render();
      await hook.appendEntriesAsync([input(1, "old payload")]);
      hook = render();
      const paged = hook.entries;
      expect(paged.at(0)?.message).toBeUndefined();
      vi.spyOn(pagedLogRepository, "putMany").mockRejectedValueOnce(
        new Error("quota"),
      );
      await expect(
        hook.appendEntriesAsync([input(2, "new payload")]),
      ).rejects.toThrow("quota");
      const originalError = render().storageError;
      await expect(hook.appendEntriesAsync([input(3)])).rejects.toThrow(
        "quota",
      );
      expect(render().storageError).not.toBe(originalError);
      expect(render().storageError?.cause).toBe(originalError);
      await vi.advanceTimersByTimeAsync(50);
      hook = render();
      expect(hook.usesPagedStorage).toBe(true);
      expect(hook.repository).toBe(pagedLogRepository);
      expect(pagedLogRepository.putMany).toHaveBeenCalledTimes(2);
      expect(pagedLogRepository.getPayloads).not.toHaveBeenCalled();
      expect(hook.entries).toBe(paged);
      expect(hook.storageError?.message).toContain("quota");
      expect(hook.storageError?.message).toContain("Ingestion is paused");
      expect((await hook.repository.getPayloads([1])).get(1)?.message).toBe(
        "old payload",
      );
      expect(paged.at(0)?.message).toBeUndefined();
      expect(paged.length).toBe(1);
      await hook.clearEntries();
      await hook.appendEntriesAsync([input(4)]);
      expect([...render().entries.ids]).toEqual([1]);
    });

    it("rejects stale producers and does not mix generations when clear races a write", async () => {
      let hook = render();
      await hook.appendEntriesAsync([input(1)]);
      hook = render();
      const paged = hook.entries;
      let releaseWrite!: () => void;
      const writeGate = new Promise<void>((resolve) => {
        releaseWrite = resolve;
      });
      const originalPut = pagedLogRepository.putMany.bind(pagedLogRepository);
      let writeStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        writeStarted = resolve;
      });
      vi.spyOn(pagedLogRepository, "putMany").mockImplementationOnce(
        async (entries) => {
          writeStarted();
          await writeGate;
          return originalPut(entries);
        },
      );
      const append = hook
        .appendEntriesAsync([input(2)])
        .catch((error) => error);
      await started;
      const generation = hook.getDataGeneration();
      const clear = hook.clearEntries();
      expect(render().clearPhase).toBe("waiting");
      expect(render().isClearing).toBe(true);
      expect(hook.getDataGeneration()).toBe(generation + 1);
      expect(await append).toBeInstanceOf(Error);
      await expect(hook.appendEntriesAsync([input(99)])).rejects.toThrow(
        "paused",
      );
      releaseWrite();
      await clear;
      expect(render().isClearing).toBe(false);
      await vi.advanceTimersByTimeAsync(100);
      hook = render();
      expect(hook.entries.length).toBe(0);
      expect(hook.usesPagedStorage).toBe(true);
      expect(hook.getMetadata(1)).toBeUndefined();
      expect(paged.length).toBe(1);
      await hook.appendEntriesAsync([input(3)]);
      expect(render().entries.at(0)?.timestamp).toBe(3);
    });

    it("discards live entries being written and keeps those arriving while clearing", async () => {
      const hook = render();
      await hook.appendEntriesAsync([input(1)]);
      const live = { live: true };
      const originalPut = vi
        .mocked(pagedLogRepository.putMany)
        .getMockImplementation()!;
      let release!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const writing = new Promise<void>((resolve) => {
        started = resolve;
      });
      vi.mocked(pagedLogRepository.putMany).mockImplementationOnce(
        async (entries) => {
          started();
          await gate;
          return originalPut(entries);
        },
      );
      const before = hook.appendEntriesAsync([input(2)], live);
      await writing;
      const clear = hook.clearEntries();
      vi.mocked(pagedLogRepository.registerPayloadReferences).mockClear();
      const during = hook.appendEntriesAsync([input(3)], live);
      // Clearing releases registered originals, so the new ones must wait.
      expect(
        pagedLogRepository.registerPayloadReferences,
      ).not.toHaveBeenCalled();
      await expect(before).resolves.toBe(0);
      expect(render().storageError).toBeNull();
      release();
      await clear;
      await expect(during).resolves.toBe(1);
      await vi.advanceTimersByTimeAsync(100);
      const cleared = render();
      expect(cleared.entries.length).toBe(1);
      expect(cleared.entries.at(0)?.timestamp).toBe(3);
      expect(cleared.liveEntryCount).toBe(1);
    });

    it("reports a failed clear to live entries that waited for it", async () => {
      const hook = render();
      await hook.appendEntriesAsync([input(1)]);
      vi.mocked(pagedLogRepository.clear).mockRejectedValueOnce(
        new Error("clear failed"),
      );
      const clear = hook.clearEntries().catch((error: unknown) => error);
      const waiting = hook.appendEntriesAsync([input(2)], { live: true });
      await expect(waiting).rejects.toThrow("clear failed");
      expect(await clear).toBeInstanceOf(Error);
    });

    it("rejects a superseded clear instead of allowing its caller to resume ingestion", async () => {
      const hook = render();
      await hook.appendEntriesAsync([input(1)]);
      let release!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        started = resolve;
      });
      vi.mocked(pagedLogRepository.clear).mockImplementationOnce(async () => {
        started();
        await gate;
      });
      const first = hook.clearEntries().catch((error: unknown) => error);
      await entered;
      expect(render().clearPhase).toBe("clearing");
      const second = hook.clearEntries();
      release();
      expect(await first).toMatchObject({
        message: expect.stringContaining("cancelled"),
      });
      await second;
      expect(render().clearPhase).toBeNull();
      await hook.appendEntriesAsync([input(2)]);
      expect([...render().entries.ids]).toEqual([1]);
    });

    it("keeps old metadata and remains paused after a failed clear", async () => {
      let hook = render();
      await hook.appendEntriesAsync([input(1)]);
      hook = render();
      const previous = hook.entries;
      vi.mocked(pagedLogRepository.clear).mockRejectedValueOnce(
        new Error("clear failed"),
      );
      await expect(hook.clearEntries()).rejects.toThrow("clear failed");
      expect(render().isClearing).toBe(false);
      await expect(hook.appendEntriesAsync([input(2)])).rejects.toThrow(
        "clear failed",
      );
      expect(render().entries).toBe(previous);
      expect((await hook.repository.getPayloads([1])).size).toBe(1);
      await hook.clearEntries();
      await hook.appendEntriesAsync([input(3)]);
      expect([...render().entries.ids]).toEqual([1]);
    });

    it.each(["unavailable", "initial clear"])(
      "fails closed during %s initialization",
      async (failure) => {
        if (failure === "unavailable") {
          vi.mocked(pagedLogRepository.isAvailable).mockReturnValue(false);
        } else {
          vi.mocked(pagedLogRepository.clear).mockRejectedValueOnce(
            new Error("initial clear"),
          );
        }
        const hook = render();
        await expect(hook.appendEntriesAsync([input(1)])).rejects.toThrow();
        expect(pagedLogRepository.putMany).not.toHaveBeenCalled();
        expect(pagedLogRepository.getPayloads).not.toHaveBeenCalled();
        expect(render().storageError).toBeInstanceOf(Error);
        expect(render().repository).toBe(pagedLogRepository);
      },
    );

    it("rejects queued producers on a write failure without retrying", async () => {
      const hook = render();
      vi.mocked(pagedLogRepository.putMany).mockRejectedValueOnce(
        new Error("quota"),
      );
      const results = await Promise.allSettled([
        hook.appendEntriesAsync([input(1)]),
        hook.appendEntriesAsync([input(2)]),
        hook.appendEntriesAsync([input(3)]),
      ]);
      expect(results.map((result) => result.status)).toEqual([
        "rejected",
        "rejected",
        "rejected",
      ]);
      expect(pagedLogRepository.putMany).toHaveBeenCalledTimes(1);
      expect(pagedLogRepository.getPayloads).not.toHaveBeenCalled();
    });

    it("pauses on deduplication lookup failures without attempting a write", async () => {
      const hook = render();
      vi.mocked(
        pagedLogRepository.findExistingSignatures,
      ).mockRejectedValueOnce(new Error("lookup failed"));
      await expect(hook.appendEntriesAsync([input(1)])).rejects.toThrow(
        "lookup failed",
      );
      await expect(hook.appendEntriesAsync([input(2)])).rejects.toThrow(
        "lookup failed",
      );
      expect(pagedLogRepository.putMany).not.toHaveBeenCalled();
      expect(pagedLogRepository.getPayloads).not.toHaveBeenCalled();
    });

    it("does not let a stale failed write poison a successful reset", async () => {
      const hook = render();
      await hook.appendEntriesAsync([input(1)]);
      let fail!: (error: Error) => void;
      let started!: () => void;
      const startedPromise = new Promise<void>((resolve) => {
        started = resolve;
      });
      vi.mocked(pagedLogRepository.putMany).mockImplementationOnce(() => {
        started();
        return new Promise((_resolve, reject) => {
          fail = reject;
        });
      });
      const append = hook
        .appendEntriesAsync([input(2)])
        .catch((error) => error);
      await startedPromise;
      const clear = hook.clearEntries();
      fail(new Error("old quota error"));
      await append;
      await clear;
      expect(render().storageError).toBeNull();
      await hook.appendEntriesAsync([input(3)]);
      expect([...render().entries.ids]).toEqual([1]);
    });

    it("bounds all retained producer inputs and releases capacity after completion", async () => {
      const hook = render({ maxEntries: 2 });
      const first = hook.appendEntriesAsync([input(1), input(2)]);
      await expect(hook.appendEntriesAsync([input(3)])).rejects.toThrow(
        "capacity",
      );
      expect(render().storageError?.name).toBe("IngestionBusyError");
      await first;
      await expect(hook.appendEntriesAsync([input(3)])).resolves.toBe(1);
    });

    it("enforces the byte budget even for a single oversized payload and exposes sync failures", async () => {
      const hook = render({ maxBytes: 1024 });
      await expect(
        hook.appendEntriesAsync([input(1, "x".repeat(1024))]),
      ).rejects.toThrow("capacity");
      hook.appendEntries([input(2, "x".repeat(1024))]);
      await Promise.resolve();
      expect(render().storageError?.name).toBe("IngestionBusyError");
      expect(pagedLogRepository.putMany).not.toHaveBeenCalled();
      await expect(hook.appendEntriesAsync([input(3)])).resolves.toBe(1);
    });

    it("shares the byte budget across concurrent producers", async () => {
      const hook = render({ maxBytes: 1200 });
      const first = hook.appendEntriesAsync([input(1, "x".repeat(200))]);
      await expect(
        hook.appendEntriesAsync([input(2, "x".repeat(200))]),
      ).rejects.toThrow("capacity");
      await first;
      await expect(
        hook.appendEntriesAsync([input(2, "x".repeat(200))]),
      ).resolves.toBe(1);
    });

    it("slices only the next transaction and reports progress after each persisted chunk", async () => {
      const hook = render();
      const list = Array.from({ length: IPC_BATCH_SIZE * 2 + 1 }, (_, index) =>
        input(index),
      );
      const slice = vi.spyOn(list, "slice");
      const progress = vi.fn();
      const append = hook.appendEntriesAsync(list, { onProgress: progress });
      expect(slice).toHaveBeenCalledTimes(1);
      expect(progress).not.toHaveBeenCalled();
      await expect(append).resolves.toBe(list.length);
      expect(slice).toHaveBeenCalledTimes(3);
      expect(progress.mock.calls).toEqual([
        [IPC_BATCH_SIZE, list.length],
        [IPC_BATCH_SIZE * 2, list.length],
        [list.length, list.length],
      ]);
      expect(
        vi
          .mocked(pagedLogRepository.putMany)
          .mock.calls.map(([entries]) => entries.length),
      ).toEqual([IPC_BATCH_SIZE, IPC_BATCH_SIZE, 1]);
    });

    it("strips imported IDs before storage so IDs remain dense", async () => {
      const hook = render();
      await hook.appendEntriesAsync([{ ...input(1), id: 200, _id: 700 }]);
      const stored = vi.mocked(pagedLogRepository.putMany).mock
        .calls[0]![0][0]!;
      expect(stored.id).toBeUndefined();
      expect(stored._id).toBeUndefined();
      expect([...render().entries.ids]).toEqual([1]);
    });

    it("does not admit remaining chunks after a progress callback clears the dataset", async () => {
      const hook = render();
      const list = Array.from({ length: IPC_BATCH_SIZE + 1 }, (_, index) =>
        input(index),
      );
      const slice = vi.spyOn(list, "slice");
      let clear!: Promise<void>;
      const append = hook.appendEntriesAsync(list, {
        onProgress: () => {
          clear = hook.clearEntries();
        },
      });
      await expect(append).rejects.toThrow("cleared");
      await clear;
      expect(slice).toHaveBeenCalledTimes(1);
      expect(pagedLogRepository.putMany).toHaveBeenCalledTimes(1);
      await hook.appendEntriesAsync([input(10_000)]);
      expect([...render().entries.ids]).toEqual([1]);
    });

    it("rejects pending ingestion on unmount without publishing or writing", async () => {
      const hook = render();
      const append = hook
        .appendEntriesAsync([input(1)])
        .catch((error) => error);
      hooks.cleanup?.();
      expect(await append).toBeInstanceOf(Error);
      await vi.advanceTimersByTimeAsync(100);
      expect(pagedLogRepository.putMany).not.toHaveBeenCalled();
      expect(render().entries.length).toBe(0);
    });
  });
});
