/**
 * IPC Handlers
 * Handles IPC communication between main and renderer processes
 */

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Notification as ElectronNotification,
} from "electron";
import log from "electron-log/main";
import * as path from "path";
import * as fs from "fs";
import { WatchManager } from "./FileWatcher";
import { HttpTailManager } from "./HttpTailManager";
import { getSharedMainApi } from "./sharedMainApi";
import { ExportFileService } from "./ExportFileService";
import { entryPayloadStore } from "./EntryPayloadStore";
import { IPC_BATCH_SIZE } from "../constants/logViewer";
import { DEFAULT_SETTINGS } from "../constants/settings";
import { estimatePayloadBytes } from "../utils/estimatePayloadBytes";
import type {
  HttpTailStatusPayload,
  ExportBeginRequest,
  ExportBeginResult,
  ExportWriteRequest,
  ExportWriteResult,
  ExportFinishRequest,
  ExportFinishResult,
  ExportSessionRequest,
  ExportStreamResult,
} from "../types/ipc";
import { setLocale, t } from "../locales/mainI18n";
import {
  DroppedFile,
  ElasticSearchOptions,
  ExportResult,
  ExportViewOptions,
  LogEntry,
  ParseResult,
  Result,
  Settings,
  SettingsResult,
  StreamParseChunk,
  StreamParseComplete,
  StreamParseError,
  StreamParseStartResult,
  TcpStatus,
  WindowPermsResult,
} from "../types/ipc";
import type { SettingsService } from "../services/SettingsService";
import type { NetworkService } from "../services/NetworkService";
import type { FeatureFlags } from "../services/FeatureFlags";

// Functions are accessed via sharedMainApi (no global namespace needed)

// Type for parser functions from parsers.cjs
interface ParsersModule {
  parsePaths: (paths: string[]) => LogEntry[];
  parsePathsAsync?: (paths: string[]) => Promise<LogEntry[]>;
  parseJsonFile: (name: string, data: string) => LogEntry[];
  parseTextLines: (name: string, data: string) => LogEntry[];
  streamParseFile?: (
    filePath: string,
    options?: {
      chunkSize?: number;
      signal?: AbortSignal;
      highWaterMark?: number;
    },
  ) => AsyncGenerator<{
    entries: LogEntry[];
    bytesRead: number;
    totalBytes: number;
    done: boolean;
    filePath: string;
  }>;
  getStreamParseStrategy?: (
    filePath: string,
    thresholdBytes?: number,
  ) => Promise<{
    streamable: boolean;
    totalBytes: number;
    reason: string;
  }>;
  fetchElasticPitPage: (
    opts: ElasticSearchOptions,
  ) => Promise<ElasticPitPageResult>;
  closeElasticPitSession: (sessionId: string) => Promise<void>;
}

type StreamParsersModule = Pick<
  ParsersModule,
  | "parsePaths"
  | "parsePathsAsync"
  | "parseJsonFile"
  | "parseTextLines"
  | "streamParseFile"
  | "getStreamParseStrategy"
>;

interface ElasticPitPageResult {
  entries: LogEntry[];
  total: number | null;
  hasMore: boolean;
  nextSearchAfter: Array<string | number> | null;
  pitSessionId: string;
}

// AdmZip entry interface
interface ZipEntry {
  entryName: string;
  isDirectory: boolean;
  getData: () => Buffer;
}

const STREAM_PARSE_THRESHOLD_BYTES = 1024 * 1024;
const STREAM_PARSE_CHUNK_SIZE = 1000;

interface StreamParseFilePlan {
  filePath: string;
  fileIndex: number;
  totalBytes: number;
  streamable: boolean;
}

interface StreamPathsWithBackpressureOptions {
  sessionId: string;
  filePaths: string[];
  plans?: StreamParseFilePlan[];
  parsers: StreamParsersModule;
  sendChunk: (chunk: StreamParseChunk) => Promise<void>;
  sendComplete: (result: StreamParseComplete) => void | Promise<void>;
  sendError: (error: StreamParseError) => void | Promise<void>;
  signal?: AbortSignal;
  thresholdBytes?: number;
  chunkSize?: number;
}

function createAbortError(message = "Stream parsing aborted"): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

async function planStreamParseFiles(
  filePaths: string[],
  parsers: StreamParsersModule,
  thresholdBytes = STREAM_PARSE_THRESHOLD_BYTES,
): Promise<StreamParseFilePlan[]> {
  const plans: StreamParseFilePlan[] = [];
  for (let fileIndex = 0; fileIndex < filePaths.length; fileIndex++) {
    const filePath = filePaths[fileIndex]!;
    try {
      if (parsers.getStreamParseStrategy) {
        const strategy = await parsers.getStreamParseStrategy(
          filePath,
          thresholdBytes,
        );
        plans.push({
          filePath,
          fileIndex,
          totalBytes: strategy.totalBytes,
          streamable:
            !!parsers.streamParseFile &&
            strategy.streamable &&
            strategy.reason === "stream",
        });
        continue;
      }
      const stat = await fs.promises.stat(filePath);
      plans.push({
        filePath,
        fileIndex,
        totalBytes: stat.isDirectory() ? 0 : stat.size,
        streamable: false,
      });
    } catch {
      plans.push({
        filePath,
        fileIndex,
        totalBytes: 0,
        streamable: false,
      });
    }
  }
  return plans;
}

function* boundedImportBatches(
  entries: readonly LogEntry[],
  chunkSize: number,
): IterableIterator<LogEntry[]> {
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1) {
    throw new Error("Import chunk size must be a positive integer");
  }
  let batch: LogEntry[] = [];
  let bytes = 64;
  for (const entry of entries) {
    const size = estimatePayloadBytes(entry);
    if (
      batch.length &&
      (batch.length >= Math.min(chunkSize, STREAM_PARSE_CHUNK_SIZE) ||
        bytes + size > 2 * 1024 * 1024)
    ) {
      yield batch;
      batch = [];
      bytes = 64;
    }
    batch.push(entry);
    bytes += size;
  }
  if (batch.length) yield batch;
}

