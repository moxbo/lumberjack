import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type {
  DroppedFile,
  LogEntry,
  StreamParseChunk,
  StreamParsePathsResult,
} from "../types/ipc";
import type { ImportProgress } from "../types/renderer";
import * as api from "../utils/typedApi";
import { useStableCallback } from "./useStableCallback";

type ImportSource =
  | { kind: "dialog" }
  | { kind: "paths"; paths: string[] }
  | { kind: "raw"; files: DroppedFile[] };

interface ImportTarget {
  appendEntries: (
    entries: LogEntry[],
    options: {
      deferPartialSearchPage?: boolean;
      onProgress: (processed: number, total: number) => void;
    },
  ) => Promise<number>;
  finishStreamedImport: (generation: number) => Promise<void>;
  onEntriesPersisted?: (entries: LogEntry[]) => void;
}

interface ImportOperation extends ImportTarget {
  generation: number;
  signal: AbortSignal;
  isCurrent: () => boolean;
  report: (progress: ImportProgress) => void;
}

function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

/** Main sends one chunk at a time, waiting for its persistence acknowledgement. */
function receiveStream(sessionId: string, op: ImportOperation): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const unsubscribe: Array<() => void> = [];
    let closed = false;
    let processedEntries = 0;
    const close = (error?: Error, cancelMain = false): void => {
      if (closed) return;
      closed = true;
      op.signal.removeEventListener("abort", abort);
      for (const off of unsubscribe) {
        try {
          off();
        } catch (cause) {
          error ??= asError(cause);
        }
      }
      try {
        if (cancelMain) api.streamCancel(sessionId);
      } catch (cause) {
        error ??= asError(cause);
      }
      if (error) reject(error);
      else resolve();
    };
    const fail = (cause: unknown) => close(asError(cause), true);
    const abort = () => close(undefined, true);
    const canContinue = () => {
      if (!op.isCurrent()) abort();
      return !closed;
    };

    async function consume(chunk: StreamParseChunk): Promise<void> {
      if (!canContinue()) return;
      const {
        entries,
        bytesRead,
        totalBytes,
        filePath,
        fileIndex,
        totalFiles,
      } = chunk;
      const report = (count: number) => {
        if (!closed)
          op.report({
            processedEntries: count,
            bytesRead,
            totalBytes,
            filePath,
            fileIndex,
            totalFiles,
          });
      };
      if (entries.length) {
        await op.appendEntries(entries, {
          deferPartialSearchPage: true,
          onProgress: (count) => report(processedEntries + count),
        });
        if (!canContinue()) return;
        processedEntries += entries.length;
        op.onEntriesPersisted?.(entries);
      }
      if (chunk.done && fileIndex === totalFiles - 1) {
        await op.finishStreamedImport(op.generation);
        if (!canContinue()) return;
      }
      report(processedEntries);
      api.streamAck(sessionId, chunk.chunkIndex);
    }

    try {
      // The session ID can arrive after clear/unmount. Cancel it without signalling ready.
      if (!canContinue()) return;
      op.signal.addEventListener("abort", abort, { once: true });
      unsubscribe.push(
        api.onStreamChunk((chunk) => {
          if (chunk.sessionId === sessionId) void consume(chunk).catch(fail);
        }),
      );
      unsubscribe.push(
        api.onStreamComplete((result) => {
          if (result.sessionId === sessionId)
            close(
              result.errors.length
                ? new Error(result.errors.join("\n"))
                : undefined,
            );
        }),
      );
      unsubscribe.push(
        api.onStreamError((result) => {
          if (result.sessionId === sessionId) close(new Error(result.error));
        }),
      );
      api.streamReady(sessionId);
    } catch (error) {
      fail(error);
    }
  });
}

interface UseLogImportOptions extends ImportTarget {
  getDataGeneration: () => number;
  isClearing: () => boolean;
  unknownError: () => string;
}

export function useLogImport(options: UseLogImportOptions) {
  const [importProgress, setProgress] = useState<ImportProgress | null>(null);
  // A file picker or raw drop may still be pending while Main admits a path import.
  const operations = useRef(new Map<AbortController, ImportProgress>());
  const mounted = useRef(true);
  const publish = useCallback(() => {
    if (mounted.current)
      setProgress(operations.current.values().next().value ?? null);
  }, []);
  const cancelImports = useCallback(() => {
    for (const controller of operations.current.keys()) controller.abort();
    operations.current.clear();
    publish();
  }, [publish]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelImports();
    };
  }, [cancelImports]);

  const importLogs = useStableCallback(async (source: ImportSource) => {
    if (!mounted.current || options.isClearing()) return;
    const generation = options.getDataGeneration();
    const controller = new AbortController();
    const isCurrent = () =>
      operations.current.has(controller) &&
      options.getDataGeneration() === generation;
    const report = (progress: ImportProgress) => {
      if (!isCurrent()) return;
      operations.current.set(controller, progress);
      setProgress(progress);
    };
    operations.current.set(controller, { processedEntries: 0 });
    publish();
    try {
      let result: StreamParsePathsResult;
      if (source.kind === "raw") {
        result = await api.parseRawDrops(source.files);
      } else {
        const paths =
          source.kind === "dialog" ? await api.openFiles() : source.paths;
        if (!isCurrent() || !paths.length) return;
        result = await api.streamParsePaths(paths);
      }
      if ("streamed" in result) {
        await receiveStream(result.sessionId, {
          ...options,
          generation,
          signal: controller.signal,
          isCurrent,
          report,
        });
        return;
      }
      const entries = result.entries ?? [];
      if (!isCurrent()) {
        // These originals never reached appendEntries, so the repository cannot reclaim them.
        await api.entryPayloadRelease(
          entries.flatMap((e) => (e._payloadRef ? [e._payloadRef] : [])),
        );
        return;
      }
      if (!result.ok) throw new Error(result.error || options.unknownError());
      if (!entries.length) return;
      report({ processedEntries: 0, totalEntries: entries.length });
      try {
        await options.appendEntries(entries, {
          onProgress: (processedEntries, totalEntries) =>
            report({ processedEntries, totalEntries }),
        });
      } catch (error) {
        if (isCurrent()) throw error;
        return; // Clearing the repository rejects its outstanding writes.
      }
      if (isCurrent()) options.onEntriesPersisted?.(entries);
    } finally {
      if (operations.current.delete(controller)) publish();
    }
  });
  return { importLogs, importProgress, cancelImports };
}
