import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { splitLines, WatchManager } from "../FileWatcher";

/**
 * NOTE: fs.watchFile uses polling, so tests need a small wait. We keep these
 * tests narrowly focused on offset/line-splitting/rotation logic.
 */

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

describe("splitLines", () => {
  it("strips trailing CR on each line and drops empty trailing line", () => {
    expect(splitLines("a\nb\r\nc\n")).toEqual(["a", "b", "c"]);
  });
  it("returns single line for input without newline", () => {
    expect(splitLines("only")).toEqual(["only"]);
  });
});

describe("WatchManager", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lumber-watch-"));
  });
  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("delivers only newly-appended lines (no initial emit by default)", async () => {
    const file = path.join(tmpDir, "a.log");
    fs.writeFileSync(file, "old1\nold2\n");

    const received: string[] = [];
    const mgr = new WatchManager();
    const w = mgr.start(
      file,
      { onLines: (lines) => received.push(...lines) },
      { pollIntervalMs: 100 },
    );

    // Append new content
    await delay(150);
    fs.appendFileSync(file, "new1\nnew2\n");
    // Wait for at least one poll cycle
    await delay(400);

    mgr.stop(w.id);
    expect(received).toEqual(["new1", "new2"]);
  });

  it("emits initial content when emitInitial=true", async () => {
    const file = path.join(tmpDir, "b.log");
    fs.writeFileSync(file, "first\nsecond\n");

    const received: string[] = [];
    const mgr = new WatchManager();
    const w = mgr.start(
      file,
      { onLines: (lines) => received.push(...lines) },
      { pollIntervalMs: 100, emitInitial: true },
    );

    // emitInitial triggers an immediate read
    await delay(150);
    mgr.stop(w.id);
    expect(received).toEqual(["first", "second"]);
  });

  it("reads the ENTIRE existing file even when larger than one read chunk", async () => {
    const file = path.join(tmpDir, "big.log");
    // 500 lines; with a tiny maxReadBytes this spans many read chunks.
    const lineCount = 500;
    const content =
      Array.from({ length: lineCount }, (_, i) => `line-${i}`).join("\n") +
      "\n";
    fs.writeFileSync(file, content);

    const received: string[] = [];
    const mgr = new WatchManager();
    const w = mgr.start(
      file,
      { onLines: (lines) => received.push(...lines) },
      { pollIntervalMs: 100, emitInitial: true, maxReadBytes: 64 * 1024 },
    );

    await delay(200);
    mgr.stop(w.id);

    // The static file never changes after start, so the initial emit must
    // drain the whole file in one go – not just the first chunk.
    expect(received).toHaveLength(lineCount);
    expect(received[0]).toBe("line-0");
    expect(received[lineCount - 1]).toBe(`line-${lineCount - 1}`);
  });

  it("keeps multi-byte UTF-8 chars intact across read-chunk boundaries", async () => {
    const file = path.join(tmpDir, "utf8.log");
    // Each line has multi-byte chars; small chunk size forces boundary splits.
    const lineCount = 300;
    const content =
      Array.from({ length: lineCount }, (_, i) => `zeile-${i}-äöü-😀`).join(
        "\n",
      ) + "\n";
    fs.writeFileSync(file, content);

    const received: string[] = [];
    const mgr = new WatchManager();
    const w = mgr.start(
      file,
      { onLines: (lines) => received.push(...lines) },
      { pollIntervalMs: 100, emitInitial: true, maxReadBytes: 64 * 1024 },
    );

    await delay(200);
    mgr.stop(w.id);

    expect(received).toHaveLength(lineCount);
    expect(received[0]).toBe("zeile-0-äöü-😀");
    expect(received[lineCount - 1]).toBe(`zeile-${lineCount - 1}-äöü-😀`);
    // No replacement characters from broken multi-byte sequences.
    expect(received.some((l) => l.includes("\uFFFD"))).toBe(false);
  });

  it("buffers partial lines across reads (no premature emit without newline)", async () => {
    const file = path.join(tmpDir, "c.log");
    fs.writeFileSync(file, "");

    const received: string[] = [];
    const mgr = new WatchManager();
    const w = mgr.start(
      file,
      { onLines: (lines) => received.push(...lines) },
      { pollIntervalMs: 100 },
    );

    fs.appendFileSync(file, "partial");
    await delay(250);
    expect(received).toEqual([]);

    fs.appendFileSync(file, "-rest\n");
    await delay(300);

    mgr.stop(w.id);
    expect(received).toEqual(["partial-rest"]);
  });

  it("delivers an entire large JSON line across read chunks", async () => {
    const file = path.join(tmpDir, "large-json.log");
    const record = { message: "x".repeat(5 * 1024 * 1024), level: "INFO" };
    fs.writeFileSync(file, JSON.stringify(record) + "\nnext\n");
    const received: string[] = [];
    const errors: Error[] = [];
    const mgr = new WatchManager();
    mgr.start(
      file,
      {
        onLines: (lines) => received.push(...lines),
        onError: (error) => errors.push(error),
      },
      { emitInitial: true, maxReadBytes: 64 * 1024 },
    );
    try {
      await vi.waitFor(() => expect(received).toHaveLength(2), {
        timeout: 5000,
      });
      expect(JSON.parse(received[0]!)).toEqual(record);
      expect(received[1]).toBe("next");
      expect(errors).toEqual([]);
    } finally {
      mgr.stopAll();
    }
  });

  it("detects truncation and notifies via onRotated", async () => {
    const file = path.join(tmpDir, "d.log");
    fs.writeFileSync(file, "before-rotation\n");

    const received: string[] = [];
    let rotated = 0;
    const mgr = new WatchManager();
    const w = mgr.start(
      file,
      {
        onLines: (lines) => received.push(...lines),
        onRotated: () => {
          rotated++;
        },
      },
      { pollIntervalMs: 100 },
    );

    // Truncate + write fresh content
    await delay(150);
    fs.writeFileSync(file, "after-rotation\n");
    await delay(400);

    mgr.stop(w.id);
    expect(rotated).toBeGreaterThanOrEqual(1);
    expect(received).toContain("after-rotation");
  });

  it.each(["", "more\n"])(
    "restarts at byte zero after a file replacement (extra bytes: %j)",
    async (extra) => {
      const file = path.join(tmpDir, "rotate.log");
      const next = path.join(tmpDir, "replacement.log");
      const old = Buffer.concat([Buffer.from("one\nold"), Buffer.from([0xe2])]);
      const fresh = "neu😀\n";
      expect(Buffer.byteLength(fresh)).toBe(old.length);
      fs.writeFileSync(file, old);
      const received: string[] = [];
      const rotated = vi.fn();
      const mgr = new WatchManager();
      const watcher = mgr.start(
        file,
        { onLines: (lines) => received.push(...lines), onRotated: rotated },
        { emitInitial: true, pollIntervalMs: 50 },
      );
      try {
        await vi.waitFor(() => expect(watcher.offset).toBe(old.length), {
          timeout: 5000,
        });
        fs.writeFileSync(next, fresh + extra);
        fs.renameSync(next, file);
        const expected = ["one", "neu😀", ...(extra ? ["more"] : [])];
        await vi.waitFor(() => expect(received).toEqual(expected), {
          timeout: 5000,
        });
        fs.appendFileSync(file, "end\n");
        await vi.waitFor(() => expect(received).toEqual([...expected, "end"]), {
          timeout: 5000,
        });
        expect(rotated).toHaveBeenCalledTimes(1);
      } finally {
        mgr.stopAll();
      }
    },
  );

  it("keeps watching when the old path disappears before the replacement exists", async () => {
    const file = path.join(tmpDir, "missing.log");
    fs.writeFileSync(file, "old\n");
    const received: string[] = [];
    const rotated = vi.fn();
    const mgr = new WatchManager();
    const w = mgr.start(
      file,
      { onLines: (lines) => received.push(...lines), onRotated: rotated },
      { pollIntervalMs: 50 },
    );
    try {
      fs.renameSync(file, file + ".1");
      await vi.waitFor(() => expect(w.fileId).toBeNull(), { timeout: 5000 });
      fs.writeFileSync(file, "new\n");
      await vi.waitFor(() => expect(received).toEqual(["new"]), {
        timeout: 5000,
      });
      expect(rotated).toHaveBeenCalledTimes(1);
    } finally {
      mgr.stopAll();
    }
  });

  it("list() returns active watchers and stop() removes them", () => {
    const file = path.join(tmpDir, "e.log");
    fs.writeFileSync(file, "");
    const mgr = new WatchManager();
    const w = mgr.start(file, { onLines: () => {} });
    expect(mgr.list()).toHaveLength(1);
    expect(mgr.list()[0]?.filePath).toBe(file);
    expect(mgr.stop(w.id)).toBe(true);
    expect(mgr.list()).toHaveLength(0);
    expect(mgr.stop(w.id)).toBe(false);
  });

  it("awaits the sink without overlapping change reads and cancels before the next chunk", async () => {
    const file = path.join(tmpDir, "backpressure.log");
    fs.writeFileSync(file, "line\n".repeat(40_000));
    const mgr = new WatchManager();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const batches: string[][] = [];
    const watcher = mgr.start(
      file,
      {
        onLines: async (lines) => {
          batches.push(lines);
          await gate;
        },
      },
      { emitInitial: true, pollIntervalMs: 50, maxReadBytes: 64 * 1024 },
    );
    try {
      await delay(80);
      expect(batches).toHaveLength(1);
      fs.appendFileSync(file, "new\n");
      await delay(150);
      expect(batches).toHaveLength(1);
      mgr.stop(watcher.id);
      release();
      await delay(80);
      expect(batches).toHaveLength(1);
      expect(mgr.list()).toEqual([]);
    } finally {
      release();
      mgr.stopAll();
    }
  });

  it("stops and reports rejected persistence instead of reading or retrying later chunks", async () => {
    const file = path.join(tmpDir, "failed-delivery.log");
    fs.writeFileSync(file, "line\n".repeat(40_000));
    const mgr = new WatchManager();
    let calls = 0;
    const errors: string[] = [];
    mgr.start(
      file,
      {
        onLines: async () => {
          calls++;
          throw new Error("disk full");
        },
        onError: (error) => errors.push(error.message),
      },
      { emitInitial: true, pollIntervalMs: 50, maxReadBytes: 64 * 1024 },
    );
    await delay(100);
    fs.appendFileSync(file, "later\n");
    await delay(100);
    expect(calls).toBe(1);
    expect(errors).toEqual(["disk full"]);
    expect(mgr.list()).toEqual([]);
    mgr.stopAll();
  });

  it("throws when path is not a regular file", () => {
    const mgr = new WatchManager();
    expect(() => mgr.start(tmpDir, { onLines: () => {} })).toThrow();
  });
});
