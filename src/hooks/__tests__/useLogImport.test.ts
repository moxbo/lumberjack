import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ElectronAPI,
  StreamParseChunk,
  StreamParseComplete,
  StreamParseError,
} from "../../types/ipc";
import type { ImportProgress } from "../../types/renderer";
import { useLogImport } from "../useLogImport";

const state = vi.hoisted(() => ({
  progress: vi.fn<(value: ImportProgress | null) => void>(),
  unmount: () => {},
}));
vi.mock("preact/hooks", () => ({
  useRef: <T>(current: T) => ({ current }),
  useState: <T>(initial: T) => [initial, state.progress],
  useCallback: <T>(callback: T) => callback,
  useEffect: (effect: () => () => void) => {
    state.unmount = effect();
  },
}));

function events<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    listeners,
    subscribe: (callback: (value: T) => void) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    emit(value: T) {
      for (const listener of listeners) listener(value);
    },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const entry = { timestamp: null, source: "a.log", message: "one" };
const chunk: StreamParseChunk = {
  sessionId: "s1",
  chunkIndex: 0,
  entries: [entry],
  bytesRead: 5,
  totalBytes: 5,
  filePath: "a.log",
  done: true,
  fileIndex: 0,
  totalFiles: 2,
};
const completion: StreamParseComplete = {
  sessionId: "s1",
  totalEntries: 1,
  totalFiles: 2,
  errors: [],
};
function mount() {
  const chunks = events<StreamParseChunk>();
  const complete = events<StreamParseComplete>();
  const errors = events<StreamParseError>();
  const api = {
    openFiles: vi.fn<ElectronAPI["openFiles"]>().mockResolvedValue(["a.log"]),
    parseRawDrops: vi.fn<ElectronAPI["parseRawDrops"]>(),
    streamParsePaths: vi
      .fn<ElectronAPI["streamParsePaths"]>()
      .mockResolvedValue({ streamed: true, sessionId: "s1" }),
    onStreamChunk: chunks.subscribe,
    onStreamComplete: complete.subscribe,
    onStreamError: errors.subscribe,
    streamReady: vi.fn(),
    streamAck: vi.fn(),
    streamCancel: vi.fn(),
    entryPayloadRelease: vi
      .fn<ElectronAPI["entryPayloadRelease"]>()
      .mockResolvedValue({ ok: true }),
  } satisfies Partial<ElectronAPI>;
  vi.stubGlobal("window", { api });
  const target = {
    appendEntries: vi
      .fn<Parameters<typeof useLogImport>[0]["appendEntries"]>()
      .mockResolvedValue(1),
    onEntriesPersisted: vi.fn(),
    finishStreamedImport: vi
      .fn<(generation: number) => Promise<void>>()
      .mockResolvedValue(undefined),
    getDataGeneration: vi.fn(() => 3),
    isClearing: () => false,
    unknownError: () => "unknown",
  };
  const hook = useLogImport(target);
  const listenerCount = () =>
    chunks.listeners.size + complete.listeners.size + errors.listeners.size;
  return { hook, target, api, chunks, complete, errors, listenerCount };
}
afterEach(() => {
  state.unmount();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("file import lifecycle", () => {
  it.each(["raw", "paths"] as const)(
    "persists a non-streamed %s result before publishing its marks",
    async (kind) => {
      const { hook, target, api, listenerCount } = mount();
      const write = deferred<number>();
      target.appendEntries.mockReturnValue(write.promise);
      const result = { ok: true, entries: [entry] };
      api.parseRawDrops.mockResolvedValue(result);
      api.streamParsePaths.mockResolvedValue(result);
      const imported = hook.importLogs(
        kind === "raw"
          ? { kind, files: [{ name: "drop", encoding: "utf8", data: "one" }] }
          : { kind, paths: ["a.log"] },
      );
      await vi.waitFor(() =>
        expect(target.appendEntries).toHaveBeenCalledOnce(),
      );
      target.appendEntries.mock.calls[0]![1].onProgress(1, 1);
      expect(state.progress).toHaveBeenLastCalledWith({
        processedEntries: 1,
        totalEntries: 1,
      });
      expect(target.onEntriesPersisted).not.toHaveBeenCalled();
      write.resolve(1);
      await imported;
      expect(target.onEntriesPersisted).toHaveBeenCalledExactlyOnceWith([
        entry,
      ]);
      expect(target.finishStreamedImport).not.toHaveBeenCalled();
      expect(listenerCount()).toBe(0);
      expect(state.progress).toHaveBeenLastCalledWith(null);
    },
  );

  it("only acknowledges persisted chunks, sealing even an empty final chunk before its ACK", async () => {
    const { hook, target, api, chunks, complete, errors, listenerCount } =
      mount();
    const write = deferred<number>(),
      seal = deferred<void>();
    target.appendEntries.mockReturnValue(write.promise);
    target.finishStreamedImport.mockReturnValue(seal.promise);
    api.streamReady.mockImplementation(() => expect(listenerCount()).toBe(3));
    const imported = hook.importLogs({ kind: "dialog" });
    await vi.waitFor(() => expect(api.streamReady).toHaveBeenCalledWith("s1"));
    expect(api.streamParsePaths).toHaveBeenCalledWith(["a.log"]);
    chunks.emit({ ...chunk, sessionId: "other" });
    errors.emit({ sessionId: "other", error: "irrelevant" });
    complete.emit({ ...completion, sessionId: "other" });
    expect(target.appendEntries).not.toHaveBeenCalled();
    chunks.emit(chunk);
    target.appendEntries.mock.calls[0]![1].onProgress(1, 1);
    expect(state.progress).toHaveBeenLastCalledWith(
      expect.objectContaining({ processedEntries: 1, filePath: "a.log" }),
    );
    expect(api.streamAck).not.toHaveBeenCalled();
    write.resolve(1);
    await vi.waitFor(() => expect(api.streamAck).toHaveBeenCalledWith("s1", 0));
    expect(target.onEntriesPersisted).toHaveBeenCalledWith([entry]);
    expect(target.finishStreamedImport).not.toHaveBeenCalled();
    chunks.emit({ ...chunk, entries: [], fileIndex: 1, chunkIndex: 1 });
    expect(target.finishStreamedImport).toHaveBeenCalledWith(3);
    expect(api.streamAck).toHaveBeenCalledTimes(1);
    seal.resolve();
    await vi.waitFor(() => expect(api.streamAck).toHaveBeenCalledWith("s1", 1));
    complete.emit(completion);
    await imported;
    expect(listenerCount()).toBe(0);
    expect(state.progress).toHaveBeenLastCalledWith(null);
    expect(api.streamCancel).not.toHaveBeenCalled();
  });

  it.each(["clear", "unmount"])(
    "detaches immediately on %s and ignores a pending write",
    async (reason) => {
      const { hook, target, api, chunks, listenerCount } = mount();
      const write = deferred<number>();
      target.appendEntries.mockReturnValue(write.promise);
      const imported = hook.importLogs({ kind: "paths", paths: ["a.log"] });
      await vi.waitFor(() => expect(api.streamReady).toHaveBeenCalledOnce());
      chunks.emit({ ...chunk, totalFiles: 1 });
      if (reason === "clear") hook.cancelImports();
      else state.unmount();
      expect(listenerCount()).toBe(0);
      await imported;
      state.progress.mockClear();
      target.appendEntries.mock.calls[0]![1].onProgress(1, 1);
      write.resolve(1);
      await write.promise;
      expect(api.streamCancel).toHaveBeenCalledExactlyOnceWith("s1");
      expect(api.streamAck).not.toHaveBeenCalled();
      expect(target.onEntriesPersisted).not.toHaveBeenCalled();
      expect(target.finishStreamedImport).not.toHaveBeenCalled();
      expect(state.progress).not.toHaveBeenCalled();
    },
  );

  it("cancels a session offered after a clear instead of attaching it to the new dataset", async () => {
    const { hook, target, api, listenerCount } = mount();
    const start =
      deferred<Awaited<ReturnType<ElectronAPI["streamParsePaths"]>>>();
    api.streamParsePaths.mockReturnValue(start.promise);
    const imported = hook.importLogs({ kind: "paths", paths: ["a.log"] });
    target.getDataGeneration.mockReturnValue(4);
    start.resolve({ streamed: true, sessionId: "late" });
    await imported;
    expect(api.streamCancel).toHaveBeenCalledExactlyOnceWith("late");
    expect(api.streamReady).not.toHaveBeenCalled();
    expect(listenerCount()).toBe(0);
  });

  it("does not start a parse for a file picker dismissed after unmount", async () => {
    const { hook, api } = mount();
    const picker = deferred<string[]>();
    api.openFiles.mockReturnValue(picker.promise);
    const imported = hook.importLogs({ kind: "dialog" });
    state.unmount();
    picker.resolve(["late.log"]);
    await imported;
    expect(api.streamParsePaths).not.toHaveBeenCalled();
  });

  it("releases late originals from a raw drop without persisting or marking them", async () => {
    const { hook, api, target } = mount();
    const parse = deferred<Awaited<ReturnType<ElectronAPI["parseRawDrops"]>>>();
    api.parseRawDrops.mockReturnValue(parse.promise);
    const imported = hook.importLogs({
      kind: "raw",
      files: [{ name: "drop", data: "one", encoding: "utf8" }],
    });
    hook.cancelImports();
    parse.resolve({ ok: true, entries: [{ ...entry, _payloadRef: "late" }] });
    await imported;
    expect(api.entryPayloadRelease).toHaveBeenCalledExactlyOnceWith(["late"]);
    expect(target.appendEntries).not.toHaveBeenCalled();
    expect(target.onEntriesPersisted).not.toHaveBeenCalled();
  });

  it("cancels and propagates a failed index seal without acknowledging or leaking listeners", async () => {
    const { hook, api, target, chunks, listenerCount } = mount();
    target.finishStreamedImport.mockRejectedValue(new Error("seal failed"));
    const imported = hook.importLogs({ kind: "paths", paths: ["a.log"] });
    await vi.waitFor(() => expect(api.streamReady).toHaveBeenCalledOnce());
    chunks.emit({ ...chunk, entries: [], totalFiles: 1 });
    await expect(imported).rejects.toThrow("seal failed");
    expect(api.streamCancel).toHaveBeenCalledExactlyOnceWith("s1");
    expect(api.streamAck).not.toHaveBeenCalled();
    expect(listenerCount()).toBe(0);
  });
});