export async function streamPathsWithBackpressure({
  sessionId,
  filePaths,
  plans: suppliedPlans,
  parsers,
  sendChunk,
  sendComplete,
  sendError,
  signal,
  thresholdBytes = STREAM_PARSE_THRESHOLD_BYTES,
  chunkSize = STREAM_PARSE_CHUNK_SIZE,
}: StreamPathsWithBackpressureOptions): Promise<void> {
  const plans =
    suppliedPlans ??
    (await planStreamParseFiles(filePaths, parsers, thresholdBytes));
  const totalBytes = plans.reduce((sum, plan) => sum + plan.totalBytes, 0);
  const totalFiles = filePaths.length;

  let completedBytes = 0;
  let chunkIndex = 0;
  let totalEntries = 0;
  let currentFilePath: string | undefined;
  const errors: string[] = [];

  try {
    for (const plan of plans) {
      if (signal?.aborted) throw createAbortError();
      currentFilePath = plan.filePath;

      try {
        if (plan.streamable && parsers.streamParseFile) {
          for await (const chunk of parsers.streamParseFile(plan.filePath, {
            chunkSize,
            signal,
          })) {
            if (signal?.aborted) throw createAbortError();
            totalEntries += chunk.entries.length;
            await sendChunk({
              sessionId,
              chunkIndex,
              entries: chunk.entries,
              bytesRead: Math.min(totalBytes, completedBytes + chunk.bytesRead),
              totalBytes,
              filePath: plan.filePath,
              done: chunk.done,
              fileIndex: plan.fileIndex,
              totalFiles,
            });
            chunkIndex++;
          }
        } else {
          const parsed = parsers.parsePathsAsync
            ? await parsers.parsePathsAsync([plan.filePath])
            : parsers.parsePaths([plan.filePath]);
          if (parsed.length === 0) {
            await sendChunk({
              sessionId,
              chunkIndex,
              entries: [],
              bytesRead: Math.min(totalBytes, completedBytes + plan.totalBytes),
              totalBytes,
              filePath: plan.filePath,
              done: true,
              fileIndex: plan.fileIndex,
              totalFiles,
            });
            chunkIndex++;
          } else {
            let processed = 0;
            for (const entries of boundedImportBatches(parsed, chunkSize)) {
              processed += entries.length;
              totalEntries += entries.length;
              await sendChunk({
                sessionId,
                chunkIndex,
                entries,
                bytesRead: Math.min(
                  totalBytes,
                  completedBytes + plan.totalBytes,
                ),
                totalBytes,
                filePath: plan.filePath,
                done: processed === parsed.length,
                fileIndex: plan.fileIndex,
                totalFiles,
              });
              chunkIndex++;
            }
          }
        }
      } catch (error) {
        if (isAbortError(error) || signal?.aborted) throw error;
        errors.push(
          `${plan.filePath}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      completedBytes += plan.totalBytes;
    }

    await sendComplete({
      sessionId,
      totalEntries,
      totalFiles,
      errors,
    });
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) return;
    await sendError({
      sessionId,
      error: error instanceof Error ? error.message : String(error),
      filePath: currentFilePath,
    });
  }
}

export function isJsonArrayLinePayload(lines: readonly string[]): boolean {
  for (const line of lines) {
    const content = line.trimStart();
    if (content.length > 0) return content.startsWith("[");
  }
  return false;
}

export function registerIpcHandlers(
  settingsService: SettingsService,
  networkService: NetworkService,
  getParsers: () => ParsersModule,
  getAdmZip: () => typeof import("adm-zip"),
  featureFlags?: FeatureFlags,
  /**
   * Sprint 5 – C3: hook for routing tail-watcher entries into the same
   * append-pipeline used by TCP/HTTP/Elasticsearch. If omitted, watching is
   * still possible but new entries will only be available via the events
   * emitted to the originating window (`watch:status`).
   */
  enqueueWatchEntries?: (
    entries: LogEntry[],
    senderWebContentsId: number,
    kind?: "live" | "import",
  ) => void | Promise<void>,
  onLoggingSettingsChanged?: () => Promise<void>,
  onBeforeRelaunch?: () => Promise<void>,
  /** A per-poll sink that retains the default sink's required file logging. */
  consumeHttpPollEntries?: (
    entries: LogEntry[],
    senderWebContentsId: number,
  ) => void | Promise<void>,
): void {
  const sharedApi = getSharedMainApi();
  const visibilityWindows = new WeakSet<BrowserWindow>();
  ipcMain.on("window:visibility:request", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) {
      log.warn("Window visibility requested without an owning window");
      return;
    }
    const publishVisibility = (): void => {
      if (win.isDestroyed() || win.webContents.isDestroyed()) return;
      win.webContents.send(
        "window:visibility",
        win.isVisible() && !win.isMinimized(),
      );
    };
    if (!visibilityWindows.has(win)) {
      visibilityWindows.add(win);
      win.on("show", publishVisibility);
      win.on("hide", publishVisibility);
      win.on("minimize", publishVisibility);
      win.on("restore", publishVisibility);
    }
    publishVisibility();
  });
  ipcMain.handle(
    "logs:payloadLoad",
    async (event, reference: unknown): Promise<Result<LogEntry>> => {
      try {
        if (typeof reference !== "string")
          throw new TypeError("Invalid log payload reference");
        return {
          ok: true,
          data: await entryPayloadStore.load(event.sender, reference),
        };
      } catch (error) {
        log.error("Loading original log payload failed:", error);
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );
  ipcMain.handle(
    "logs:payloadRelease",
    async (event, references: unknown): Promise<Result<void>> => {
      try {
        if (
          !Array.isArray(references) ||
          references.length > 256 ||
          !references.every(
            (reference): reference is string => typeof reference === "string",
          )
        )
          throw new TypeError("Invalid log payload references");
        await entryPayloadStore.release(event.sender, references);
        return { ok: true };
      } catch (error) {
        log.error("Releasing original log payloads failed:", error);
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );
  const watchManager = new WatchManager();
  const httpTailManager = new HttpTailManager();
  const pausedMessage =
    "Live ingestion is paused. Clear logs or raise the entry limit before restarting sources.";
  interface LiveOwner {
    sender: Electron.WebContents;
    windowId: number | null;
    paused: boolean;
    destroyed: boolean;
    generation: number;
    polls: Map<number, string>;
    watchers: Map<number, string>;
    tails: Map<number, string>;
    starting: Set<Promise<unknown>>;
    stopping?: Promise<Result<void>>;
  }
  const liveOwners = new Map<number, LiveOwner>();
  let tcpOperation: Promise<unknown> = Promise.resolve();

  function serializeTcp<T>(operation: () => Promise<T>): Promise<T> {
    const pending = tcpOperation.then(operation);
    tcpOperation = pending.catch(() => undefined);
    return pending;
  }

  function trackStart<T>(owner: LiveOwner, pending: Promise<T>): Promise<T> {
    owner.starting.add(pending);
    void pending.then(
      () => owner.starting.delete(pending),
      () => owner.starting.delete(pending),
    );
    return pending;
  }

  function canIngest(owner: LiveOwner, generation = owner.generation): boolean {
    return (
      !owner.paused &&
      !owner.destroyed &&
      !owner.sender.isDestroyed() &&
      generation === owner.generation
    );
  }

  function ownsTcp(owner: LiveOwner): boolean {
    return (
      owner.windowId !== null &&
      sharedApi.getTcpOwnerWindowId?.() === owner.windowId
    );
  }

  function sendTcpStatus(owner: LiveOwner, status: TcpStatus): void {
    try {
      if (!owner.sender.isDestroyed()) owner.sender.send("tcp:status", status);
    } catch (error) {
      log.warn("[tcp] Status notification failed:", error);
    }
  }

  async function stopOwnedTcp(owner: LiveOwner): Promise<void> {
    if (!ownsTcp(owner)) return;
    const status = await networkService.stopTcpServer();
    if (!status.ok && status.running !== false)
      throw new Error(status.message || "TCP server could not be stopped");
    if (ownsTcp(owner)) sharedApi.setTcpOwnerWindowId?.(null);
    sendTcpStatus(owner, { ...status, ok: true, running: false });
    updateWindowTitles();
    updateAppMenu();
  }

  function stopOwnedPoll(owner: LiveOwner, id: number): Result<void> {
    if (!owner.polls.has(id))
      return { ok: false, error: "HTTP poller is not owned by this window" };
    const result = networkService.httpStopPoll(id);
    if (result.ok) owner.polls.delete(id);
    return result;
  }

  function stopOwnedWatcher(owner: LiveOwner, id: number): Result<void> {
    const filePath = owner.watchers.get(id);
    if (filePath === undefined)
      return { ok: false, error: "File watcher is not owned by this window" };
    const stopped = watchManager.stop(id);
    owner.watchers.delete(id);
    if (stopped)
      emitWatchStatus(owner.sender.id, { type: "stopped", id, filePath });
    return { ok: true };
  }

  function stopOwnedTail(owner: LiveOwner, id: number): Result<void> {
    const url = owner.tails.get(id);
    if (url === undefined)
      return { ok: false, error: "HTTP tail is not owned by this window" };
    const stopped = httpTailManager.stop(id);
    owner.tails.delete(id);
    if (stopped)
      emitHttpTailStatus(owner.sender.id, { type: "stopped", id, url });
    return { ok: true };
  }

  async function stopOwnedSources(owner: LiveOwner): Promise<Result<void>> {
    const errors = new Set<string>();
    const stopKnownSources = (): void => {
      const stop = (label: string, action: () => Result<void>): void => {
        try {
          const result = action();
          if (!result.ok)
            errors.add(`${label}: ${result.error || "stop failed"}`);
        } catch (error) {
          errors.add(
            `${label}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      };
      for (const id of owner.polls.keys())
        stop(`HTTP poll ${id}`, () => stopOwnedPoll(owner, id));
      for (const id of owner.watchers.keys())
        stop(`File watcher ${id}`, () => stopOwnedWatcher(owner, id));
      for (const id of owner.tails.keys())
        stop(`HTTP tail ${id}`, () => stopOwnedTail(owner, id));
    };
    stopKnownSources();
    // A source created after pause must be closed before the pause is confirmed.
    await Promise.allSettled([...owner.starting]);
    stopKnownSources();
    if (ownsTcp(owner)) {
      try {
        await serializeTcp(() => stopOwnedTcp(owner));
      } catch (error) {
        errors.add(
          `TCP: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return errors.size
      ? { ok: false, error: [...errors].join("; ") }
      : { ok: true };
  }

  function pauseOwner(owner: LiveOwner): Promise<Result<void>> {
    owner.paused = true;
    owner.generation++;
    if (owner.stopping) return owner.stopping;
    const stopping = stopOwnedSources(owner).catch((error: unknown) => ({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }));
    owner.stopping = stopping;
    void stopping.finally(() => {
      if (owner.stopping === stopping) owner.stopping = undefined;
    });
    return stopping;
  }

  function getLiveOwner(sender: Electron.WebContents): LiveOwner {
    const existing = liveOwners.get(sender.id);
    if (existing) return existing;
    const owner: LiveOwner = {
      sender,
      windowId: BrowserWindow.fromWebContents(sender)?.id ?? null,
      paused: false,
      destroyed: sender.isDestroyed(),
      generation: 0,
      polls: new Map(),
      watchers: new Map(),
      tails: new Map(),
      starting: new Set(),
    };
    if (owner.destroyed) return owner;
    liveOwners.set(sender.id, owner);
    sender.once("destroyed", () => {
      owner.destroyed = true;
      liveOwners.delete(sender.id);
      void pauseOwner(owner).then((result) => {
        if (!result.ok)
          log.error("[live] Window source cleanup failed:", result.error);
      });
    });
    return owner;
  }

  ipcMain.handle(
    "live:setPaused",
    async (event, paused: boolean): Promise<Result<void>> => {
      if (typeof paused !== "boolean")
        return { ok: false, error: "paused must be a boolean" };
      try {
        const owner = getLiveOwner(event.sender);
        if (paused) return await pauseOwner(owner);
        const generation = owner.generation;
        const stopped = await owner.stopping;
        if (stopped && !stopped.ok) return stopped;
        if (owner.destroyed || owner.sender.isDestroyed())
          return { ok: false, error: "Receiving window was destroyed" };
        if (generation === owner.generation) owner.paused = false;
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );

  const exportFiles = new ExportFileService((error) =>
    log.error("Export cleanup failed:", error),
  );
  const startingStreams = new Set<number>();
  const streamSessions = new Map<
    string,
    {
      sender: Electron.WebContents;
      abortController: AbortController;
      ackWaiters: Map<
        string,
        { resolve: () => void; reject: (error: Error) => void }
      >;
      ready: Promise<void>;
      resolveReady: () => void;
      onDestroyed: () => void;
      readyTimeout: ReturnType<typeof setTimeout>;
    }
  >();

  function cleanupStreamSession(sessionId: string): void {
    const session = streamSessions.get(sessionId);
    if (!session) return;
    session.resolveReady();
    clearTimeout(session.readyTimeout);
    streamSessions.delete(sessionId);
    try {
      session.sender.removeListener("destroyed", session.onDestroyed);
    } catch {
      // Intentionally empty - ignore cleanup errors
    }
    for (const waiter of session.ackWaiters.values()) {
      waiter.reject(createAbortError());
    }
    session.ackWaiters.clear();
  }

  function cancelStreamSession(sessionId: string): void {
    const session = streamSessions.get(sessionId);
    if (!session) return;
    session.abortController.abort();
    cleanupStreamSession(sessionId);
  }

  function failStreamSession(sessionId: string, error: Error): void {
    const session = streamSessions.get(sessionId);
    if (!session) return;
    try {
      if (!session.sender.isDestroyed()) {
        session.sender.send("logs:streamError", {
          sessionId,
          error: error.message,
        });
      }
    } catch (notificationError) {
      log.warn("[stream] Failure notification failed:", notificationError);
    } finally {
      cancelStreamSession(sessionId);
    }
  }

  function waitForStreamAck(
    sessionId: string,
    chunkIndex: number,
  ): Promise<void> {
    const session = streamSessions.get(sessionId);
    if (
      !session ||
      session.abortController.signal.aborted ||
      session.sender.isDestroyed()
    ) {
      return Promise.reject(createAbortError());
    }
    const key = String(chunkIndex);
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        session.ackWaiters.delete(key);
        const error = new Error("Stream persistence acknowledgement timed out");
        failStreamSession(sessionId, error);
        reject(error);
      }, 30_000);
      session.ackWaiters.set(key, {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
  }

  function updateWindowTitles(): void {
    try {
      sharedApi.applyWindowTitles?.();
    } catch (e) {
      log.warn(
        "updateWindowTitles helper failed:",
        e instanceof Error ? e.message : String(e),
      );
    }
  }

  function updateAppMenu(): void {
    try {
      sharedApi.updateAppMenu?.();
    } catch (e) {
      log.warn(
        "updateAppMenu helper failed:",
        e instanceof Error ? e.message : String(e),
      );
    }
  }

  ipcMain.handle("windowTitle:get", (event) => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (win) {
        const title = sharedApi.getWindowBaseTitle?.(win.id) ?? "";
        return { ok: true, title };
      }
      return { ok: true, title: "" };
    } catch (err) {
      log.error(
        "Error getting window title:",
        err instanceof Error ? err.message : String(err),
      );
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle("windowTitle:set", (event, title: string) => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (win) {
        sharedApi.setWindowBaseTitle?.(win.id, String(title ?? ""));
      }
      updateWindowTitles();
      return { ok: true };
    } catch (err) {
      log.error(
        "Error setting window title:",
        err instanceof Error ? err.message : String(err),
      );
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle("windowPerms:get", (event): WindowPermsResult => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender);
      const allowed = win
        ? sharedApi.getWindowCanTcpControl?.(win.id) !== false
        : true;
      return { ok: true, canTcpControl: allowed };
    } catch (err) {
      log.error(
        "Error getting window perms:",
        err instanceof Error ? err.message : String(err),
      );
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle(
    "windowPerms:set",
    (event, patch: { canTcpControl?: boolean }): Result<void> => {
      try {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (win && typeof patch?.canTcpControl === "boolean") {
          sharedApi.setWindowCanTcpControl?.(win.id, patch.canTcpControl);
          updateAppMenu();
        }
        return { ok: true };
      } catch (err) {
        log.error(
          "Error setting window perms:",
          err instanceof Error ? err.message : String(err),
        );
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  // Settings handlers
  ipcMain.handle("settings:get", (): SettingsResult => {
    try {
      const settings = settingsService.get();
      return { ok: true, settings };
    } catch (err) {
      log.error(
        "Error getting settings:",
        err instanceof Error ? err.message : String(err),
      );
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle("settings:getDefaultLogPath", (): string => {
    try {
      // Get the actual log file path from electron-log
      return log.transports.file.getFile().path;
    } catch {
      // Fallback to standard logs directory
      return path.join(app.getPath("logs"), "main.log");
    }
  });

  // Keychain calls can finish out of order. Serialize mutations and disk saves,
  // but never hold the queue while waiting for a file-logging reconfiguration.
  let settingsOperation: Promise<unknown> = Promise.resolve();
  function serializeSettings<T>(operation: () => Promise<T>): Promise<T> {
    const pending = settingsOperation.then(operation);
    settingsOperation = pending.catch(() => undefined);
    return pending;
  }

  ipcMain.handle(
    "settings:set",
    async (_event, patch: Partial<Settings>): Promise<SettingsResult> => {
      try {
        if (!patch || typeof patch !== "object") {
          return { ok: false, error: t("main.errors.invalidPatch") };
        }

        type SettingsPatch = Partial<Settings> & {
          elasticPassPlain?: string;
          elasticPassClear?: boolean;
        };
        const typedPatch = patch as SettingsPatch;
        const passPlain = typedPatch.elasticPassPlain;
        const passClear = !!typedPatch.elasticPassClear;

        const clone: Partial<Settings> = { ...patch };
        delete (clone as SettingsPatch).elasticPassPlain;
        delete (clone as SettingsPatch).elasticPassClear;

        const validation = settingsService.validate(clone);
        if (!validation.success) {
          return { ok: false, error: validation.error };
        }

        await serializeSettings(async () => {
          if (passClear) {
            clone.elasticPassEnc = "";
          } else if (passPlain?.trim()) {
            clone.elasticPassEnc = await settingsService.encryptSecret(
              passPlain.trim(),
            );
          }
          settingsService.update(clone);
        });
        if (
          ["logToFile", "logFilePath", "logMaxBytes", "logMaxBackups"].some(
            (key) => Object.hasOwn(clone, key),
          )
        ) {
          await onLoggingSettingsChanged?.();
        }

        // Use async save to avoid blocking the main process
        const saved = await serializeSettings(() => settingsService.save());
        if (!saved) {
          return { ok: false, error: t("main.errors.saveFailed") };
        }

        const nextLocale =
          patch.locale === "de" || patch.locale === "en" ? patch.locale : null;
        if (nextLocale) {
          setLocale(nextLocale);
        }

        updateWindowTitles();

        // Rebuild native labels after a locale change and the follow checkmark
        // after a follow-mode change.
        if (
          (typeof patch.follow === "boolean" || nextLocale !== null) &&
          sharedApi.updateAppMenu
        ) {
          sharedApi.updateAppMenu();
        }

        return { ok: true, settings: settingsService.get() };
      } catch (err) {
        log.error(
          "Error setting settings:",
          err instanceof Error ? err.message : String(err),
        );
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  // Dialog handlers
  ipcMain.handle("dialog:openFiles", async (): Promise<string[]> => {
    const mainWindow = BrowserWindow.getFocusedWindow();
    if (!mainWindow) return [];

    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ["openFile", "multiSelections"],
      filters: [
        {
          name: t("main.dialogs.openLogs"),
          extensions: ["log", "json", "jsonl", "ndjson", "txt", "zip"],
        },
        { name: t("main.dialogs.openAllFiles"), extensions: ["*"] },
      ],
    });

    if (res.canceled) return [];
    return res.filePaths || [];
  });

  ipcMain.handle("dialog:chooseLogFile", async (): Promise<string> => {
    const mainWindow = BrowserWindow.getFocusedWindow();
    if (!mainWindow) return "";

    const settings = settingsService.get();
    const defaultPath =
      settings.logFilePath && String(settings.logFilePath).trim();

    const res = await dialog.showSaveDialog(mainWindow, {
      title: t("main.dialogs.chooseLogFile"),
      defaultPath: defaultPath || undefined,
      filters: [
        {
          name: t("main.dialogs.logFiles"),
          extensions: ["log", "jsonl", "ndjson", "txt"],
        },
        { name: t("main.dialogs.allFiles"), extensions: ["*"] },
      ],
    });

    if (res.canceled) return "";
    return res.filePath || "";
  });

  // Export view handler - choose path first, then save
  ipcMain.handle(
    "dialog:chooseExportPath",
    async (
      event,
    ): Promise<{
      ok: boolean;
      filePath?: string;
      format?: "html" | "txt" | "json" | "ndjson" | "csv" | "md";
      error?: string;
    }> => {
      const mainWindow = BrowserWindow.fromWebContents(event.sender);
      if (!mainWindow) {
        return { ok: false, error: t("main.errors.noWindow") };
      }

      try {
        // Show all formats in save dialog. NDJSON ist der Default (erstes
        // Filter-Item), weil es das verlustfreie, re-importierbare Format ist
        // (HTML ist nur für Read-only-Sharing geeignet).
        const filters: { name: string; extensions: string[] }[] = [
          { name: "NDJSON (newline-delimited JSON)", extensions: ["ndjson"] },
          { name: "JSON", extensions: ["json"] },
          { name: "CSV", extensions: ["csv"] },
          { name: "Markdown", extensions: ["md"] },
          { name: "HTML", extensions: ["html", "htm"] },
          { name: t("main.dialogs.textFiles"), extensions: ["txt"] },
          { name: t("main.dialogs.allFiles"), extensions: ["*"] },
        ];

        // Default filename WITHOUT extension – the OS save dialog will append the
        // extension matching the selected filter (NDJSON, JSON, CSV, ...). Hardcoding
        // an extension here caused the bug where switching the filter kept the
        // original suffix and the content ended up serialized in the wrong format.
        const defaultName = `lumberjack-export-${new Date().toISOString().slice(0, 10)}`;

        const res = await dialog.showSaveDialog(mainWindow, {
          title: t("main.dialogs.exportView"),
          defaultPath: defaultName,
          filters,
        });

        if (res.canceled || !res.filePath) {
          return { ok: false, error: "canceled" };
        }

        // Determine format from file extension. Fallback ist NDJSON (verlustfrei),
        // nicht mehr HTML.
        const ext = path.extname(res.filePath).toLowerCase();
        let format: "html" | "txt" | "json" | "ndjson" | "csv" | "md" =
          "ndjson";
        if (ext === ".html" || ext === ".htm") format = "html";
        else if (ext === ".txt") format = "txt";
        else if (ext === ".json") format = "json";
        else if (ext === ".ndjson") format = "ndjson";
        else if (ext === ".csv") format = "csv";
        else if (ext === ".md" || ext === ".markdown") format = "md";

        exportFiles.authorize(event.sender, res.filePath);
        return { ok: true, filePath: res.filePath, format };
      } catch (err) {
        log.error(
          "Error choosing export path:",
          err instanceof Error ? err.message : String(err),
        );
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  ipcMain.handle(
    "export:begin",
    async (event, request: ExportBeginRequest): Promise<ExportBeginResult> => {
      try {
        const sessionId = await exportFiles.begin(
          event.sender,
          request.filePath,
        );
        return { ok: true, sessionId };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );
  ipcMain.handle(
    "export:write",
    async (event, request: ExportWriteRequest): Promise<ExportWriteResult> => {
      try {
        await exportFiles.write(
          event.sender,
          request.sessionId,
          request.chunkIndex,
          request.chunk,
        );
        return { ok: true, chunkIndex: request.chunkIndex };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );
  ipcMain.handle(
    "export:finish",
    async (
      event,
      request: ExportFinishRequest,
    ): Promise<ExportFinishResult> => {
      try {
        const filePath = await exportFiles.finish(
          event.sender,
          request.sessionId,
          request.chunkCount,
        );
        return { ok: true, filePath };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );
  ipcMain.handle(
    "export:cancel",
    async (
      event,
      request: ExportSessionRequest,
    ): Promise<ExportStreamResult> => {
      try {
        await exportFiles.cancel(event.sender, request.sessionId);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );

  // Legacy API retained for external callers; renderer exports use the bounded protocol above.
  ipcMain.handle(
    "dialog:saveExportFile",
    async (
      _event,
      filePath: string,
      content: string,
    ): Promise<ExportResult> => {
      try {
        await fs.promises.writeFile(filePath, content, "utf-8");
        log.info("[export] View exported to:", filePath);
        return { ok: true, filePath };
      } catch (err) {
        log.error(
          "Error saving export file:",
          err instanceof Error ? err.message : String(err),
        );
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  // Single-write export for bounded diagnostic reports and legacy views.
  ipcMain.handle(
    "dialog:exportView",
    async (
      event,
      content: string,
      options: ExportViewOptions,
    ): Promise<ExportResult> => {
      const diagnostics = options.purpose === "filter-diagnostics";
      const mainWindow = diagnostics
        ? BrowserWindow.fromWebContents(event.sender)
        : BrowserWindow.getFocusedWindow();
      if (!mainWindow) {
        return { ok: false, error: t("main.errors.noWindow") };
      }

      try {
        // Show all formats in save dialog (Legacy-Handler). NDJSON ist Default.
        const filters: { name: string; extensions: string[] }[] = [
          { name: "NDJSON (newline-delimited JSON)", extensions: ["ndjson"] },
          { name: "JSON", extensions: ["json"] },
          { name: "HTML", extensions: ["html", "htm"] },
          { name: t("main.dialogs.textFiles"), extensions: ["txt"] },
          { name: t("main.dialogs.allFiles"), extensions: ["*"] },
        ];

        const defaultFormat = diagnostics ? "json" : options.format || "ndjson";
        const prefix = diagnostics
          ? "lumberjack-filter-performance"
          : "lumberjack-export";
        const defaultName = `${prefix}-${new Date().toISOString().slice(0, 10)}.${defaultFormat}`;

        const res = await dialog.showSaveDialog(mainWindow, {
          title: t(
            diagnostics
              ? "main.dialogs.exportFilterDiagnostics"
              : "main.dialogs.exportView",
          ),
          defaultPath: defaultName,
          filters: diagnostics
            ? [{ name: "JSON", extensions: ["json"] }]
            : filters,
        });

        if (res.canceled || !res.filePath) {
          return { ok: false, error: "canceled" };
        }

        await fs.promises.writeFile(res.filePath, content, "utf-8");
        log.info("[export] View exported to:", res.filePath);

        return { ok: true, filePath: res.filePath };
      } catch (err) {
        log.error(
          "Error exporting view:",
          err instanceof Error ? err.message : String(err),
        );
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  // Log parsing handlers

  // Helper to yield to the event loop, preventing UI blocking
  const yieldToEventLoop = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));

  // Number of log lines parsed per chunk when ingesting a large HTTP-tail
  // initial payload ("load existing content first"). parseTextLines is
  // per-line, so chunking is lossless; yielding between chunks keeps the main
  // process responsive instead of freezing on one giant synchronous parse.
  const HTTP_TAIL_PARSE_CHUNK_LINES = 5000;

  ipcMain.on(
    "logs:streamReady",
    (event, { sessionId }: { sessionId: string }) => {
      const session = streamSessions.get(sessionId);
      if (!session || session.sender !== event.sender) return;
      clearTimeout(session.readyTimeout);
      session.resolveReady();
    },
  );

  ipcMain.on(
    "logs:streamAck",
    (
      event,
      { sessionId, chunkIndex }: { sessionId: string; chunkIndex: number },
    ) => {
      const session = streamSessions.get(sessionId);
      if (!session || session.sender !== event.sender) return;
      const key = String(chunkIndex);
      const waiter = session.ackWaiters.get(key);
      if (!waiter) return;
      session.ackWaiters.delete(key);
      waiter.resolve();
    },
  );

  ipcMain.on(
    "logs:streamCancel",
    (event, { sessionId }: { sessionId: string }) => {
      const session = streamSessions.get(sessionId);
      if (!session || session.sender !== event.sender) return;
      cancelStreamSession(sessionId);
    },
  );

  ipcMain.handle(
    "logs:streamParsePaths",
    async (
      event,
      filePaths: string[],
    ): Promise<ParseResult | StreamParseStartResult> => {
      if (
        startingStreams.has(event.sender.id) ||
        startingStreams.size + streamSessions.size >= 16 ||
        Array.from(streamSessions.values()).some(
          (session) => session.sender === event.sender,
        )
      ) {
        return {
          ok: false,
          error:
            "Stream admission capacity exceeded; finish or cancel the current import",
        };
      }
      startingStreams.add(event.sender.id);
      try {
        const parsers = getParsers();
        const plans = await planStreamParseFiles(filePaths, parsers);
        if (
          streamSessions.size >= 16 ||
          Array.from(streamSessions.values()).some(
            (session) => session.sender === event.sender,
          )
        ) {
          return {
            ok: false,
            error:
              "Stream admission capacity exceeded; finish or cancel the current import",
          };
        }
        // Fallback parsers also need bounded, acknowledged renderer delivery.
        if (plans.length === 0) return { ok: true, entries: [] };

        const sessionId = `stream-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        const abortController = new AbortController();
        const sender = event.sender;
        let resolveReady!: () => void;
        const ready = new Promise<void>((resolve) => {
          resolveReady = resolve;
        });
        const onDestroyed = (): void => {
          cancelStreamSession(sessionId);
        };

        sender.once("destroyed", onDestroyed);
        const readyTimeout = setTimeout(() => {
          failStreamSession(
            sessionId,
            new Error("Stream renderer readiness timed out"),
          );
        }, 30_000);
        streamSessions.set(sessionId, {
          sender,
          abortController,
          ackWaiters: new Map(),
          ready,
          resolveReady,
          onDestroyed,
          readyTimeout,
        });

        void ready
          .then(() =>
            streamPathsWithBackpressure({
              sessionId,
              filePaths,
              plans,
              parsers,
              signal: abortController.signal,
              sendChunk: async (chunk) => {
                const session = streamSessions.get(sessionId);
                if (!session || session.sender.isDestroyed()) {
                  throw createAbortError();
                }
                const entries = await entryPayloadStore.prepare(
                  session.sender,
                  chunk.entries,
                );
                const createdReferences = entries.flatMap((entry, index) =>
                  entry._payloadRef &&
                  entry._payloadRef !== chunk.entries[index]?._payloadRef
                    ? [entry._payloadRef]
                    : [],
                );
                if (
                  abortController.signal.aborted ||
                  streamSessions.get(sessionId) !== session ||
                  session.sender.isDestroyed()
                ) {
                  await entryPayloadStore.release(
                    session.sender,
                    createdReferences,
                  );
                  throw createAbortError();
                }
                const ack = waitForStreamAck(sessionId, chunk.chunkIndex);
                let sent = false;
                try {
                  session.sender.send("logs:streamChunk", {
                    ...chunk,
                    entries,
                  });
                  sent = true;
                } catch (error) {
                  session.ackWaiters
                    .get(String(chunk.chunkIndex))
                    ?.reject(
                      error instanceof Error ? error : new Error(String(error)),
                    );
                  failStreamSession(
                    sessionId,
                    error instanceof Error ? error : new Error(String(error)),
                  );
                }
                try {
                  await ack;
                } finally {
                  if (!sent)
                    await entryPayloadStore.release(
                      session.sender,
                      createdReferences,
                    );
                }
              },
              sendComplete: (result) => {
                const session = streamSessions.get(sessionId);
                if (!session || session.sender.isDestroyed()) return;
                session.sender.send("logs:streamComplete", result);
              },
              sendError: (error) => {
                const session = streamSessions.get(sessionId);
                if (!session || session.sender.isDestroyed()) return;
                session.sender.send("logs:streamError", error);
              },
            }),
          )
          .catch((error: unknown) => {
            log.warn("[stream] Delivery failed:", error);
          })
          .finally(() => {
            cleanupStreamSession(sessionId);
          });

        return { sessionId, streamed: true };
      } catch (err) {
        log.error(
          "Error starting streamed parse:",
          err instanceof Error ? err.message : String(err),
        );
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        startingStreams.delete(event.sender.id);
      }
    },
  );

  ipcMain.handle(
    "logs:parsePaths",
    async (event, filePaths: string[]): Promise<ParseResult> => {
      try {
        const { parsePaths, parsePathsAsync } = getParsers();

        // Yield before heavy parsing to keep UI responsive
        await yieldToEventLoop();

        // Bevorzuge die async-parallele Variante (non-blocking I/O,
        // mehrere Dateien werden parallel gelesen). Fallback auf
        // synchrone Variante, falls Parser-Modul älter ist.
        const entries: LogEntry[] = parsePathsAsync
          ? await parsePathsAsync(filePaths)
          : parsePaths(filePaths);

        // Yield after parsing before processing results
        await yieldToEventLoop();

        // Log parsing summary
        log.info(
          `[parse] Parsed ${entries.length} entries from ${filePaths.length} file(s)`,
        );

        // Log large message info if any
        const largeEntries = entries.filter((e: LogEntry) => e._truncated);
        if (largeEntries.length > 0) {
          log.info(
            `[parse] ${largeEntries.length} entries with large messages (truncated for display)`,
          );
        }

        return {
          ok: true,
          entries: await entryPayloadStore.prepare(event.sender, entries),
        };
      } catch (err) {
        log.error(
          "Error parsing paths:",
          err instanceof Error ? err.message : String(err),
        );
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  ipcMain.handle(
    "logs:parseRaw",
    async (event, files: DroppedFile[]): Promise<ParseResult> => {
      let admittedSenderId: number | undefined;
      try {
        if (!Array.isArray(files) || !files.length)
          return { ok: true, entries: [] };

        if (enqueueWatchEntries) {
          if (
            startingStreams.has(event.sender.id) ||
            startingStreams.size + streamSessions.size >= 16 ||
            Array.from(streamSessions.values()).some(
              (session) => session.sender === event.sender,
            )
          ) {
            return {
              ok: false,
              error:
                "Stream admission capacity exceeded; finish or cancel the current import",
            };
          }
          admittedSenderId = event.sender.id;
          startingStreams.add(admittedSenderId);
        }
        const { parseJsonFile, parseTextLines } = getParsers();
        const all: LogEntry[] = [];
        const deliver = async (entries: LogEntry[]): Promise<void> => {
          if (enqueueWatchEntries) {
            for (const batch of boundedImportBatches(
              entries,
              STREAM_PARSE_CHUNK_SIZE,
            )) {
              await enqueueWatchEntries(batch, event.sender.id, "import");
            }
          } else {
            for (const entry of entries) all.push(entry);
          }
        };

        for (const f of files) {
          // Yield between files to keep UI responsive
          await yieldToEventLoop();

          const name = String(f?.name || "");
          const enc = String(f?.encoding || "utf8");
          const data = String(f?.data || "");
          const ext = path.extname(name).toLowerCase();
          if (!name || !data) continue;
          if (ext === ".zip") {
            const buf = Buffer.from(data, enc === "base64" ? "base64" : "utf8");
            const ZipClass = getAdmZip();
            const zip = new ZipClass(buf);
            for (const zEntry of zip.getEntries() as ZipEntry[]) {
              const ename = zEntry.entryName;
              const eext = path.extname(ename).toLowerCase();
              if (
                !zEntry.isDirectory &&
                (eext === ".log" ||
                  eext === ".json" ||
                  eext === ".jsonl" ||
                  eext === ".ndjson" ||
                  eext === ".txt")
              ) {
                // Yield between zip entries for large archives
                await yieldToEventLoop();

                const text = zEntry.getData().toString("utf8");
                const parsed: LogEntry[] =
                  eext === ".json"
                    ? parseJsonFile(ename, text)
                    : parseTextLines(ename, text);
                for (const e of parsed) {
                  e.source = `${name}::${ename}`;
                }
                await deliver(parsed);
              }
            }
          } else if (ext === ".json") {
            const entries: LogEntry[] = parseJsonFile(name, data);
            await deliver(entries);
          } else {
            const entries: LogEntry[] = parseTextLines(name, data);
            await deliver(entries);
          }
        }
        return {
          ok: true,
          entries: await entryPayloadStore.prepare(event.sender, all),
        };
      } catch (err) {
        log.error(
          "Error parsing raw drops:",
          err instanceof Error ? err.message : String(err),
        );
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        if (admittedSenderId !== undefined) {
          startingStreams.delete(admittedSenderId);
        }
      }
    },
  );

  // TCP handlers
  ipcMain.on("tcp:start", (event, { port }: { port: number }) => {
    const owner = getLiveOwner(event.sender);
    const generation = owner.generation;
    void trackStart(
      owner,
      serializeTcp(async () => {
        let reserved = false;
        try {
          if (!canIngest(owner, generation)) throw new Error(pausedMessage);
          if (featureFlags && !featureFlags.isEnabled("TCP_SERVER")) {
            const reason = featureFlags.getDisableReason("TCP_SERVER");
            const message = t("main.errors.tcpDisabled");
            throw new Error(reason ? `${message}: ${reason}` : message);
          }
          if (
            owner.windowId === null ||
            sharedApi.getWindowCanTcpControl?.(owner.windowId) === false
          ) {
            throw new Error(t("main.errors.tcpWindowNotAllowed"));
          }
          const currentStatus = networkService.getTcpStatus();
          if (currentStatus.running) {
            sendTcpStatus(owner, {
              ...currentStatus,
              ok: false,
              message: "TCP server already running",
            });
            return;
          }
          // Reserve routing before listen() can accept the first connection.
          sharedApi.setTcpOwnerWindowId?.(owner.windowId);
          reserved = true;
          const status = await networkService.startTcpServer(port);
          if (!canIngest(owner, generation)) {
            await stopOwnedTcp(owner);
            throw new Error(pausedMessage);
          }
          if (!status.ok) {
            if (ownsTcp(owner)) sharedApi.setTcpOwnerWindowId?.(null);
          } else if (settingsService.get().tcpPort !== port) {
            settingsService.update({ tcpPort: port });
            void settingsService.save();
          }
          sendTcpStatus(owner, status);
          updateAppMenu();
          updateWindowTitles();
        } catch (error) {
          let message = error instanceof Error ? error.message : String(error);
          if (reserved && ownsTcp(owner)) {
            try {
              await stopOwnedTcp(owner);
            } catch (stopError) {
              message += `; TCP stop failed: ${
                stopError instanceof Error
                  ? stopError.message
                  : String(stopError)
              }`;
            }
          }
          log.error("Error starting TCP server:", message);
          sendTcpStatus(owner, {
            ok: false,
            message,
            running: ownsTcp(owner) && networkService.getTcpStatus().running,
          });
        }
      }),
    );
  });

  ipcMain.on("tcp:stop", (event) => {
    const owner = getLiveOwner(event.sender);
    void serializeTcp(async () => {
      try {
        if (
          owner.windowId === null ||
          sharedApi.getWindowCanTcpControl?.(owner.windowId) === false
        ) {
          throw new Error(t("main.errors.tcpWindowNotAllowed"));
        }
        if (!ownsTcp(owner)) {
          throw new Error("TCP server is not owned by this window");
        }
        await stopOwnedTcp(owner);
      } catch (error) {
        sendTcpStatus(owner, {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
          running: ownsTcp(owner) && networkService.getTcpStatus().running,
        });
      }
    });
  });

  // HTTP handlers
  ipcMain.handle(
    "http:loadOnce",
    async (event, url: string): Promise<ParseResult> => {
      // Check if HTTP_POLLING feature is enabled
      if (featureFlags && !featureFlags.isEnabled("HTTP_POLLING")) {
        const reason = featureFlags.getDisableReason("HTTP_POLLING");
        const msg = t("main.errors.httpDisabled");
        return {
          ok: false,
          error: reason ? `${msg}: ${reason}` : msg,
        };
      }
      // Deliver to the requesting window through the ACK-backed append pipeline,
      // not as one giant invoke result exceeding renderer ingestion admission.
      try {
        const result = await networkService.httpLoadOnce(
          url,
          enqueueWatchEntries
            ? (entries) =>
                enqueueWatchEntries(entries, event.sender.id, "import")
            : undefined,
        );
        if (result.ok && result.entries?.length) {
          result.entries = await entryPayloadStore.prepare(
            event.sender,
            result.entries,
          );
        }
        return result;
      } catch (error) {
        log.error("Loading HTTP logs failed:", error);
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );

  ipcMain.handle(
    "http:startPoll",
    async (
      event,
      { url, intervalSec }: { url: string; intervalSec: number },
    ) => {
      const owner = getLiveOwner(event.sender);
      const generation = owner.generation;
      if (!canIngest(owner, generation))
        return { ok: false, error: pausedMessage };
      // Check if HTTP_POLLING feature is enabled
      if (featureFlags && !featureFlags.isEnabled("HTTP_POLLING")) {
        const reason = featureFlags.getDisableReason("HTTP_POLLING");
        const msg = t("main.errors.httpDisabled");
        return {
          ok: false,
          error: reason ? `${msg}: ${reason}` : msg,
        };
      }
      const consume = consumeHttpPollEntries ?? enqueueWatchEntries;
      let terminalError: Error | undefined;
      return await trackStart(
        owner,
        (async () => {
          try {
            const result = await networkService.httpStartPoll(
              url,
              intervalSec,
              (id, error) => {
                terminalError = error;
                owner.polls.delete(id);
                try {
                  if (!event.sender.isDestroyed())
                    event.sender.send("http:pollError", {
                      id,
                      url,
                      error: error.message,
                    });
                } catch (notificationError) {
                  log.warn(
                    "[http:poll] Failure notification failed:",
                    notificationError,
                  );
                }
              },
              consume
                ? async (entries) => {
                    if (!canIngest(owner, generation))
                      throw new Error(pausedMessage);
                    await consume(entries, event.sender.id);
                  }
                : undefined,
            );
            if (terminalError)
              return { ok: false, error: terminalError.message };
            if (result.ok && result.id !== undefined) {
              owner.polls.set(result.id, url);
              if (!canIngest(owner, generation)) {
                const stopped = stopOwnedPoll(owner, result.id);
                return {
                  ok: false,
                  error: stopped.ok
                    ? pausedMessage
                    : `${pausedMessage} HTTP stop failed: ${stopped.error}`,
                };
              }
            }
            return result;
          } catch (error) {
            return {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        })(),
      );
    },
  );

  ipcMain.handle("http:stopPoll", (event, id: number) => {
    try {
      const owner = liveOwners.get(event.sender.id);
      return owner
        ? stopOwnedPoll(owner, id)
        : { ok: false, error: "HTTP poller is not owned by this window" };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  // HTTP insecure SSL handler
  ipcMain.handle(
    "http:setAllowInsecureSSL",
    (_event, allow: boolean): { ok: boolean } => {
      networkService.setAllowInsecureSSL(allow);
      return { ok: true };
    },
  );

  ipcMain.handle("http:getAllowInsecureSSL", (): boolean => {
    return networkService.getAllowInsecureSSL();
  });

  // Elasticsearch handler
  ipcMain.handle(
    "elastic:search",
    async (event, opts: ElasticSearchOptions): Promise<ParseResult> => {
      // Check if ELASTICSEARCH feature is enabled
      if (featureFlags && !featureFlags.isEnabled("ELASTICSEARCH")) {
        const reason = featureFlags.getDisableReason("ELASTICSEARCH");
        const msg = t("main.errors.elasticDisabled");
        return {
          ok: false,
          error: reason ? `${msg}: ${reason}` : msg,
        };
      }

      try {
        const settings = settingsService.get();
        const { fetchElasticPitPage } = getParsers();

        const url = opts.url || settings.elasticUrl || "";
        const requestedSize = Number(
          opts.size ?? settings.elasticSize ?? DEFAULT_SETTINGS.elasticSize,
        );
        // One producer page must fit the renderer's sequential admission unit.
        const pageSize = Math.max(
          1,
          Math.min(
            IPC_BATCH_SIZE,
            Number.isFinite(requestedSize) ? requestedSize : 1000,
          ),
        );

        const user = settings.elasticUser;
        const pass =
          !opts.auth && user && settings.elasticPassEnc
            ? await settingsService.decryptSecret(settings.elasticPassEnc)
            : undefined;

        const mergedOpts: ElasticSearchOptions = {
          ...opts,
          url,
          size: pageSize,
          auth:
            opts.auth ??
            (user && pass
              ? { type: "basic", username: user, password: pass }
              : undefined),
          // defaults for PIT/retries
          keepAlive: opts.keepAlive || "5m",
          trackTotalHits: opts.trackTotalHits ?? false,
          timeoutMs: opts.timeoutMs ?? 45000,
          maxRetries: opts.maxRetries ?? 4,
          backoffBaseMs: opts.backoffBaseMs ?? 300,
        } as ElasticSearchOptions;

        if (!mergedOpts.url) {
          return {
            ok: false,
            error: t("main.errors.elasticUrlNotConfigured"),
          };
        }

        // Vorab: finale Request-URL (Basis + _search) für Logging berechnen
        const base = String(mergedOpts.url).replace(/\/$/, "");
        const fullUrl = `${base}/_search`;

        // Outgoing Request ins Log schreiben (ohne Secrets)
        const mode: "relative" | "absolute" = mergedOpts.duration
          ? "relative"
          : "absolute";
        log.info("[elastic:search] request", {
          url: mergedOpts.url,
          fullUrl,
          index: mergedOpts.index ?? "_all",
          size: mergedOpts.size,
          sort: mergedOpts.sort,
          mode,
          from: mergedOpts.from,
          to: mergedOpts.to,
          application_name: mergedOpts.application_name,
          logger: mergedOpts.logger,
          level: mergedOpts.level,
          environment: mergedOpts.environment,
          allowInsecureTLS: !!mergedOpts.allowInsecureTLS,
          searchAfter: Array.isArray(mergedOpts.searchAfter)
            ? mergedOpts.searchAfter
            : undefined,
          pitSessionId: mergedOpts.pitSessionId || undefined,
          keepAlive: mergedOpts.keepAlive,
          trackTotalHits: mergedOpts.trackTotalHits,
        });

        const page = await fetchElasticPitPage(mergedOpts);

        return {
          ok: true,
          entries: await entryPayloadStore.prepare(event.sender, page.entries),
          hasMore: page.hasMore,
          nextSearchAfter: page.nextSearchAfter,
          total: page.total == null ? undefined : page.total,
          pitSessionId: page.pitSessionId,
        } as ParseResult;
      } catch (err) {
        try {
          // Wenn möglich, URL im Fehler mitloggen (ohne Credentials)
          const u = (
            opts?.url ||
            settingsService.get()?.elasticUrl ||
            ""
          ).toString();
          const base = u ? u.replace(/\/$/, "") : "";
          const fullUrl = base ? `${base}/_search` : "";
          log.error("[elastic:search] failed", {
            message: err instanceof Error ? err.message : String(err),
            url: u || undefined,
            fullUrl: fullUrl || undefined,
          });
        } catch {
          // ignore logging issues
        }
        log.error(
          "Elasticsearch search failed:",
          err instanceof Error ? err.message : String(err),
        );
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  // Explizites PIT-Schließen
  ipcMain.handle("elastic:closePit", async (_event, sessionId: string) => {
    try {
      const { closeElasticPitSession } = getParsers();
      await closeElasticPitSession(String(sessionId || ""));
      return { ok: true };
    } catch (err) {
      log.warn(
        "elastic:closePit failed:",
        err instanceof Error ? err.message : String(err),
      );
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  // Error logging from renderer
  ipcMain.handle("logError", (_event, errorData: Record<string, unknown>) => {
    try {
      const errData = errorData as Record<
        string,
        Record<string, unknown> | string
      >;
      log.error("[renderer] Error caught by ErrorBoundary:", {
        error: errData.error,
        errorInfo: errData.errorInfo,
        timestamp: errData.timestamp,
      });
      return { ok: true };
    } catch (err) {
      log.warn(
        "logError handler failed:",
        err instanceof Error ? err.message : String(err),
      );
      return { ok: false };
    }
  });

  // FeatureFlags handlers
  ipcMain.handle("featureFlags:getAll", () => {
    if (!featureFlags) {
      return { features: {}, stats: { total: 0, enabled: 0, disabled: 0 } };
    }
    const allFeatures = featureFlags.getAllFeatures();
    const featuresObj: Record<string, { enabled: boolean; reason?: string }> =
      {};
    for (const [key, value] of allFeatures) {
      featuresObj[key] = value;
    }
    return {
      features: featuresObj,
      stats: featureFlags.getStats(),
    };
  });

  ipcMain.handle("featureFlags:isEnabled", (_event, feature: string) => {
    return featureFlags?.isEnabled(feature) ?? true;
  });

  ipcMain.handle(
    "featureFlags:disable",
    (_event, { feature, reason }: { feature: string; reason?: string }) => {
      if (featureFlags) {
        return featureFlags.disable(feature, reason)
          ? { ok: true }
          : { ok: false, error: t("main.errors.featureFlagUnknown") };
      }
      return { ok: false, error: t("main.errors.featureFlagsNotAvailable") };
    },
  );

  ipcMain.handle("featureFlags:enable", (_event, feature: string) => {
    if (featureFlags) {
      return featureFlags.enable(feature)
        ? { ok: true }
        : { ok: false, error: t("main.errors.featureFlagUnknown") };
    }
    return { ok: false, error: t("main.errors.featureFlagsNotAvailable") };
  });

  ipcMain.handle("featureFlags:resetAll", () => {
    if (featureFlags) {
      featureFlags.resetAll();
      return { ok: true };
    }
    return { ok: false, error: t("main.errors.featureFlagsNotAvailable") };
  });

  // App relaunch handler
  ipcMain.handle("app:relaunch", async () => {
    log.info("[app] Relaunch requested by renderer");
    try {
      await onBeforeRelaunch?.();
    } catch (error) {
      log.error("[app] File logging flush failed before relaunch:", error);
    }
    app.relaunch();
    app.exit(0);
    return { ok: true };
  });

  // ============================================================================
  // Filter UtilityProcess Handler (Electron 40+)
  // ============================================================================

  // Lazy import to avoid loading FilterService at startup
  let _filterService: import("../services/FilterService").FilterService | null =
    null;

  function getFilterServiceLazy(): import("../services/FilterService").FilterService {
    if (!_filterService) {
      // Dynamic import to defer loading
      const { getFilterService } =
        require("../services/FilterService") as typeof import("../services/FilterService");
      _filterService = getFilterService();
    }
    return _filterService;
  }

  /**
   * Filter entries using UtilityProcess for better performance
   * Falls back to returning empty result on error
   */
  ipcMain.handle(
    "filter:entries",
    async (
      _event,
      {
        entries,
        options,
      }: {
        entries: unknown[];
        options: {
          stdFiltersEnabled: boolean;
          filter: {
            level: string;
            logger: string;
            thread: string;
            message: string;
          };
          onlyMarked: boolean;
          dcFilterEnabled: boolean;
          dcFilterEntries: Array<{
            key: string;
            value: string;
            active: boolean;
          }>;
          timeFilterEnabled: boolean;
          timeFilterFrom?: string;
          timeFilterTo?: string;
        };
      },
    ) => {
      try {
        const filterService = getFilterServiceLazy();
        const result = await filterService.filter(entries, options);
        return {
          ok: true,
          filteredIndices: result.filteredIndices,
          stats: result.stats,
        };
      } catch (error) {
        log.warn(
          "[filter] UtilityProcess filter failed, returning empty result:",
          error instanceof Error ? error.message : String(error),
        );
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          filteredIndices: [],
          stats: {
            total: entries.length,
            passed: 0,
            rejectedByOnlyMarked: 0,
            rejectedByLevel: 0,
            rejectedByLogger: 0,
            rejectedByThread: 0,
            rejectedByMessage: 0,
            rejectedByTime: 0,
            rejectedByDC: 0,
          },
        };
      }
    },
  );

  /**
   * Check if UtilityProcess filter is available
   */
  ipcMain.handle("filter:isAvailable", () => {
    try {
      const filterService = getFilterServiceLazy();
      return { ok: true, available: filterService.isAvailable() };
    } catch {
      return { ok: true, available: false };
    }
  });

  // ============================================================================
  // Filter Profiles – file-based persistence (shared across all processes)
  // ============================================================================

  const resolveProfilesPath = (): string => {
    const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
    if (portableDir && portableDir.length) {
      return path.join(portableDir, "data", "filter-profiles.json");
    }
    return path.join(app.getPath("userData"), "filter-profiles.json");
  };

  ipcMain.handle("filterProfiles:getAll", () => {
    try {
      const filePath = resolveProfilesPath();
      if (!fs.existsSync(filePath)) {
        return { ok: true, profiles: [] };
      }
      const raw = fs.readFileSync(filePath, "utf8");
      const profiles = JSON.parse(raw);
      return { ok: true, profiles: Array.isArray(profiles) ? profiles : [] };
    } catch (e) {
      log.warn(
        "[filterProfiles] Failed to load profiles:",
        e instanceof Error ? e.message : String(e),
      );
      return { ok: false, profiles: [], error: String(e) };
    }
  });

  ipcMain.handle("filterProfiles:save", (_event, profiles: unknown[]) => {
    try {
      const filePath = resolveProfilesPath();
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(filePath, JSON.stringify(profiles, null, 2), "utf8");

      // Notify all OTHER windows that profiles changed
      const senderWc = _event.sender;
      for (const win of BrowserWindow.getAllWindows()) {
        try {
          if (
            !win.isDestroyed() &&
            win.webContents &&
            !win.webContents.isDestroyed() &&
            win.webContents.id !== senderWc.id
          ) {
            win.webContents.send("filterProfiles:changed");
          }
        } catch {
          // ignore
        }
      }

      return { ok: true };
    } catch (e) {
      log.error(
        "[filterProfiles] Failed to save profiles:",
        e instanceof Error ? e.message : String(e),
      );
      return { ok: false, error: String(e) };
    }
  });

  // ============================================================================
  // Alert Rules – file-based persistence (analogous to filterProfiles)
  // ============================================================================
  const resolveAlertRulesPath = (): string => {
    const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
    if (portableDir && portableDir.length) {
      return path.join(portableDir, "data", "alert-rules.json");
    }
    return path.join(app.getPath("userData"), "alert-rules.json");
  };

  ipcMain.handle("alertRules:getAll", () => {
    try {
      const filePath = resolveAlertRulesPath();
      if (!fs.existsSync(filePath)) {
        return { ok: true, rules: [] };
      }
      const raw = fs.readFileSync(filePath, "utf8");
      const rules: unknown = JSON.parse(raw);
      return { ok: true, rules: Array.isArray(rules) ? rules : [] };
    } catch (e) {
      log.warn(
        "[alertRules] Failed to load rules:",
        e instanceof Error ? e.message : String(e),
      );
      return { ok: false, rules: [], error: String(e) };
    }
  });

  ipcMain.handle("alertRules:save", (_event, rules: unknown[]) => {
    try {
      const filePath = resolveAlertRulesPath();
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(filePath, JSON.stringify(rules, null, 2), "utf8");

      // Notify all OTHER windows (multi-window sync, like filterProfiles)
      const senderWc = _event.sender;
      for (const win of BrowserWindow.getAllWindows()) {
        try {
          if (
            !win.isDestroyed() &&
            win.webContents &&
            !win.webContents.isDestroyed() &&
            win.webContents.id !== senderWc.id
          ) {
            win.webContents.send("alertRules:changed");
          }
        } catch {
          // ignore
        }
      }
      return { ok: true };
    } catch (e) {
      log.error(
        "[alertRules] Failed to save rules:",
        e instanceof Error ? e.message : String(e),
      );
      return { ok: false, error: String(e) };
    }
  });

  /**
   * Show a native OS notification.
   * Falls back to a no-op (returns ok:false) if notifications are not supported.
   */
  ipcMain.handle(
    "notification:show",
    (
      _event,
      args: {
        title: string;
        body: string;
        severity?: "info" | "warning" | "critical";
      },
    ) => {
      try {
        if (!ElectronNotification.isSupported()) {
          return { ok: false, error: "notifications not supported" };
        }
        const n = new ElectronNotification({
          title: String(args?.title ?? "Lumberjack"),
          body: String(args?.body ?? ""),
          urgency:
            args?.severity === "critical"
              ? "critical"
              : args?.severity === "warning"
                ? "normal"
                : "low",
          silent: args?.severity === "info",
        });
        // Focus the originating window when the notification is clicked.
        n.on("click", () => {
          try {
            const win = BrowserWindow.fromWebContents(_event.sender);
            if (win && !win.isDestroyed()) {
              if (win.isMinimized()) win.restore();
              win.focus();
            }
          } catch {
            // ignore
          }
        });
        n.show();
        return { ok: true };
      } catch (e) {
        log.warn(
          "[notification] failed:",
          e instanceof Error ? e.message : String(e),
        );
        return { ok: false, error: String(e) };
      }
    },
  );

  // ============================================================================
  // Sprint 5 – C3: Tail/Watch mode for log files
  // ============================================================================
  /**
   * Send watcher status updates (started/stopped/rotated/error) to the owning
   * window so the renderer can show toasts and keep its watcher list in sync.
   */
  function emitWatchStatus(
    senderId: number,
    payload: {
      type: "started" | "stopped" | "rotated" | "error" | "lines";
      id: number;
      filePath: string;
      lineCount?: number;
      message?: string;
    },
  ): void {
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        if (
          !win.isDestroyed() &&
          win.webContents &&
          !win.webContents.isDestroyed() &&
          win.webContents.id === senderId
        ) {
          win.webContents.send("watch:status", payload);
          break;
        }
      } catch {
        // ignore
      }
    }
  }

  ipcMain.handle(
    "watch:start",
    (
      event,
      args: {
        filePath: string;
        emitInitial?: boolean;
        pollIntervalMs?: number;
      },
    ) => {
      try {
        const owner = getLiveOwner(event.sender);
        const generation = owner.generation;
        if (!canIngest(owner, generation))
          return { ok: false, error: pausedMessage };
        if (!args?.filePath || typeof args.filePath !== "string") {
          return { ok: false, error: "filePath required" };
        }
        const senderId = event.sender.id;
        const { parseTextLines } = getParsers();
        const fileName = path.basename(args.filePath);

        const watcher = watchManager.start(
          args.filePath,
          {
            onLines: async (lines: string[]) => {
              if (
                lines.length === 0 ||
                !canIngest(owner, generation) ||
                !owner.watchers.has(watcher.id)
              )
                return;
              try {
                const data = lines.join("\n");
                const entries = parseTextLines(fileName, data);
                if (entries.length > 0 && enqueueWatchEntries) {
                  await enqueueWatchEntries(entries, senderId);
                }
                if (
                  !canIngest(owner, generation) ||
                  !owner.watchers.has(watcher.id)
                )
                  return;
                emitWatchStatus(senderId, {
                  type: "lines",
                  id: watcher.id,
                  filePath: args.filePath,
                  lineCount: lines.length,
                });
              } catch (e) {
                log.warn(
                  "[watch] parse failed:",
                  e instanceof Error ? e.message : String(e),
                );
                throw e;
              }
            },
            onError: (err: Error) => {
              owner.watchers.delete(watcher.id);
              if (!canIngest(owner, generation)) return;
              emitWatchStatus(senderId, {
                type: "error",
                id: watcher.id,
                filePath: args.filePath,
                message: err.message,
              });
            },
            onRotated: () => {
              if (
                !canIngest(owner, generation) ||
                !owner.watchers.has(watcher.id)
              )
                return;
              emitWatchStatus(senderId, {
                type: "rotated",
                id: watcher.id,
                filePath: args.filePath,
              });
            },
          },
          {
            emitInitial: !!args.emitInitial,
            pollIntervalMs: args.pollIntervalMs,
          },
        );

        owner.watchers.set(watcher.id, args.filePath);
        emitWatchStatus(senderId, {
          type: "started",
          id: watcher.id,
          filePath: args.filePath,
        });
        return { ok: true, id: watcher.id, filePath: args.filePath };
      } catch (e) {
        log.warn(
          "[watch] start failed:",
          e instanceof Error ? e.message : String(e),
        );
        return { ok: false, error: String(e) };
      }
    },
  );

  ipcMain.handle("watch:stop", (event, args: { id: number }) => {
    try {
      const owner = liveOwners.get(event.sender.id);
      return owner
        ? stopOwnedWatcher(owner, args?.id)
        : { ok: false, error: "File watcher is not owned by this window" };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  ipcMain.handle("watch:list", (event) => {
    const owner = liveOwners.get(event.sender.id);
    return {
      ok: true,
      watchers: watchManager
        .list()
        .filter((watcher) => owner?.watchers.has(watcher.id)),
    };
  });

  // Stop all watchers when the app quits.
  app.on("before-quit", () => {
    try {
      watchManager.stopAll();
      for (const owner of liveOwners.values()) owner.watchers.clear();
    } catch {
      // ignore
    }
  });

  // ============================================================================
  // HTTP Tail – incremental Range-based polling for endpoints like
  // Spring Boot Actuator's `/actuator/logfile`.
  // ============================================================================
  function emitHttpTailStatus(
    senderId: number,
    payload: HttpTailStatusPayload,
  ): void {
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        if (
          !win.isDestroyed() &&
          win.webContents &&
          !win.webContents.isDestroyed() &&
          win.webContents.id === senderId
        ) {
          win.webContents.send("httpTail:status", payload);
          break;
        }
      } catch {
        // ignore
      }
    }
  }

  ipcMain.handle(
    "httpTail:start",
    (
      event,
      args: {
        url: string;
        intervalMs?: number;
        emitInitial?: boolean;
        headers?: Record<string, string>;
        allowInsecureSSL?: boolean;
      },
    ) => {
      try {
        const owner = getLiveOwner(event.sender);
        const generation = owner.generation;
        if (!canIngest(owner, generation))
          return { ok: false, error: pausedMessage };
        if (!args?.url || typeof args.url !== "string") {
          return { ok: false, error: "url required" };
        }
        const senderId = event.sender.id;
        const { parseTextLines, parseJsonFile } = getParsers();
        // Best-effort source label (host + last path segment).
        let source = args.url;
        try {
          const u = new URL(args.url);
          const last = u.pathname.split("/").filter(Boolean).pop() ?? "log";
          source = `${u.host}/${last}`;
        } catch {
          // fall through
        }

        const tail = httpTailManager.start(
          args.url,
          {
            onLines: async (lines: string[]) => {
              if (
                lines.length === 0 ||
                !canIngest(owner, generation) ||
                !owner.tails.has(tail.id)
              )
                return;
              try {
                // Only a single JSON *array* must be parsed as one unit – it
                // cannot be split by lines. NDJSON (one JSON object per line,
                // starts with "{") is handled by parseTextLines, which tries
                // JSON per line, so it can be chunked exactly like plain text
                // and must NOT take the single-parse path (that would block the
                // main process and freeze the app on large initial loads).
                const isJsonArray = isJsonArrayLinePayload(lines);

                if (
                  isJsonArray ||
                  lines.length <= HTTP_TAIL_PARSE_CHUNK_LINES
                ) {
                  // Small chunk (normal tailing tick) or a JSON array document
                  // that must be parsed as a single unit.
                  const data = lines.join("\n");
                  const entries = isJsonArray
                    ? parseJsonFile(source, data)
                    : parseTextLines(source, data);
                  if (entries.length > 0 && enqueueWatchEntries) {
                    await enqueueWatchEntries(entries, senderId);
                  }
                } else {
                  // Large initial payload ("load existing content first") of
                  // plain text OR NDJSON. parseTextLines treats every line
                  // independently (and parses per-line JSON), so we can safely
                  // split the work into line-chunks and yield to the event loop
                  // between them. This keeps the main process responsive (so the
                  // user can still open files/zips while a tail is active)
                  // instead of freezing on one giant parse.
                  //
                  // Each parsed chunk is enqueued (and flushed by main.ts)
                  // immediately, so the content streams into the renderer
                  // progressively instead of appearing all at once after a
                  // multi-second parse. Because main.ts drains the buffer right
                  // after every enqueue, the per-call backpressure invariant
                  // still holds and no chunk is ever dropped.
                  for (
                    let i = 0;
                    i < lines.length;
                    i += HTTP_TAIL_PARSE_CHUNK_LINES
                  ) {
                    if (
                      !canIngest(owner, generation) ||
                      !owner.tails.has(tail.id)
                    )
                      return;
                    const slice = lines.slice(
                      i,
                      i + HTTP_TAIL_PARSE_CHUNK_LINES,
                    );
                    const part = parseTextLines(source, slice.join("\n"));
                    if (part.length > 0 && enqueueWatchEntries) {
                      await enqueueWatchEntries(part, senderId);
                    }
                    if (
                      !canIngest(owner, generation) ||
                      !owner.tails.has(tail.id)
                    )
                      return;
                    // Report incremental progress so the UI status reflects the
                    // streaming load rather than a single end-of-parse jump.
                    emitHttpTailStatus(senderId, {
                      type: "lines",
                      id: tail.id,
                      url: args.url,
                      lineCount: slice.length,
                    });
                    // An acknowledged renderer write already yields naturally.
                    // Keep the explicit yield only when no append sink exists.
                    if (
                      !enqueueWatchEntries &&
                      i + HTTP_TAIL_PARSE_CHUNK_LINES < lines.length
                    ) {
                      await yieldToEventLoop();
                    }
                  }
                  return;
                }
                if (!canIngest(owner, generation) || !owner.tails.has(tail.id))
                  return;
                emitHttpTailStatus(senderId, {
                  type: "lines",
                  id: tail.id,
                  url: args.url,
                  lineCount: lines.length,
                });
              } catch (e) {
                log.warn(
                  "[httpTail] parse failed:",
                  e instanceof Error ? e.message : String(e),
                );
                throw e;
              }
            },
            onError: (err: Error) => {
              // Terminal tail errors stop the manager immediately after this callback.
              queueMicrotask(() => {
                if (
                  !httpTailManager
                    .list()
                    .some((active) => active.id === tail.id)
                )
                  owner.tails.delete(tail.id);
              });
              if (!canIngest(owner, generation)) return;
              emitHttpTailStatus(senderId, {
                type: "error",
                id: tail.id,
                url: args.url,
                message: err.message,
              });
            },
            onRotated: () => {
              if (!canIngest(owner, generation) || !owner.tails.has(tail.id))
                return;
              emitHttpTailStatus(senderId, {
                type: "rotated",
                id: tail.id,
                url: args.url,
              });
            },
            onProgress: (p) => {
              if (!canIngest(owner, generation) || !owner.tails.has(tail.id))
                return;
              emitHttpTailStatus(senderId, {
                type: "progress",
                id: tail.id,
                url: args.url,
                offset: p.offset,
                total: p.total,
              });
            },
            onBackpressure: (state) => {
              if (!canIngest(owner, generation) || !owner.tails.has(tail.id))
                return;
              emitHttpTailStatus(senderId, {
                type: state.paused ? "paused" : "resumed",
                id: tail.id,
                url: args.url,
                paused: state.paused,
                intervalMs: state.intervalMs,
              });
            },
            onScheduled: (state) => {
              if (!canIngest(owner, generation) || !owner.tails.has(tail.id))
                return;
              emitHttpTailStatus(senderId, {
                type: "scheduled",
                id: tail.id,
                url: args.url,
                nextPollAt: state.nextPollAt,
                intervalMs: state.intervalMs,
              });
            },
            onTransferMode: (transferMode) => {
              if (!canIngest(owner, generation) || !owner.tails.has(tail.id))
                return;
              emitHttpTailStatus(senderId, {
                type: "transfer-mode",
                id: tail.id,
                url: args.url,
                transferMode,
              });
            },
          },
          {
            intervalMs: args.intervalMs,
            emitInitial: !!args.emitInitial,
            headers: args.headers,
            allowInsecureSSL: !!args.allowInsecureSSL,
          },
        );

        owner.tails.set(tail.id, args.url);
        emitHttpTailStatus(senderId, {
          type: "started",
          id: tail.id,
          url: args.url,
        });
        return { ok: true, id: tail.id, url: args.url };
      } catch (e) {
        log.warn(
          "[httpTail] start failed:",
          e instanceof Error ? e.message : String(e),
        );
        return { ok: false, error: String(e) };
      }
    },
  );

  ipcMain.handle("httpTail:stop", (event, args: { id: number }) => {
    try {
      const owner = liveOwners.get(event.sender.id);
      return owner
        ? stopOwnedTail(owner, args?.id)
        : { ok: false, error: "HTTP tail is not owned by this window" };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  ipcMain.handle("httpTail:list", (event) => {
    const owner = liveOwners.get(event.sender.id);
    return {
      ok: true,
      tails: httpTailManager.list().filter((tail) => owner?.tails.has(tail.id)),
    };
  });

  ipcMain.handle("httpTail:getAuthHeader", async () => {
    try {
      const settings = settingsService.get();
      return {
        ok: true,
        authHeader: await settingsService.decryptSecret(
          settings.httpAuthHeaderEnc || "",
        ),
      };
    } catch (e) {
      return { ok: false, authHeader: "", error: String(e) };
    }
  });

  app.on("before-quit", () => {
    try {
      httpTailManager.stopAll();
      for (const owner of liveOwners.values()) owner.tails.clear();
    } catch {
      // ignore
    }
  });
}
