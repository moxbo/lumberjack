/**
 * FileWatcher – tail-style log watching.
 *
 * Watches a file with `fs.watchFile` (poll-based, robust across editors and
 * filesystems) and reads only newly-appended bytes since the last read. When
 * a file is replaced or truncated the watcher starts at offset 0 again.
 *
 * Each watcher is independent; the WatchManager keeps a registry per id and
 * delivers new bytes line-by-line to a sink callback.
 */

import * as fs from "fs";
import { StringDecoder } from "string_decoder";

export interface WatcherCallbacks {
  /** Called with newly-arrived raw text lines (without trailing \n). */
  onLines: (lines: string[]) => unknown;
  /** Optional error sink. */
  onError?: (err: Error) => void;
  /** Optional truncation/rotation notification. */
  onRotated?: () => void;
}

export interface WatcherOptions {
  /** Polling interval in ms. Default 500. */
  pollIntervalMs?: number;
  /**
   * If true, the watcher reads the entire current file on start (good for
   * "open file with tail"). If false (default), only new bytes after start
   * will be delivered.
   */
  emitInitial?: boolean;
  /** Hard cap for a single read chunk (bytes). Default 4 MiB. */
  maxReadBytes?: number;
}

export interface ActiveWatcher {
  id: number;
  filePath: string;
  /** Bytes already delivered (next read starts here). */
  offset: number;
  /** Last seen file size – used for truncation detection. */
  lastSize: number;
  /** Device/inode of the last opened file, or null while the path is missing. */
  fileId: string | null;
  /** Buffer for an incomplete trailing line across reads. */
  carry: string;
  /** Decoder that preserves multi-byte UTF-8 chars split across read chunks. */
  decoder: StringDecoder;
  stop: () => void;
}

let _idCounter = 1;

const DEFAULT_POLL_MS = 500;
const DEFAULT_MAX_READ = 4 * 1024 * 1024;

function fileId(stat: fs.BigIntStats): string {
  return `${stat.dev}:${stat.ino}`;
}

export class WatchManager {
  private watchers = new Map<number, ActiveWatcher>();

  /**
   * Start watching `filePath`. Returns the new watcher id.
   * Throws if the path does not exist or is not a regular file.
   */
  start(
    filePath: string,
    cbs: WatcherCallbacks,
    opts: WatcherOptions = {},
  ): ActiveWatcher {
    if (this.watchers.size >= 16)
      throw new Error("File watcher capacity exceeded");
    const stat = fs.statSync(filePath, { bigint: true });
    if (!stat.isFile()) {
      throw new Error("Not a regular file: " + filePath);
    }

    const id = _idCounter++;
    const size = Number(stat.size);
    const watcher: ActiveWatcher = {
      id,
      filePath,
      offset: opts.emitInitial ? 0 : size,
      lastSize: size,
      fileId: fileId(stat),
      carry: "",
      decoder: new StringDecoder("utf8"),
      stop: () => {
        /* will be replaced below */
      },
    };

    const interval = Math.max(50, opts.pollIntervalMs ?? DEFAULT_POLL_MS);
    const maxRead = Math.min(
      DEFAULT_MAX_READ,
      Math.max(64 * 1024, opts.maxReadBytes ?? DEFAULT_MAX_READ),
    );

    let busy = false;
    let stopped = false;
    let pending = false;
    const onChange = (): void => {
      pending = true;
      if (busy || stopped) return;
      busy = true;
      void (async () => {
        while (pending && !stopped) {
          pending = false;
          await this.process(watcher, cbs, maxRead);
        }
      })()
        .catch((err: unknown) => {
          if (stopped) return;
          watcher.stop();
          cbs.onError?.(err instanceof Error ? err : new Error(String(err)));
        })
        .finally(() => {
          busy = false;
        });
    };

    fs.watchFile(filePath, { interval, persistent: true }, onChange);

    watcher.stop = (): void => {
      stopped = true;
      pending = false;
      watcher.carry = "";
      fs.unwatchFile(filePath, onChange);
      this.watchers.delete(id);
    };

    this.watchers.set(id, watcher);

    // If emitInitial is set, kick off a first read immediately so callers see
    // the existing content without waiting for the next poll tick.
    if (opts.emitInitial && size > 0) {
      onChange();
    }

    return watcher;
  }

  stop(id: number): boolean {
    const w = this.watchers.get(id);
    if (!w) return false;
    w.stop();
    return true;
  }

  stopAll(): void {
    for (const w of Array.from(this.watchers.values())) w.stop();
  }

  list(): Array<{ id: number; filePath: string }> {
    return Array.from(this.watchers.values()).map((w) => ({
      id: w.id,
      filePath: w.filePath,
    }));
  }

  /**
   * Read newly-appended bytes (or recover from truncation).
   * Splits the buffered text into complete lines and forwards them.
   */
  private async process(
    w: ActiveWatcher,
    cbs: WatcherCallbacks,
    maxRead: number,
  ): Promise<void> {
    let fd: fs.promises.FileHandle;
    try {
      fd = await fs.promises.open(w.filePath, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // The old file can be renamed before its replacement exists.
      w.fileId = null;
      return;
    }
    try {
      // The pathname may have changed since the poll; stat the handle we actually read.
      const stat = await fd.stat({ bigint: true });
      if (!this.watchers.has(w.id)) return;
      if (!stat.isFile()) throw new Error("Not a regular file: " + w.filePath);
      const id = fileId(stat);
      const size = Number(stat.size);
      if (id !== w.fileId || size < w.lastSize) {
        w.offset = 0;
        w.carry = "";
        w.decoder = new StringDecoder("utf8");
        cbs.onRotated?.();
      }
      w.fileId = id;
      w.lastSize = size;
      // Drain ALL currently-available bytes in maxRead-sized chunks. A single
      // change event (or the initial emit) must fully catch up to this size –
      // otherwise large existing files or big appends would only be partially
      // read, because fs.watchFile does not fire again while the size is stable.
      while (this.watchers.has(w.id) && w.offset < size) {
        const start = w.offset;
        const end = Math.min(size, start + maxRead);
        const length = end - start;
        const buf = Buffer.alloc(length);
        const { bytesRead } = await fd.read(buf, 0, length, start);
        if (bytesRead <= 0) break;
        if (!this.watchers.has(w.id)) return;
        // Decoder keeps any incomplete multi-byte sequence at the chunk boundary.
        const text = w.carry + w.decoder.write(buf.subarray(0, bytesRead));
        const newlineIdx = text.lastIndexOf("\n");
        if (newlineIdx === -1) {
          w.carry = text;
          w.offset = start + bytesRead;
          continue;
        }
        const completePart = text.slice(0, newlineIdx);
        w.carry = text.slice(newlineIdx + 1);
        const lines = completePart
          .split("\n")
          .map((s) => (s.endsWith("\r") ? s.slice(0, -1) : s));
        // Drop empty last item from a trailing newline
        if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
        if (lines.length > 0) await cbs.onLines(lines);
        w.offset = start + bytesRead;
      }
    } finally {
      await fd.close();
    }
  }
}

/** Convenience: split a raw buffer into lines (used by tests). */
export function splitLines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l))
    .filter((_, i, arr) => !(i === arr.length - 1 && arr[i] === ""));
}
