/**
 * Persists canonical log entries in IndexedDB and keeps only sortable metadata
 * in renderer state.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";
import { LoggingStore } from "../store/loggingStore";
import {
  pagedLogRepository,
  startPagedSessionLifecycle,
} from "../store/paged/session";
import {
  createProjectionRecord,
  type PagedTimestamp,
  type ProjectionRecord,
} from "../store/paged";
import { clearTimestampParseCache, compareByTimestampId } from "../utils/sort";
import {
  compactEntrySignature,
  isElasticSource,
  legacyCompactEntrySignature,
  legacyEntrySignature,
  shouldDeduplicateSource,
} from "../utils/entryUtils";
import { clearHighlightCache } from "../renderer/LogRow";
import { clearTimestampCache } from "../utils/format";
import { clearRegexCache } from "../utils/highlight";
import logger from "../utils/logger";
import { IPC_BATCH_SIZE } from "../constants";
import type { ProjectionBridge } from "../workers/projectionBridge";
import { MetadataStore } from "../utils/metadataSnapshot";
import { VisibilityScheduler } from "../utils/visibilityScheduler";
import {
  DEFAULT_INGESTION_LIMITS,
  IngestionBudget,
  type IngestionLimits,
} from "./ingestionBudget";
import {
  DEFAULT_LIVE_ENTRY_LIMIT,
  isValidLiveEntryLimit,
  LiveIngestionLimitError,
} from "../utils/liveIngestionLimit";
import type { LogEntry } from "../types/ipc";
import { CrossSourceIndex } from "../utils/crossSourceDedup";
import { eventKey } from "../utils/signature";

interface UseEntryManagementOptions {
  marksMap: Record<string, string>;
  onRestoreMarks: (marks: Record<string, string>) => void;
  projectionBridgeRef?: { current: ProjectionBridge | null };
  ingestionLimits?: Partial<IngestionLimits>;
  liveEntryLimit?: number;
}

interface AppendEntriesOptions {
  ignoreExistingForElastic?: boolean;
  onProgress?: (processed: number, total: number) => void;
  live?: boolean;
  deferPartialSearchPage?: boolean;
}

export interface PagedEntryMetadata {
  _id: number;
  timestamp: PagedTimestamp;
  source: string;
  signature: string;
  level?: string | null;
  logger?: string | null;
  traceId?: string | null;
  _mark?: string;
  legacyMarkKey?: string;
  thread?: string | null;
  eventKey?: number | null;
  message?: string;
  mdc?: Record<string, unknown> | null;
}

export function getMetadataPublishDelay(entryCount: number): number {
  if (entryCount >= 500_000) return 250;
  if (entryCount >= 100_000) return 100;
  return 50;
}

export function useEntryManagement({
  marksMap,
  onRestoreMarks,
  projectionBridgeRef: externalBridgeRef,
  ingestionLimits,
  liveEntryLimit = DEFAULT_LIVE_ENTRY_LIMIT,
}: UseEntryManagementOptions) {
  if (!isValidLiveEntryLimit(liveEntryLimit))
    throw new Error("Live entry limit must be a positive safe integer");
  const metadataStoreRef = useRef(new MetadataStore());
  const [entries, setMetadataEntries] = useState(() =>
    metadataStoreRef.current.publish(),
  );
  const [storageError, setStorageError] = useState<Error | null>(null);
  const [liveEntryCount, setLiveEntryCount] = useState(0);
  const liveEntryCountRef = useRef(0);
  const liveEntryLimitRef = useRef(liveEntryLimit);
  liveEntryLimitRef.current = liveEntryLimit;
  const [clearPhase, setClearPhase] = useState<"waiting" | "clearing" | null>(
    null,
  );
  const initialUsesPagedStorage = pagedLogRepository.isAvailable();
  const usesPagedStorage = true;
  const markLookup = useMemo(() => {
    const keys = Object.keys(marksMap);
    return {
      marks: marksMap,
      hasV2: keys.some((key) => key.startsWith("v2:")),
      hasText: keys.some(
        (key) => !key.startsWith("v2:") && !key.startsWith("v3:"),
      ),
    };
  }, [marksMap]);
  const markLookupRef = useRef(markLookup);
  markLookupRef.current = markLookup;
  const restoreMarksRef = useRef(onRestoreMarks);
  restoreMarksRef.current = onRestoreMarks;
  const projectionBridgeRef = externalBridgeRef ?? { current: null };
  const metadataByIdRef = useRef<Array<PagedEntryMetadata | undefined>>([]);
  const publishedMetadataCountRef = useRef(0);
  const metadataPublisherRef = useRef<VisibilityScheduler | null>(null);
  const idsBySignatureRef = useRef<Map<string, number | number[]>>(new Map());
  const crossSourceRef = useRef(new CrossSourceIndex());
  // Skipped entries are not stored, so repeated loads must recognize them here.
  const skippedKeysRef = useRef(new Set<string>());
  const repositoryRef = useRef(pagedLogRepository);
  const pausedErrorRef = useRef<Error | null>(null);
  const mountedRef = useRef(true);
  const budgetRef = useRef(
    new IngestionBudget({
      ...DEFAULT_INGESTION_LIMITS,
      ...ingestionLimits,
    }),
  );
  const producersRef = useRef(
    new Set<{ cancel: (error: Error, cleared?: boolean) => void }>(),
  );

  const generationRef = useRef(0);
  const operationTailRef = useRef<Promise<void> | null>(null);
  const clearingRef = useRef<Promise<void> | null>(null);
  const queueRef = useRef<
    Array<{
      entries: any[];
      options?: AppendEntriesOptions;
      generation: number;
      resolve: (stored: number) => void;
      reject: (error: Error) => void;
    }>
  >([]);
  const drainingRef = useRef(false);
  const cancelPending = useCallback((error: Error, cleared = false) => {
    const queued = queueRef.current;
    queueRef.current = [];
    for (const batch of queued) {
      batch.entries = [];
      batch.reject(error);
    }
    for (const producer of producersRef.current)
      producer.cancel(error, cleared);
    producersRef.current.clear();
  }, []);
  const pauseStorage = useCallback(
    (cause: unknown, generation: number) => {
      const normalized =
        cause instanceof Error ? cause : new Error(String(cause));
      const error =
        normalized === pausedErrorRef.current
          ? normalized
          : new Error(
              `Log storage failed: ${normalized.message}. Ingestion is paused. Existing logs remain available for browsing and export. Clear logs successfully before importing again.`,
              { cause: normalized },
            );
      if (generation === generationRef.current && mountedRef.current) {
        pausedErrorRef.current = error;
        setStorageError(error);
        cancelPending(error);
        logger.error(
          "Log storage failed; ingestion paused until a successful clear:",
          error,
        );
      }
      return error;
    },
    [cancelPending],
  );

  const publishMetadata = useCallback((): void => {
    metadataPublisherRef.current?.cancel();
    const snapshot = metadataStoreRef.current.publish();
    publishedMetadataCountRef.current = snapshot.length;
    setMetadataEntries(snapshot);
    setLiveEntryCount(liveEntryCountRef.current);
  }, []);
  metadataPublisherRef.current ??= new VisibilityScheduler(
    publishMetadata,
    () => getMetadataPublishDelay(metadataStoreRef.current.length),
  );

  const scheduleMetadataPublish = useCallback((): void => {
    const unpublishedCount =
      metadataStoreRef.current.length - publishedMetadataCountRef.current;
    metadataPublisherRef.current!.schedule(
      publishedMetadataCountRef.current === 0 || unpublishedCount >= 20_000,
    );
  }, [publishMetadata]);

  if (operationTailRef.current === null) {
    const generation = generationRef.current;
    operationTailRef.current = Promise.resolve()
      .then(() => {
        if (!mountedRef.current || generation !== generationRef.current) return;
        if (!pagedLogRepository.isAvailable()) {
          throw new Error("IndexedDB is unavailable; log ingestion is paused.");
        }
        return pagedLogRepository.clear();
      })
      .catch((error) => {
        pauseStorage(error, generation);
      });
  }

  useEffect(() => {
    const stopLifecycle = initialUsesPagedStorage
      ? startPagedSessionLifecycle((error) => {
          logger.error("Maintaining paged log session failed:", error);
        })
      : () => undefined;
    return () => {
      mountedRef.current = false;
      generationRef.current++;
      cancelPending(
        new Error("Log append cancelled because the view was closed"),
      );
      metadataPublisherRef.current?.dispose();
      stopLifecycle();
      void operationTailRef.current
        ?.then(() => pagedLogRepository.destroy())
        .catch((error) => {
          logger.error("Cleaning up paged log storage failed:", error);
        });
    };
  }, []);

  const processBatch = useCallback(
    async (
      newEntries: any[],
      options: AppendEntriesOptions | undefined,
      generation: number,
    ): Promise<number> => {
      if (newEntries.length === 0) return 0;
      const assertActive = () => {
        if (!mountedRef.current || generation !== generationRef.current) {
          throw new Error("Log append cancelled because the dataset changed");
        }
        if (pausedErrorRef.current) throw pausedErrorRef.current;
      };
      assertActive();
      if (
        options?.live &&
        liveEntryCountRef.current >= liveEntryLimitRef.current
      )
        throw new LiveIngestionLimitError(liveEntryLimitRef.current);
      const repository = repositoryRef.current;

      const batchKeys = new Set<string>();
      const candidates: Array<{ source: string; signature: string }> = [];
      const prepared: any[] = [];
      for (const input of newEntries) {
        if (!input) continue;
        const source = String(input.source ?? "");
        const signature = compactEntrySignature(input);
        const deduplicate = shouldDeduplicateSource(input);
        const key = `${source}\0${signature}`;
        if (deduplicate) {
          if (batchKeys.has(key) || skippedKeysRef.current.has(key)) continue;
          batchKeys.add(key);
        }

        const ignoreExisting =
          options?.ignoreExistingForElastic === true && isElasticSource(input);
        if (deduplicate && !ignoreExisting) {
          candidates.push({ source, signature });
        }
        prepared.push({
          input,
          source,
          signature,
          deduplicate,
          ignoreExisting,
        });
      }

      let existing = new Set<string>();
      if (candidates.length > 0) {
        existing = await repository.findExistingSignatures(candidates);
      }
      assertActive();
      let accepted = prepared
        .filter(
          ({ source, signature, deduplicate, ignoreExisting }) =>
            !deduplicate ||
            ignoreExisting ||
            !existing.has(`${source}\0${signature}`),
        )
        .map(({ input, signature }) => {
          const entry = { ...input };
          delete entry.id;
          delete entry._id;
          delete entry._ingestionKind;
          entry.signature = signature;
          return entry;
        });
      const { marks, hasV2, hasText } = markLookupRef.current;
      const restoredMarks: Record<string, string> = {};
      const restoreMarks = () => {
        if (Object.keys(restoredMarks).length)
          restoreMarksRef.current(restoredMarks);
      };
      const eventKeys: Array<number | null> = [];
      const snapshot = metadataStoreRef.current.publish();
      accepted = accepted.filter((entry) => {
        const key = eventKey(entry);
        delete entry._eventKey;
        const shown = crossSourceRef.current.take(entry, key, snapshot);
        if (!shown) {
          eventKeys.push(key);
          return true;
        }
        if (shouldDeduplicateSource(entry))
          skippedKeysRef.current.add(
            `${String(entry.source ?? "")}\0${entry.signature}`,
          );
        const color =
          entry._mark || entry.mark || entry.color || marks[entry.signature];
        if (typeof color === "string" && color && !marks[shown.signature])
          restoredMarks[shown.signature] = color;
        return false;
      });
      if (accepted.length === 0) {
        restoreMarks();
        return 0;
      }
      const limit = liveEntryLimitRef.current;
      const remaining = Math.max(0, limit - liveEntryCountRef.current);
      const limitExceeded =
        options?.live === true && accepted.length > remaining;
      if (limitExceeded) accepted = accepted.slice(0, remaining);
      if (accepted.length === 0) throw new LiveIngestionLimitError(limit);

      try {
        LoggingStore.addEvents(accepted);
      } catch (error) {
        logger.error("LoggingStore.addEvents error:", error);
      }

      const legacyMarkedSignatures: Array<string | undefined> = [];
      for (let index = 0; index < accepted.length; index++) {
        const entry = accepted[index]!;
        entry.raw = null;
        let legacyKey: string | undefined;
        if (hasV2 && (entry.signature.startsWith("v3:") || entry._payloadRef)) {
          const key = legacyCompactEntrySignature(entry);
          if (marks[key]) legacyKey = key;
        }
        if (!legacyKey && hasText) {
          const key = legacyEntrySignature(entry);
          if (marks[key]) legacyKey = key;
        }
        legacyMarkedSignatures[index] = legacyKey;
        const color =
          entry._mark ||
          entry.mark ||
          entry.color ||
          marks[entry.signature] ||
          (legacyKey && marks[legacyKey]);
        if (
          typeof color === "string" &&
          color &&
          color !== marks[entry.signature]
        ) {
          restoredMarks[entry.signature] = color;
        }
        // A restored mark is editable. Baking it into an immutable projection
        // would bring it back after removal (including in "only marked" and export).
        delete entry._mark;
        delete entry.mark;
        delete entry.color;
      }

      const ids = await repository.putMany(accepted, {
        deferPartialSearchPage: options?.deferPartialSearchPage,
      });
      assertActive();
      restoreMarks();

      if (projectionBridgeRef.current) {
        const projections: ProjectionRecord[] = accepted.map((entry, index) =>
          createProjectionRecord(entry, ids[index]!),
        );
        projectionBridgeRef.current.publish(
          projections,
          repository.databaseName,
          generationRef.current,
        );
      }

      const metadata = accepted.map((entry, index): PagedEntryMetadata => {
        const indexedTrace: unknown = entry.mdc?.TraceID;
        const partialContext = entry._payloadMdcTruncated === true;
        const knownTrace =
          typeof indexedTrace === "string" &&
          indexedTrace.trim() &&
          !(partialContext && indexedTrace.endsWith("…"));
        const base: PagedEntryMetadata = {
          _id: ids[index]!,
          timestamp: entry.timestamp ?? null,
          source: String(entry.source ?? ""),
          signature: entry.signature,
          level: entry.level ?? null,
          logger: entry.logger ?? null,
          thread: entry.thread ?? null,
          eventKey: eventKeys[index],
          // LoggingStore has already canonicalized MDC keys. An incomplete
          // preview may still require an explicit inspection on user request.
          traceId: knownTrace
            ? indexedTrace
            : partialContext
              ? undefined
              : null,
        };
        if (legacyMarkedSignatures[index])
          base.legacyMarkKey = legacyMarkedSignatures[index];
        return base;
      });
      for (let index = 0; index < metadata.length; index++) {
        const item = metadata[index]!;
        metadataByIdRef.current[item._id] = item;
        const signatures = [item.signature, legacyMarkedSignatures[index]];
        for (const signature of signatures) {
          if (!signature) continue;
          const current = idsBySignatureRef.current.get(signature);
          if (current === undefined) {
            idsBySignatureRef.current.set(signature, item._id);
          } else if (typeof current === "number") {
            idsBySignatureRef.current.set(signature, [current, item._id]);
          } else {
            current.push(item._id);
          }
        }
      }
      metadata.sort(compareByTimestampId);

      metadataStoreRef.current.appendSorted(metadata);
      crossSourceRef.current.add(metadata);
      if (options?.live) liveEntryCountRef.current += metadata.length;
      if (
        options?.live &&
        liveEntryCountRef.current >= liveEntryLimitRef.current
      ) {
        publishMetadata();
        logger.warn("Live entry limit reached; live intake is paused", {
          count: liveEntryCountRef.current,
          limit: liveEntryLimitRef.current,
        });
      } else {
        scheduleMetadataPublish();
      }
      if (limitExceeded)
        throw new LiveIngestionLimitError(limit, metadata.length);
      return metadata.length;
    },
    [publishMetadata, scheduleMetadataPublish],
  );

  const drainQueue = useCallback(async (): Promise<void> => {
    if (drainingRef.current) return;
    drainingRef.current = true;
    try {
      while (queueRef.current.length > 0) {
        const batch = queueRef.current.shift()!;
        const previous = operationTailRef.current ?? Promise.resolve();
        const operation = previous.then(() =>
          processBatch(batch.entries, batch.options, batch.generation),
        );
        operationTailRef.current = operation.then(
          () => undefined,
          () => undefined,
        );
        try {
          const stored = await operation;
          batch.resolve(stored ?? 0);
        } catch (error) {
          const normalized =
            error instanceof LiveIngestionLimitError
              ? error
              : pauseStorage(error, batch.generation);
          batch.reject(normalized);
        } finally {
          batch.entries = [];
        }
      }
    } finally {
      drainingRef.current = false;
      if (queueRef.current.length > 0) void drainQueue();
    }
  }, [processBatch, pauseStorage]);

  const appendEntriesAsync = useCallback(
    (
      newEntries: LogEntry[],
      options?: AppendEntriesOptions,
    ): Promise<number> => {
      const generation = generationRef.current;
      if (!mountedRef.current) {
        return Promise.reject(new Error("Log view is closed"));
      }
      // Clearing must not look like a delivery failure, which stops live sources.
      // Wait before registering originals, because clearing releases those.
      if (options?.live && clearingRef.current) {
        return clearingRef.current.then(() =>
          appendEntriesAsync(newEntries, options),
        );
      }
      if (Array.isArray(newEntries))
        repositoryRef.current.registerPayloadReferences(newEntries);
      if (pausedErrorRef.current) {
        const error = new Error(pausedErrorRef.current.message, {
          cause: pausedErrorRef.current,
        });
        setStorageError(error);
        return Promise.reject(error);
      }
      if (!Array.isArray(newEntries) || newEntries.length === 0) {
        return Promise.resolve(0);
      }
      if (
        options?.live &&
        liveEntryCountRef.current >= liveEntryLimitRef.current
      )
        return Promise.reject(
          new LiveIngestionLimitError(liveEntryLimitRef.current),
        );
      let release: () => void;
      try {
        release = budgetRef.current.reserve(newEntries);
      } catch (cause) {
        const error = cause instanceof Error ? cause : new Error(String(cause));
        setStorageError(error);
        return Promise.reject(error);
      }
      return new Promise<number>((resolveProducer, rejectProducer) => {
        const producer = {
          entries: newEntries,
          cancelled: false,
          cancel: (error: Error, cleared = false) => {
            producer.cancelled = true;
            producer.entries = [];
            // Live entries received before the clear are discarded with the rest.
            if (cleared && options?.live) resolveProducer(0);
            else rejectProducer(error);
          },
        };
        newEntries = [];
        producersRef.current.add(producer);
        void (async () => {
          let storedTotal = 0;
          const total = producer.entries.length;
          try {
            for (let start = 0; start < total; start += IPC_BATCH_SIZE) {
              if (producer.cancelled || generation !== generationRef.current) {
                throw new Error(
                  "Log append cancelled because the dataset changed",
                );
              }
              const count = Math.min(IPC_BATCH_SIZE, total - start);
              storedTotal += await new Promise<number>((resolve, reject) => {
                queueRef.current.push({
                  entries: producer.entries.slice(start, start + count),
                  options,
                  generation,
                  resolve,
                  reject,
                });
                void drainQueue();
              });
              if (producer.cancelled || generation !== generationRef.current) {
                throw new Error(
                  "Log append cancelled because the dataset changed",
                );
              }
              options?.onProgress?.(start + count, total);
            }
            resolveProducer(storedTotal);
          } catch (error) {
            rejectProducer(
              error instanceof LiveIngestionLimitError
                ? new LiveIngestionLimitError(
                    error.limit,
                    storedTotal + error.storedEntries,
                  )
                : error instanceof Error
                  ? error
                  : new Error(String(error)),
            );
          } finally {
            producer.entries = [];
            producersRef.current.delete(producer);
            release();
          }
        })();
      });
    },
    [drainQueue],
  );

  const appendEntries = useCallback(
    (newEntries: LogEntry[], options?: AppendEntriesOptions) => {
      const generation = generationRef.current;
      void appendEntriesAsync(newEntries, options).catch((error) => {
        if (error instanceof LiveIngestionLimitError) return;
        if (mountedRef.current && generation === generationRef.current) {
          setStorageError(
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      });
    },
    [appendEntriesAsync],
  );

  const finishStreamedImport = useCallback(
    (generation: number) => {
      const assertActive = () => {
        if (!mountedRef.current || generation !== generationRef.current) {
          throw new Error("Log import cancelled because the dataset changed");
        }
        if (pausedErrorRef.current) throw pausedErrorRef.current;
      };
      const operation = (operationTailRef.current ?? Promise.resolve()).then(
        async () => {
          assertActive();
          try {
            await repositoryRef.current.sealMessageSearchTail();
          } catch (error) {
            throw pauseStorage(error, generation);
          }
          assertActive();
        },
      );
      operationTailRef.current = operation.catch(() => undefined);
      return operation;
    },
    [pauseStorage],
  );

  const clearEntries = useCallback(() => {
    const generation = ++generationRef.current;
    setClearPhase("waiting");
    const clearingError = new Error(
      "Log ingestion is paused while storage is cleared",
    );
    pausedErrorRef.current = clearingError;
    cancelPending(
      new Error("Log append cancelled because entries were cleared"),
      true,
    );
    metadataPublisherRef.current?.cancel();
    const previous = operationTailRef.current ?? Promise.resolve();
    const repository = repositoryRef.current;
    const operation = previous
      .then(() => {
        if (!mountedRef.current || generation !== generationRef.current) {
          throw new Error("Log clear cancelled because the dataset changed");
        }
        if (!repository.isAvailable())
          throw new Error("IndexedDB is unavailable");
        setClearPhase("clearing");
        return repository.clear();
      })
      .then(() => {
        if (!mountedRef.current || generation !== generationRef.current) {
          throw new Error("Log clear cancelled because the dataset changed");
        }
        projectionBridgeRef.current?.reset();
        metadataByIdRef.current = [];
        metadataStoreRef.current.clear();
        crossSourceRef.current.clear();
        skippedKeysRef.current.clear();
        publishedMetadataCountRef.current = 0;
        liveEntryCountRef.current = 0;
        setLiveEntryCount(0);
        idsBySignatureRef.current.clear();
        setMetadataEntries(metadataStoreRef.current.publish());
        clearHighlightCache();
        clearTimestampCache();
        clearTimestampParseCache();
        clearRegexCache();
        try {
          LoggingStore.reset();
        } catch (error) {
          logger.error("LoggingStore.reset error:", error);
        }
        pausedErrorRef.current = null;
        setStorageError(null);
      })
      .catch((error) => {
        if (mountedRef.current && generation === generationRef.current) {
          publishMetadata();
        }
        throw pauseStorage(error, generation);
      })
      .finally(() => {
        if (mountedRef.current && generation === generationRef.current) {
          setClearPhase(null);
        }
      });
    const settled = operation.catch(() => undefined);
    operationTailRef.current = settled;
    clearingRef.current = settled;
    void settled.then(() => {
      if (clearingRef.current === settled) clearingRef.current = null;
    });
    return operation;
  }, [cancelPending, pauseStorage, publishMetadata]);

  const getMetadata = useCallback(
    (id: number) => metadataByIdRef.current[id],
    [],
  );
  const getDataGeneration = useCallback(() => generationRef.current, []);
  const getIdsBySignature = useCallback(
    (signature: string): number | readonly number[] | undefined =>
      idsBySignatureRef.current.get(signature),
    [],
  );

  return {
    entries,
    entryGeneration: generationRef.current,
    getDataGeneration,
    appendEntries,
    appendEntriesAsync,
    finishStreamedImport,
    clearEntries,
    clearPhase,
    isClearing: clearPhase !== null,
    storageError,
    liveEntryCount,
    liveEntryLimit,
    liveLimitReached: liveEntryCount >= liveEntryLimit,
    usesPagedStorage,
    repository: repositoryRef.current,
    getMetadata,
    getIdsBySignature,
  };
}
