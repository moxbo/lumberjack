import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as http from "http";
import type { AddressInfo } from "net";
import { HttpTailManager, splitTailLines } from "../HttpTailManager";

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** A tiny in-memory file served over HTTP with proper Range support. */
class FakeServer {
  server!: http.Server;
  body = "";
  hits: Array<{ method: string; range?: string }> = [];
  /** If true, the server ignores Range headers and always returns 200 + full body. */
  ignoreRange = false;
  /** If true, HEAD returns 405. */
  blockHead = false;

  async start(): Promise<string> {
    this.server = http.createServer((req, res) => {
      this.hits.push({ method: req.method ?? "?", range: req.headers.range });
      if (req.method === "HEAD") {
        if (this.blockHead) {
          res.statusCode = 405;
          res.end();
          return;
        }
        res.setHeader("Content-Length", String(Buffer.byteLength(this.body)));
        res.setHeader("Accept-Ranges", "bytes");
        res.end();
        return;
      }
      const range = !this.ignoreRange ? req.headers.range : undefined;
      // Operate on a byte buffer so Range slicing matches a real HTTP server
      // even when the body contains multi-byte UTF-8 characters.
      const bodyBuf = Buffer.from(this.body, "utf8");
      const total = bodyBuf.byteLength;
      if (range && /^bytes=\d*-\d*$/.test(range)) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range)!;
        const startStr = m[1] ?? "";
        const endStr = m[2] ?? "";
        const start = startStr === "" ? 0 : Number.parseInt(startStr, 10);
        const end = endStr === "" ? total - 1 : Number.parseInt(endStr, 10);
        if (start >= total) {
          res.statusCode = 416;
          res.end();
          return;
        }
        const slice = bodyBuf.subarray(start, Math.min(end, total - 1) + 1);
        res.statusCode = 206;
        res.setHeader(
          "Content-Range",
          `bytes ${String(start)}-${String(start + slice.byteLength - 1)}/${String(total)}`,
        );
        res.setHeader("Content-Length", String(slice.byteLength));
        res.end(slice);
        return;
      }
      res.statusCode = 200;
      res.setHeader("Content-Length", String(total));
      res.end(bodyBuf);
    });
    await new Promise<void>((resolve) =>
      this.server.listen(0, "127.0.0.1", resolve),
    );
    const addr = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${String(addr.port)}/log`;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

describe("splitTailLines", () => {
  it("splits, strips CR, drops trailing empty line", () => {
    expect(splitTailLines("a\nb\r\nc\n")).toEqual(["a", "b", "c"]);
  });
  it("keeps single line without newline", () => {
    expect(splitTailLines("only")).toEqual(["only"]);
  });
  it("returns empty for empty input", () => {
    expect(splitTailLines("")).toEqual([]);
  });
});

describe("HTTP tail transfer mode", () => {
  afterEach(() => vi.useRealTimers());

  it("reports full-response fallback once, preserves incremental delivery and detects recovery", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, { headers: { "content-length": "4" } }),
      )
      .mockResolvedValueOnce(new Response("old\nnew\n"))
      .mockResolvedValueOnce(new Response("old\nnew\n"))
      .mockResolvedValueOnce(
        new Response("more\n", {
          status: 206,
          headers: { "content-range": "bytes 8-12/13" },
        }),
      );
    const mode = vi.fn();
    const received: string[] = [];
    const manager = new HttpTailManager();
    try {
      manager.start(
        "http://example.test/log",
        {
          onLines: (lines) => {
            received.push(...lines);
          },
          onTransferMode: mode,
        },
        { fetchImpl, intervalMs: 250 },
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.list()[0]?.transferMode).toBe("unknown");
      await vi.advanceTimersByTimeAsync(250);
      expect(mode.mock.calls).toEqual([["full"]]);
      expect(manager.list()[0]?.transferMode).toBe("full");
      expect(received).toEqual(["new"]);
      await vi.advanceTimersByTimeAsync(250);
      expect(mode).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(250);
      expect(mode.mock.calls).toEqual([["full"], ["range"]]);
      expect(manager.list()[0]?.transferMode).toBe("range");
      expect(received).toEqual(["new", "more"]);
    } finally {
      manager.stopAll();
    }
  });

  it("does not mistake an initial full load for unsupported Range requests", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("old\n"));
    const mode = vi.fn();
    const manager = new HttpTailManager();
    try {
      manager.start(
        "http://example.test/log",
        { onLines: () => {}, onTransferMode: mode },
        { fetchImpl, emitInitial: true },
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(mode).not.toHaveBeenCalled();
      expect(manager.list()[0]?.transferMode).toBe("unknown");
    } finally {
      manager.stopAll();
    }
  });

  it("records unsupported Range during size discovery when HEAD is unavailable", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 405 }))
      .mockResolvedValueOnce(new Response("old\n"));
    const mode = vi.fn();
    const manager = new HttpTailManager();
    try {
      manager.start(
        "http://example.test/log",
        { onLines: () => {}, onTransferMode: mode },
        { fetchImpl },
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(mode.mock.calls).toEqual([["full"]]);
      expect(manager.list()[0]).toMatchObject({
        transferMode: "full",
        offset: 4,
      });
    } finally {
      manager.stopAll();
    }
  });
});

describe("HttpTailManager", () => {
  let server: FakeServer;
  let url: string;

  beforeEach(async () => {
    server = new FakeServer();
    url = await server.start();
  });
  afterEach(async () => {
    await server.stop();
  });

  it("does not emit existing content by default; only newly appended bytes", async () => {
    server.body = "old1\nold2\n";
    const mgr = new HttpTailManager();
    const received: string[] = [];
    mgr.start(
      url,
      { onLines: (l) => void received.push(...l) },
      { intervalMs: 250 },
    );

    await delay(400); // initial discovery + at least one tick
    server.body += "new1\nnew2\n";
    await delay(400);

    mgr.stopAll();
    expect(received).toEqual(["new1", "new2"]);
  });

  it("emits initial content when emitInitial=true", async () => {
    server.body = "first\nsecond\n";
    const mgr = new HttpTailManager();
    const received: string[] = [];
    mgr.start(
      url,
      { onLines: (l) => void received.push(...l) },
      { intervalMs: 1000, emitInitial: true },
    );
    await delay(300);
    mgr.stopAll();
    expect(received).toEqual(["first", "second"]);
  });

  it("emits all initial content as one ordered onLines call (no loss)", async () => {
    const LINES = 2500;
    const expected = Array.from(
      { length: LINES },
      (_, i) => `line${String(i)}`,
    );
    server.body = expected.join("\n") + "\n";

    const mgr = new HttpTailManager();
    const received: string[] = [];
    const callSizes: number[] = [];
    mgr.start(
      url,
      {
        onLines: (l) => {
          callSizes.push(l.length);
          received.push(...l);
        },
      },
      { intervalMs: 5000, emitInitial: true },
    );

    await delay(400);
    mgr.stopAll();

    // The whole existing payload is delivered complete and in order in a
    // single onLines call. Chunked parsing/yielding happens in the IPC
    // consumer, not the manager, so the downstream single-enqueue
    // backpressure invariant is preserved (no dropped lines).
    expect(received).toEqual(expected);
    expect(callSizes).toEqual([LINES]);
  });

  it("awaits an async onLines sink before scheduling the next tick", async () => {
    server.body = "a\nb\nc\n";
    const mgr = new HttpTailManager();
    const received: string[] = [];
    let inFlight = 0;
    let maxConcurrent = 0;
    mgr.start(
      url,
      {
        onLines: async (l) => {
          inFlight++;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          await delay(20);
          received.push(...l);
          inFlight--;
        },
      },
      { intervalMs: 250, emitInitial: true },
    );

    await delay(700);
    mgr.stopAll();

    // onLines is awaited, so the manager never invokes it concurrently.
    expect(maxConcurrent).toBe(1);
    expect(received).toContain("a");
  });

  it("reports persistence backpressure and schedules only after it clears", async () => {
    server.body = "queued\n";
    const mgr = new HttpTailManager();
    const states: string[] = [];
    mgr.start(
      url,
      {
        onLines: async () => {
          await delay(180);
        },
        onBackpressure: ({ paused }) => {
          states.push(paused ? "paused" : "resumed");
        },
        onScheduled: () => {
          states.push("scheduled");
        },
      },
      { intervalMs: 250, emitInitial: true },
    );

    await delay(260);
    const tail = mgr.list()[0]!;
    mgr.stopAll();

    expect(states.slice(0, 3)).toEqual(["paused", "resumed", "scheduled"]);
    expect(tail.paused).toBe(false);
    expect(tail.nextPollAt).toBeTypeOf("number");
    expect(tail.intervalMs).toBe(250);
  });

  it("reports and stops on downstream failure without replaying an ambiguous prefix", async () => {
    server.body = "first\npartial";
    const mgr = new HttpTailManager();
    const received: string[][] = [];
    let attempts = 0;
    const errors: string[] = [];
    mgr.start(
      url,
      {
        onLines: async (lines) => {
          attempts++;
          if (attempts === 1) {
            server.body += "-rest\n";
            throw new Error("temporary persistence failure");
          }
          received.push(lines);
        },
        onError: (error) => errors.push(error.message),
      },
      { intervalMs: 250, emitInitial: true },
    );

    await delay(700);
    mgr.stopAll();

    expect(received).toEqual([]);
    expect(attempts).toBe(1);
    expect(errors).toEqual(["temporary persistence failure"]);
    expect(mgr.list()).toEqual([]);
  });

  it("keeps bounded JSON array documents intact across response chunks", async () => {
    const chunks = ['[\n{"message":"first"},\n', '{"message":"second"}\n]'];
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks.shift();
        if (chunk == null) controller.close();
        else controller.enqueue(new TextEncoder().encode(chunk));
      },
    });
    const mgr = new HttpTailManager();
    const received: string[][] = [];
    mgr.start(
      url,
      {
        onLines: (lines) => {
          received.push(lines);
        },
      },
      {
        emitInitial: true,
        intervalMs: 10_000,
        fetchImpl: async () => new Response(body),
      },
    );
    await delay(100);
    mgr.stopAll();
    expect(received).toEqual([
      ["[", '{"message":"first"},', '{"message":"second"}', "]"],
    ]);
  });

  it("does not read the next response chunk while persistence is blocked", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls++;
          if (pulls > 3) controller.close();
          else controller.enqueue(new TextEncoder().encode(`${pulls}\n`));
        },
      },
      { highWaterMark: 0 },
    );
    const mgr = new HttpTailManager();
    const received: string[] = [];
    mgr.start(
      url,
      {
        onLines: async (lines) => {
          received.push(...lines);
          await blocked;
        },
      },
      {
        emitInitial: true,
        intervalMs: 10_000,
        fetchImpl: async () => new Response(body),
      },
    );
    try {
      await delay(100);
      expect(received).toEqual(["1"]);
      expect(pulls).toBe(1);
      release();
      await delay(100);
      expect(received).toEqual(["1", "2", "3"]);
    } finally {
      release();
      mgr.stopAll();
    }
  });

  it("retains a large partial line until its complete JSON envelope arrives", async () => {
    const record = { message: "x".repeat(5 * 1024 * 1024), level: "INFO" };
    server.body = JSON.stringify(record);
    const errors: string[] = [];
    const received: string[] = [];
    const mgr = new HttpTailManager();
    mgr.start(
      url,
      {
        onLines: (lines) => {
          received.push(...lines);
        },
        onError: (error) => errors.push(error.message),
      },
      { emitInitial: true, intervalMs: 250 },
    );
    try {
      await delay(200);
      expect(received).toEqual([]);
      expect(errors).toEqual([]);
      expect(mgr.list()).toHaveLength(1);
      server.body += "\nnext\n";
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

  it("buffers partial last line across ticks", async () => {
    server.body = "";
    const mgr = new HttpTailManager();
    const received: string[] = [];
    mgr.start(
      url,
      { onLines: (l) => void received.push(...l) },
      { intervalMs: 250 },
    );
    await delay(300);

    server.body = "partial";
    await delay(400);
    expect(received).toEqual([]);

    server.body += "-rest\n";
    await delay(500);

    mgr.stopAll();
    expect(received).toEqual(["partial-rest"]);
  });

  it("detects rotation via 416 (server reports smaller size)", async () => {
    server.body = "before-rotation\nold\n";
    const mgr = new HttpTailManager();
    const received: string[] = [];
    let rotated = 0;
    mgr.start(
      url,
      {
        onLines: (l) => void received.push(...l),
        onRotated: () => {
          rotated++;
        },
      },
      { intervalMs: 250 },
    );
    await delay(400);

    server.body = "after\n"; // shorter → 416 next tick
    await delay(700);

    mgr.stopAll();
    expect(rotated).toBeGreaterThanOrEqual(1);
    expect(received).toContain("after");
  });

  it("works with servers that ignore Range headers (full re-fetch fallback)", async () => {
    server.ignoreRange = true;
    server.body = "a\nb\n";
    const mgr = new HttpTailManager();
    const received: string[] = [];
    mgr.start(
      url,
      { onLines: (l) => void received.push(...l) },
      { intervalMs: 250 },
    );

    await delay(400);
    server.body += "c\nd\n";
    await delay(500);

    mgr.stopAll();
    // Without Range, the manager still detects new content via length diff.
    expect(received).toEqual(["c", "d"]);
  });

  it("falls back to range-probe when HEAD is not supported", async () => {
    server.blockHead = true;
    server.body = "x\ny\n";
    const mgr = new HttpTailManager();
    const received: string[] = [];
    mgr.start(
      url,
      { onLines: (l) => void received.push(...l) },
      { intervalMs: 250 },
    );
    await delay(400);
    server.body += "z\n";
    await delay(400);
    mgr.stopAll();
    expect(received).toEqual(["z"]);
  });

  it("list() and stop() track active tails", () => {
    server.body = "";
    const mgr = new HttpTailManager();
    const t = mgr.start(url, { onLines: () => {} });
    expect(mgr.list()).toHaveLength(1);
    expect(mgr.list()[0]).toMatchObject({ url, intervalMs: 5000 });
    expect(mgr.stop(t.id)).toBe(true);
    expect(mgr.list()).toHaveLength(0);
    expect(mgr.stop(t.id)).toBe(false);
  });

  it("rejects invalid url", () => {
    const mgr = new HttpTailManager();
    expect(() => mgr.start("not a url", { onLines: () => {} })).toThrow();
  });

  it("tracks byte offsets correctly with multi-byte UTF-8 content", async () => {
    // Regression: the Range header is byte-based, so the offset must advance
    // by the UTF-8 byte length, not the UTF-16 code-unit length. With umlauts
    // a char-length offset would drift and slice the next chunk mid-line,
    // emitting bogus fragments like `"}`.
    server.body = "";
    const mgr = new HttpTailManager();
    const received: string[] = [];
    mgr.start(
      url,
      { onLines: (l) => void received.push(...l) },
      { intervalMs: 250 },
    );
    await delay(400); // tail starts at current end (empty)

    // Append several lines containing multi-byte characters.
    server.body += "Größe: 5 Stück\n"; // ö, ü → 2 bytes each
    server.body += "Tür offen — fertig\n"; // ü + em-dash (3 bytes)
    await delay(400);

    server.body += "Schöne Grüße 🌲\n"; // tree emoji is 4 bytes
    await delay(400);

    mgr.stopAll();
    expect(received).toEqual([
      "Größe: 5 Stück",
      "Tür offen — fertig",
      "Schöne Grüße 🌲",
    ]);
  });

  it("reports progress with offset/total", async () => {
    server.body = "abc\n";
    const mgr = new HttpTailManager();
    const seen: Array<{ offset: number; total?: number }> = [];
    mgr.start(
      url,
      {
        onLines: () => {},
        onProgress: (p) => seen.push(p),
      },
      { intervalMs: 250 },
    );
    await delay(500);
    mgr.stopAll();
    expect(seen.length).toBeGreaterThan(0);
    // Initial discovery (HEAD) gives us total = 4 with offset=4 (tail mode).
    const last = seen[seen.length - 1]!;
    expect(last.offset).toBeGreaterThanOrEqual(4);
  });
});
