// Lightweight log parser utilities for main process and tests
// Supports: .log (text or JSONL), .json (array or JSONL), .zip (containing .log/.json)

import fs from "fs";
import path from "path";
import { createRequire } from "module";
import https from "https";
import http from "http";
import log from "electron-log/main";
import zlib from "zlib";
import { buildElasticMessageQuery } from "../utils/esMessageQuery";
import { eventKeyVariantsForCanonical } from "../utils/dcMatch";
import {
  LogLineSplitter,
  MESSAGE_PREVIEW_LENGTH,
  MESSAGE_TRUNCATE_THRESHOLD,
  type LogLine,
} from "../utils/entryLimits";
import { computeMdcFromRaw } from "../utils/mdc";
import { estimatePayloadBytes } from "../utils/estimatePayloadBytes";

// Keep-Alive Agents für HTTP/HTTPS (inkl. unsicherem TLS)
const HTTP_KEEPALIVE_AGENT = new http.Agent({ keepAlive: true, maxSockets: 8 });
const HTTPS_KEEPALIVE_AGENT = new https.Agent({ keepAlive: true });
const HTTPS_INSECURE_KEEPALIVE_AGENT = new https.Agent({
  keepAlive: true,
  rejectUnauthorized: false,
});

// Message size limits for performance optimization
// Messages larger than TRUNCATE_THRESHOLD will be truncated for display,
// but the full message is preserved in _fullMessage for viewing on demand
const LARGE_MESSAGE_WARNING_THRESHOLD = 1024 * 1024; // 1 MB - log warning
const DEFAULT_STREAM_PARSE_THRESHOLD_BYTES = 1024 * 1024;
const DEFAULT_STREAM_PARSE_CHUNK_SIZE = 1000;
const STREAMABLE_LINE_EXTENSIONS = new Set([
  "",
  ".log",
  ".txt",
  ".jsonl",
  ".ndjson",
]);

// Types
type AnyMap = Record<string, unknown>;
export interface Entry {
  timestamp: string | null;
  level: string | null;
  logger: string | null;
  thread: string | null;
  message: string;
  traceId: string | null;
  stackTrace: string | null;
  raw: unknown;
  source: string;
  // optional UI hints used elsewhere
  _mark?: string;
  mdc?: Record<string, string>;
  service?: string;
  // Large message handling
  _fullMessage?: string; // Original full message if truncated
  _truncated?: boolean; // True if message was truncated
  _messageSize?: number; // Original message size in bytes
  [key: string]: unknown;
}

export interface StreamParseFileOptions {
  chunkSize?: number;
  signal?: AbortSignal;
  highWaterMark?: number;
}

export interface StreamParseFileChunk {
  entries: Entry[];
  bytesRead: number;
  totalBytes: number;
  done: boolean;
  filePath: string;
}

export interface StreamParseStrategy {
  streamable: boolean;
  totalBytes: number;
  reason:
    | "stream"
    | "small-file"
    | "directory"
    | "unsupported-extension"
    | "unsupported-format"
    | "json-array";
}

// AdmZip lazy
type AdmZipConstructor = new (filePath?: string | Buffer) => AdmZipInstance;
interface AdmZipInstance {
  getEntries(): AdmZipEntry[];
}
interface AdmZipEntry {
  entryName: string;
  isDirectory: boolean;
  getData(): Buffer;
}
let AdmZip: AdmZipConstructor | null = null;
function getAdmZip(): AdmZipConstructor {
  if (!AdmZip) {
    try {
      AdmZip = require("adm-zip") as AdmZipConstructor;
    } catch {
      const req = createRequire(path.join(process.cwd(), "package.json"));
      AdmZip = req("adm-zip") as AdmZipConstructor;
    }
  }
  return AdmZip;
}

// Safe string helpers
function safeString(v: unknown, fallback = ""): string {
  if (v == null) return fallback;
  if (
    typeof v === "string" ||
    typeof v === "number" ||
    typeof v === "boolean"
  ) {
    return String(v);
  }
  return fallback;
}

function toOptionalString(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "string") return v;
  try {
    if (typeof v === "number" || typeof v === "boolean") {
      return String(v);
    }
    return null;
  } catch {
    return null;
  }
}
function toStringOr(v: unknown, def: string): string {
  const s = toOptionalString(v);
  return s == null ? def : s;
}

// Normalize one entry into a standard object
function toEntry(obj: AnyMap = {}, fallbackMessage = "", source = ""): Entry {
  // Normalisiere Stacktrace aus gängigen Feldern
  function normalizeStack(o: unknown): string | null {
    if (!o || typeof o !== "object") return null;
    const cand: unknown[] = [];
    try {
      const direct =
        (o as AnyMap).stack_trace ||
        (o as AnyMap).stackTrace ||
        (o as AnyMap).stacktrace;
      if (direct != null) cand.push(direct);
    } catch {
      // Intentionally empty - ignore errors
    }
    try {
      const err = (o as AnyMap).error || (o as AnyMap).err;
      if (err) {
        if ((err as AnyMap).stack != null) cand.push((err as AnyMap).stack);
        if ((err as AnyMap).trace != null) cand.push((err as AnyMap).trace);
        if (typeof err === "string") cand.push(err);
      }
    } catch {
      // Intentionally empty - ignore errors
    }
    try {
      const ex =
        (o as AnyMap).exception ||
        (o as AnyMap).cause ||
        (o as AnyMap).throwable;
      if (ex) {
        if ((ex as AnyMap).stack != null) cand.push((ex as AnyMap).stack);
        if ((ex as AnyMap).stackTrace != null)
          cand.push((ex as AnyMap).stackTrace);
        if (typeof ex === "string") cand.push(ex);
      }
    } catch {
      // Intentionally empty - ignore errors
    }
    try {
      if ((o as AnyMap)["exception.stacktrace"] != null)
        cand.push((o as AnyMap)["exception.stacktrace"]);
      if ((o as AnyMap)["error.stacktrace"] != null)
        cand.push((o as AnyMap)["error.stacktrace"]);
    } catch {
      // Intentionally empty - ignore errors
    }
    for (const v of cand) {
      if (v == null) continue;
      if (Array.isArray(v)) {
        const s = v.map((x) => safeString(x)).join("\n");
        if (s.trim()) return s;
      } else {
        const s = safeString(v);
        if (s.trim()) return s;
      }
    }
    return null;
  }

  const stackTrace = normalizeStack(obj);
  const tsVal = obj.timestamp ?? obj["@timestamp"] ?? obj.time;
  const lvlVal = obj.level ?? obj.severity ?? obj.loglevel;
  const loggerVal = obj.logger ?? obj.logger_name ?? obj.category;
  const threadVal = obj.thread ?? obj.thread_name;
  const msgVal = obj.message ?? obj.msg ?? obj.log ?? fallbackMessage ?? "";
  const traceVal =
    obj.traceId ?? obj.trace_id ?? obj.trace ?? obj["trace.id"] ?? obj.TraceID;

  // Handle large messages - truncate for display but preserve original
  const fullMessage = toStringOr(msgVal, "");
  const messageSize = Buffer.byteLength(fullMessage, "utf8");
  let displayMessage = fullMessage;
  let truncated = false;
  let originalMessage: string | undefined;

  if (messageSize > MESSAGE_TRUNCATE_THRESHOLD) {
    // Truncate for display, preserve original
    displayMessage =
      fullMessage.substring(0, MESSAGE_PREVIEW_LENGTH) +
      `\n\n... [Nachricht gekürzt: ${(messageSize / 1024).toFixed(1)} KB - Klicken Sie "Vollständig" um alles zu sehen] ...`;
    truncated = true;
    originalMessage = fullMessage;

    if (messageSize > LARGE_MESSAGE_WARNING_THRESHOLD) {
      log.debug(
        `[parser] Large message detected: ${(messageSize / 1024 / 1024).toFixed(2)} MB from ${source}`,
      );
    }
  }

  const entry: Entry = {
    timestamp: toOptionalString(tsVal),
    level: toOptionalString(lvlVal),
    logger: toOptionalString(loggerVal),
    thread: toOptionalString(threadVal),
    message: displayMessage,
    traceId: toOptionalString(traceVal),
    stackTrace: stackTrace || null,
    raw: obj,
    source,
    mdc: computeMdcFromRaw(obj),
  };

  // Add truncation metadata if applicable
  if (truncated) {
    entry._truncated = true;
    entry._fullMessage = originalMessage;
    entry._messageSize = messageSize;
  }

  // Re-import einer Lumberjack-Export-Datei: Markierungs-Farbe aus
  // `markColor` (neueres Format) bzw. `_mark` (Legacy) übernehmen, damit
  // die Marks im UI nach dem Import wieder gefärbt sind.
  // Ein Hex/CSS-Color-String wird akzeptiert, alles andere ignoriert
  // (z. B. Truthy-Bools, die früher mal als Mark-Marker dienten).
  const importedMark = obj.markColor ?? obj._mark;
  if (
    typeof importedMark === "string" &&
    importedMark.trim().length > 0 &&
    importedMark.length < 64
  ) {
    entry._mark = importedMark.trim();
  }

  return entry;
}

function tryParseJson(line: string): AnyMap | null {
  try {
    return JSON.parse(line) as AnyMap;
  } catch {
    return null;
  }
}

// Tolerant KV extractor for malformed JSON-like lines
function tryParseJsonLoose(line: string): AnyMap | null {
  try {
    // Quick check: must look like an object
    const braceStart = line.indexOf("{");
    const braceEnd = line.lastIndexOf("}");
    if (braceStart === -1 || braceEnd === -1 || braceEnd - braceStart < 2)
      return null;
    const slice = line.slice(braceStart, braceEnd + 1);
    const obj: AnyMap = {};
    // Match simple "key":value pairs where value is a JSON string/number/bool/null
    const re =
      /"([^"\\]+)"\s*:\s*("(?:[^"\\]|\\.)*"|true|false|null|-?\d+(?:\.\d+)?)/g;
    let m: RegExpExecArray | null;
    let found = 0;
    while ((m = re.exec(slice)) != null) {
      const key: string = m[1] != null ? String(m[1]) : "";
      const rawValStr: string = m[2] != null ? String(m[2]) : "";
      if (!key) continue;
      let val: unknown = null;
      try {
        if (rawValStr.startsWith('"')) {
          // Safely unescape by JSON.parse on the string literal
          val = JSON.parse(rawValStr);
        } else if (rawValStr === "true" || rawValStr === "false") {
          val = rawValStr === "true";
        } else if (rawValStr === "null") {
          val = null;
        } else {
          const n = Number(rawValStr);
          val = Number.isNaN(n) ? rawValStr : n;
        }
      } catch {
        val = rawValStr;
      }
      // Only keep first occurrence to avoid bogus duplicates overriding valid ones
      if ((obj as Record<string, unknown>)[key] === undefined) {
        (obj as Record<string, unknown>)[key] = val;
        found++;
      }
    }
    // Heuristic: require at least some meaningful fields or multiple pairs
    const meaningful = [
      "@timestamp",
      "timestamp",
      "level",
      "logger",
      "logger_name",
      "thread",
      "thread_name",
      "TraceID",
      "message",
    ].some((k) => Object.prototype.hasOwnProperty.call(obj, k));
    if (found >= 3 || meaningful) return obj;
    return null;
  } catch {
    return null;
  }
}

function parseTextLine(filename: string, line: string): Entry | null {
  if (!line || !line.trim()) return null;
  let obj = tryParseJson(line.trim());
  if (!obj) {
    const match = line.match(/{[\s\S]*}$/);
    if (match) obj = tryParseJson(match[0]);
  }
  if (!obj) {
    obj = tryParseJsonLoose(line.trim()) || null;
  }
  if (obj) {
    return toEntry(obj, "", filename);
  }

  let ts: string | null = null;
  const isoMatch = line.match(
    /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.[\d]+)?(?:Z|[+-]\d{2}:?\d{2})?/,
  );
  if (isoMatch) ts = isoMatch[0];
  const entry = toEntry({}, line, filename);
  if (ts) entry.timestamp = ts;
  return entry;
}

function parseTextLines(filename: string, text: string): Entry[] {
  const entries: Entry[] = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const entry = parseTextLine(filename, line);
    if (entry) entries.push(entry);
  }
  return entries;
}

function createAbortError(): Error {
  const error = new Error("Stream parsing aborted");
  error.name = "AbortError";
  return error;
}

async function readFirstNonWhitespaceChar(
  filePath: string,
  maxProbeBytes = 4096,
): Promise<string | null> {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(maxProbeBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxProbeBytes, 0);
    if (bytesRead <= 0) return null;
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    const match = text.match(/\S/);
    return match ? (match[0] ?? null) : null;
  } finally {
    await handle.close();
  }
}

async function getStreamParseStrategy(
  filePath: string,
  thresholdBytes = DEFAULT_STREAM_PARSE_THRESHOLD_BYTES,
): Promise<StreamParseStrategy> {
  const stat = await fs.promises.stat(filePath);
  if (stat.isDirectory()) {
    return { streamable: false, totalBytes: 0, reason: "directory" };
  }
  const totalBytes = stat.size;
  if (totalBytes < thresholdBytes) {
    return { streamable: false, totalBytes, reason: "small-file" };
  }
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".zip") {
    return { streamable: false, totalBytes, reason: "unsupported-format" };
  }
  if (ext === ".json") {
    const firstToken = await readFirstNonWhitespaceChar(filePath);
    if (firstToken === "[") {
      return { streamable: false, totalBytes, reason: "json-array" };
    }
    return { streamable: true, totalBytes, reason: "stream" };
  }
  if (STREAMABLE_LINE_EXTENSIONS.has(ext)) {
    return { streamable: true, totalBytes, reason: "stream" };
  }
  return { streamable: false, totalBytes, reason: "unsupported-extension" };
}

async function* streamParseFile(
  filePath: string,
  options: StreamParseFileOptions = {},
): AsyncGenerator<StreamParseFileChunk, void, void> {
  const stat = await fs.promises.stat(filePath);
  if (stat.isDirectory()) return;

  const chunkSize = Math.min(
    1000,
    Math.max(1, options.chunkSize ?? DEFAULT_STREAM_PARSE_CHUNK_SIZE),
  );
  const totalBytes = stat.size;
  const stream = fs.createReadStream(filePath, {
    encoding: "utf8",
    highWaterMark: Math.min(64 * 1024, options.highWaterMark ?? 64 * 1024),
  });
  const onAbort = (): void => {
    stream.destroy(createAbortError());
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  let pending: Entry[] = [];
  let pendingBytes = 0;

  async function* completeLines(): AsyncGenerator<LogLine> {
    const splitter = new LogLineSplitter();
    for await (const chunk of stream) {
      for (const line of splitter.push(String(chunk))) {
        if (line.text.endsWith("\r")) {
          line.text = line.text.slice(0, -1);
        }
        yield line;
      }
    }
    const tail = splitter.flush();
    if (tail) yield tail;
  }

  try {
    for await (const line of completeLines()) {
      if (options.signal?.aborted) throw createAbortError();
      const parsed = parseTextLine(filePath, line.text);
      if (parsed) {
        const entry = parsed;
        const bytes = estimatePayloadBytes(entry);
        if (pending.length && pendingBytes + bytes > 2 * 1024 * 1024) {
          yield {
            entries: pending,
            bytesRead: Math.min(stream.bytesRead, totalBytes),
            totalBytes,
            done: false,
            filePath,
          };
          pending = [];
          pendingBytes = 0;
        }
        pending.push(entry);
        pendingBytes += bytes;
      }
      if (pending.length >= chunkSize || pendingBytes >= 2 * 1024 * 1024) {
        const current = pending;
        pending = [];
        pendingBytes = 0;
        yield {
          entries: current,
          bytesRead: Math.min(stream.bytesRead, totalBytes),
          totalBytes,
          done: false,
          filePath,
        };
      }
    }

    if (options.signal?.aborted) throw createAbortError();

    if (pending.length > 0) {
      yield {
        entries: pending,
        bytesRead: totalBytes,
        totalBytes,
        done: true,
        filePath,
      };
    } else {
      yield {
        entries: [],
        bytesRead: totalBytes,
        totalBytes,
        done: true,
        filePath,
      };
    }
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    if (!stream.destroyed) stream.destroy();
  }
}

function parseJsonFile(filename: string, text: string): Entry[] {
  // supports JSON array or NDJSON
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const arr: unknown = JSON.parse(trimmed);
      if (Array.isArray(arr))
        return arr.map((o) =>
          toEntry(
            o && typeof o === "object" ? (o as AnyMap) : {},
            "",
            filename,
          ),
        );
    } catch (e) {
      log.warn(
        "parseJsonFile: JSON array parse failed:",
        e instanceof Error ? e.message : String(e),
      );
    }
  }
  // treat as NDJSON
  return parseTextLines(filename, text);
}

function parseZipFile(zipPath: string): Entry[] {
  const ZipClass = getAdmZip();
  const zip = new ZipClass(zipPath);
  const entries: Entry[] = [];
  zip.getEntries().forEach((zEntry: AdmZipEntry) => {
    const name = zEntry.entryName;
    const ext = path.extname(name).toLowerCase();
    if (
      !zEntry.isDirectory &&
      (ext === ".log" ||
        ext === ".json" ||
        ext === ".jsonl" ||
        ext === ".ndjson" ||
        ext === ".txt")
    ) {
      const text = zEntry.getData().toString("utf8");
      const parsed =
        ext === ".json"
          ? parseJsonFile(name, text)
          : parseTextLines(name, text);
      for (const entry of parsed) {
        entry.source = `${zipPath}::${name}`;
        entries.push(entry);
      }
    }
  });
  return entries;
}

function parsePath(p: string): Entry[] {
  const stat = fs.statSync(p);
  if (stat.isDirectory()) return [];
  const ext = path.extname(p).toLowerCase();
  const text = ext === ".zip" ? null : fs.readFileSync(p, "utf8");
  if (ext === ".zip") return parseZipFile(p);
  if (ext === ".json") return parseJsonFile(p, text as string);
  if (ext === ".jsonl" || ext === ".ndjson" || ext === ".txt")
    return parseTextLines(p, text as string);
  if (ext === ".log" || !ext) return parseTextLines(p, text as string);
  return [];
}

function parsePaths(paths: string[]): Entry[] {
  const all: Entry[] = [];
  for (const p of paths) {
    try {
      for (const entry of parsePath(p)) all.push(entry);
    } catch (err) {
      // include error as a special entry
      const msg = err instanceof Error ? err.message : String(err);
      all.push(
        toEntry(
          { level: "ERROR", message: `Failed to parse ${p}: ${msg}` },
          "",
          p,
        ),
      );
    }
  }
  return all;
}

/**
 * Asynchrone Variante von parsePath:
 * - Nutzt fs.promises (non-blocking I/O)
 * - In Node 24 (Electron 42) merklich schneller bei großen Dateien
 *   dank optimiertem readFile-Pfad und besserer Worker-Pool-Auslastung.
 * ZIP-Verarbeitung bleibt synchron (adm-zip unterstützt kein async).
 */
async function parsePathAsync(p: string): Promise<Entry[]> {
  const stat = await fs.promises.stat(p);
  if (stat.isDirectory()) return [];
  const ext = path.extname(p).toLowerCase();
  if (ext === ".zip") return parseZipFile(p);
  const text = await fs.promises.readFile(p, "utf8");
  if (ext === ".json") return parseJsonFile(p, text);
  if (ext === ".jsonl" || ext === ".ndjson" || ext === ".txt")
    return parseTextLines(p, text);
  if (ext === ".log" || !ext) return parseTextLines(p, text);
  return [];
}

/**
 * Asynchrone Variante von parsePaths mit paralleler I/O.
 *
 * Verarbeitet bis zu CONCURRENCY Dateien gleichzeitig – auf SSDs/NVMe
 * ein signifikanter Speedup beim Öffnen mehrerer Logfiles, da die
 * Lese-Operationen sich überlappen statt sequenziell zu blockieren.
 */
async function parsePathsAsync(paths: string[]): Promise<Entry[]> {
  if (paths.length === 0) return [];
  // Mit Node 24 / Electron 42 ist der libuv-Threadpool default 4.
  // Wir begrenzen die parallele Anzahl, um den Pool nicht zu überlasten,
  // wenn auch andere Async-Ops (Watcher, HTTP) laufen.
  const CONCURRENCY = Math.min(paths.length, 8);
  const results: Entry[][] = new Array(paths.length);
  let next = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = next++;
      if (idx >= paths.length) return;
      const p = paths[idx]!;
      try {
        results[idx] = await parsePathAsync(p);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results[idx] = [
          toEntry(
            { level: "ERROR", message: `Failed to parse ${p}: ${msg}` },
            "",
            p,
          ),
        ];
      }
    }
  }

  const workers: Promise<void>[] = [];
  for (let i = 0; i < CONCURRENCY; i++) workers.push(worker());
  await Promise.all(workers);

  // Reihenfolge der Eingabe-Pfade bewahren
  const all: Entry[] = [];
  for (const list of results) {
    if (list) {
      for (const entry of list) all.push(entry);
    }
  }
  return all;
}

// Elasticsearch types
export interface ElasticsearchAuth {
  type: "basic" | "apiKey" | "bearer";
  username?: string;
  password?: string;
  token?: string;
}
export interface ElasticsearchOptions {
  url: string;
  index?: string;
  from?: string | Date;
  to?: string | Date;
  duration?: string;
  logger?: string;
  level?: string;
  message?: string;
  traceId?: string;
  application_name?: string;
  environment?: string;
  // NEW: case handling for environment
  environmentCase?: "original" | "lower" | "upper" | "case-sensitive";
  size?: number;
  sort?: "asc" | "desc";
  auth?: ElasticsearchAuth;
  allowInsecureTLS?: boolean;
  // Pagination: ES search_after token from previous page
  searchAfter?: Array<string | number>;
  // Zusätze für ES6-kompatiblen Query-Body
  dateFormat?: string; // z.B. 'yyyy-MM-dd HH:mm:ss'
  levelValueGte?: number | string; // mappt auf range level_value.gte
  /**
   * Zeitstempel-Feld für Range-Filter UND Sortierung. Default: `@timestamp`.
   * Muss zum Zeitfeld des Index passen (wie in Kibana die Data-View-Zeitfeld-
   * Auswahl). Ein abweichendes Feld (z. B. `timestamp`) führt sonst dazu, dass
   * der Zeitbereich nur Dokumente mit `@timestamp` matcht und viele Treffer fehlen.
   */
  timestampField?: string;
}
export interface ElasticsearchPitOptions extends ElasticsearchOptions {
  keepAlive?: string;
  trackTotalHits?: boolean | number;
  sourceIncludes?: string[];
  sourceExcludes?: string[];
  pitSessionId?: string;
  timeoutMs?: number;
  maxRetries?: number;
  backoffBaseMs?: number;
}

// PIT session state
interface PitSession {
  sessionId: string;
  pitId: string;
  baseUrl: string;
  index: string;
  headers: Record<string, string>;
  allowInsecureTLS?: boolean;
  keepAlive: string;
  lastUsed: number;
  timeoutMs: number;
  maxRetries: number;
  backoffBaseMs: number;
  dialect?: "es" | "opensearch" | "scroll";
  scrollFetched?: number;
  scrollTotal?: number | null;
  scrollPageSize?: number;
}
const pitSessions = new Map<string, PitSession>();
const dialectCache = new Map<
  string,
  {
    dialect: NonNullable<PitSession["dialect"]>;
    expiresAt: number;
  }
>();
const DIALECT_CACHE_TTL_MS = 60 * 60 * 1000;

// Type alias for HTTP response
type HttpResponse = { status: number; text: string; json: unknown };
const MAX_ELASTIC_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_ELASTIC_REQUESTS = 8;
let activeElasticRequests = 0;

class ElasticResponseLimitError extends Error {}

// HTTP JSON request with timeout + keep-alive + streaming decompression
async function httpJsonRequest(
  method: "GET" | "POST" | "DELETE",
  urlStr: string,
  body: unknown,
  headers: Record<string, string>,
  allowInsecureTLS?: boolean,
  timeoutMs?: number,
): Promise<{ status: number; text: string; json: unknown }> {
  if (activeElasticRequests >= MAX_ELASTIC_REQUESTS) {
    throw new ElasticResponseLimitError(
      "Elasticsearch request capacity exceeded; retry after pending requests",
    );
  }
  activeElasticRequests++;
  return new Promise<HttpResponse>((resolve, reject) => {
    try {
      const u = new URL(urlStr);
      const isHttps = u.protocol === "https:";
      const mod = isHttps ? https : http;
      const payload =
        method === "GET" || body == null ? "" : JSON.stringify(body);
      const opts: http.RequestOptions = {
        method,
        hostname: u.hostname,
        port: u.port ? Number(u.port) : isHttps ? 443 : 80,
        path: `${u.pathname}${u.search}`,
        headers: {
          ...(headers || {}),
          "content-type": "application/json",
          "accept-encoding": "gzip, deflate, br",
          Connection: "keep-alive",
          ...(payload
            ? { "content-length": String(Buffer.byteLength(payload)) }
            : {}),
        },
        agent: isHttps
          ? allowInsecureTLS
            ? HTTPS_INSECURE_KEEPALIVE_AGENT
            : HTTPS_KEEPALIVE_AGENT
          : HTTP_KEEPALIVE_AGENT,
      };
      const timer =
        typeof timeoutMs === "number" && timeoutMs > 0
          ? setTimeout(() => {
              try {
                req.destroy(new Error("timeout"));
              } catch (e) {
                log.error("httpJsonRequest: timeout destroy error:", e);
              }
            }, timeoutMs)
          : null;
      const req = mod.request(opts, (res: http.IncomingMessage) => {
        // Collect raw response data and decompress ONCE after all data received.
        // Previous code piped through a decompression stream AND then tried sync
        // decompression in the end handler, causing double-decompression errors
        // ("incorrect header check") and potential data loss when the piped stream
        // errored (e.g. proxy already decompressed but left content-encoding header).
        const chunks: Buffer[] = [];
        let responseBytes = 0;
        res.on("data", (c: Buffer) => {
          responseBytes += c.byteLength;
          if (responseBytes > MAX_ELASTIC_RESPONSE_BYTES) {
            chunks.length = 0;
            req.destroy(
              new ElasticResponseLimitError(
                "Elasticsearch response exceeds 16 MiB; reduce page size",
              ),
            );
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => {
          if (timer) clearTimeout(timer);
          const encoding = (
            res.headers["content-encoding"] || ""
          ).toLowerCase();
          const raw = Buffer.concat(chunks);
          let buf: Buffer = raw;
          try {
            if (encoding === "gzip" || encoding === "x-gzip") {
              buf = zlib.gunzipSync(raw, {
                maxOutputLength: MAX_ELASTIC_RESPONSE_BYTES,
              });
            } else if (encoding === "deflate") {
              // Some servers send raw deflate instead of zlib-wrapped;
              // try zlib-wrapped first, fall back to raw deflate
              try {
                buf = zlib.inflateSync(raw, {
                  maxOutputLength: MAX_ELASTIC_RESPONSE_BYTES,
                });
              } catch (error) {
                if (
                  (error as NodeJS.ErrnoException).code ===
                  "ERR_BUFFER_TOO_LARGE"
                )
                  throw error;
                buf = zlib.inflateRawSync(raw, {
                  maxOutputLength: MAX_ELASTIC_RESPONSE_BYTES,
                });
              }
            } else if (
              encoding === "br" &&
              typeof zlib.brotliDecompressSync === "function"
            ) {
              buf = zlib.brotliDecompressSync(raw, {
                maxOutputLength: MAX_ELASTIC_RESPONSE_BYTES,
              });
            }
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") {
              reject(
                new ElasticResponseLimitError(
                  "Decompressed Elasticsearch response exceeds 16 MiB; reduce page size",
                ),
              );
              return;
            }
            // Decompression failed – server may have sent uncompressed data
            // despite content-encoding header (e.g. reverse proxy already
            // decompressed). Fall back to raw data which is likely valid JSON.
            log.warn(
              "httpJsonRequest: Dekomprimierung fehlgeschlagen, verwende Rohdaten:",
              e instanceof Error ? e.message : String(e),
            );
            buf = raw;
          }
          const text = buf.toString("utf8");
          const status = Number(res.statusCode || 0);
          let json: unknown;
          try {
            json = text ? JSON.parse(text) : {};
          } catch {
            json = null;
          }
          resolve({ status, text, json });
        });
        res.on("error", (err: Error) => {
          if (timer) clearTimeout(timer);
          reject(err);
        });
      });
      req.on("error", (err: Error) => {
        if (timer) clearTimeout(timer);
        reject(err);
      });
      if (payload) req.write(payload);
      req.end();
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  }).finally(() => {
    activeElasticRequests--;
  });
}

async function requestWithRetry(
  exec: () => Promise<{ status: number; text: string; json: unknown }>,
  opts: { maxRetries: number; backoffBaseMs: number },
): Promise<{ status: number; text: string; json: unknown }> {
  let attempt = 0;
  while (true) {
    try {
      const res = await exec();
      const { status } = res;
      if (status >= 200 && status < 300) return res;
      if (status === 429 || (status >= 500 && status < 600)) {
        if (attempt >= opts.maxRetries) return res;
      } else {
        return res;
      }
    } catch (e) {
      if (e instanceof ElasticResponseLimitError) throw e;
      if (attempt >= opts.maxRetries) throw e;
    }
    const delay = Math.round(opts.backoffBaseMs * Math.pow(2, attempt));
    await new Promise((r) => setTimeout(r, delay));
    attempt++;
  }
}

function buildHeadersWithAuth(
  auth?: ElasticsearchAuth,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "Lumberjack/1.0 (+https://hhla.de)",
  };
  if (!auth) return headers;
  try {
    if (auth.type === "basic") {
      const u = String(auth.username || "");
      const p = String(auth.password || "");
      headers.Authorization = `Basic ${Buffer.from(`${u}:${p}`).toString("base64")}`;
    } else if (auth.type === "apiKey") {
      headers.Authorization = `ApiKey ${String(auth.token || "")}`;
    } else if (auth.type === "bearer") {
      headers.Authorization = `Bearer ${String(auth.token || "")}`;
    }
  } catch {
    // Intentionally empty - ignore errors
  }
  return headers;
}

/**
 * Primäres Zeitstempel-Feld für Sortierung und Zeitbereichs-Filter.
 *
 * Hinweis: Ein früherer Versuch (#32), zusätzlich `timestamp` und `time`
 * gleichzeitig in Sort/Range einzubeziehen, führte zu einer Regression: Ist
 * eines dieser generischen Felder im Index als nicht-Datums-Typ gemappt
 * (z.B. `time` als numerischer Epoch oder Text), schlägt die Sortierung bzw.
 * der Range *pro Shard* fehl. Da `searchWithPit` per `filter_path` die
 * `_shards`-Sektion ausblendet, liefert Elasticsearch dann HTTP 200 mit einer
 * *leeren* Trefferliste (ok:true, total:0) – die Suche schien also „nicht mehr
 * zu funktionieren". Deshalb wird bewusst nur das konventionelle, robuste
 * `@timestamp` verwendet (mit `unmapped_type`, damit Indizes ohne dieses Feld
 * trotzdem Ergebnisse liefern, statt einen Sortierfehler zu erzeugen).
 */
const PRIMARY_TIMESTAMP_FIELD = "@timestamp";

/**
 * Ermittelt das zu verwendende Zeitstempel-Feld. Bevorzugt das vom Nutzer im
 * ES-Dialog gesetzte Feld (`timestampField`), fällt sonst auf `@timestamp` zurück.
 */
function resolveTimestampField(opts: { timestampField?: string }): string {
  const f = safeString(opts?.timestampField).trim();
  return f || PRIMARY_TIMESTAMP_FIELD;
}

function buildSortArray(
  order: "asc" | "desc" | undefined,
  field: string = PRIMARY_TIMESTAMP_FIELD,
): AnyMap[] {
  const ord = order ?? "desc";
  // Only the timestamp field is used here (scroll path and first-stage query
  // building).  For PIT queries buildQueryBodyWithPit overrides this with
  // _shard_doc as a tie-breaker, which avoids fielddata access on _id
  // (disabled by default in ES 8+).  The scroll cursor itself is already a
  // stable, unique position marker so no additional tie-breaker is needed.
  return [{ [field]: { order: ord, unmapped_type: "date" } }];
}

async function tryOpenPitEs(
  baseUrl: string,
  index: string,
  keepAlive: string,
  headers: Record<string, string>,
  allowInsecureTLS: boolean | undefined,
  timeoutMs: number,
  maxRetries: number,
  backoffBaseMs: number,
): Promise<string> {
  const idx = index && index.trim() ? index.trim() : "_all";
  const url = `${baseUrl}/${encodeURIComponent(idx)}/_pit?keep_alive=${encodeURIComponent(keepAlive)}&ignore_unavailable=true&allow_no_indices=true&expand_wildcards=open`;
  const exec = (): Promise<HttpResponse> =>
    httpJsonRequest("POST", url, {}, headers, allowInsecureTLS, timeoutMs);
  const res = await requestWithRetry(exec, { maxRetries, backoffBaseMs });
  if (res.status >= 200 && res.status < 300) {
    const id = (res.json as AnyMap | null)?.id;
    if (typeof id === "string" && id) return id;
    throw new Error("PIT open: Keine id im Response");
  }
  throw new Error(
    `ES PIT open failed ${res.status}: ${res.text.slice(0, 800)}`,
  );
}

async function tryOpenPitOs(
  baseUrl: string,
  index: string,
  keepAlive: string,
  headers: Record<string, string>,
  allowInsecureTLS: boolean | undefined,
  timeoutMs: number,
  maxRetries: number,
  backoffBaseMs: number,
): Promise<string> {
  const idx = index && index.trim() ? index.trim() : "_all";
  const url = `${baseUrl}/_search/point_in_time`;
  const body = {
    index: idx,
    keep_alive: keepAlive,
    expand_wildcards: "open",
    ignore_unavailable: true,
    allow_no_indices: true,
  } as AnyMap;
  const exec = (): Promise<HttpResponse> =>
    httpJsonRequest("POST", url, body, headers, allowInsecureTLS, timeoutMs);
  const res = await requestWithRetry(exec, { maxRetries, backoffBaseMs });
  if (res.status >= 200 && res.status < 300) {
    const id =
      (res.json as AnyMap | null)?.pit_id || (res.json as AnyMap | null)?.id;
    if (typeof id === "string" && id) return id;
    throw new Error("OpenSearch PIT open: Keine pit_id/id im Response");
  }
  throw new Error(
    `OS PIT open failed ${res.status}: ${res.text.slice(0, 800)}`,
  );
}

async function closePitEs(
  baseUrl: string,
  pitId: string,
  headers: Record<string, string>,
  allowInsecureTLS: boolean | undefined,
  timeoutMs: number,
  maxRetries: number,
  backoffBaseMs: number,
): Promise<void> {
  // ES 7.10+ closes a PIT with DELETE /_pit (body: { id }). The former
  // /_pit/close path does not exist and causes a 404/405 on modern clusters.
  const url = `${baseUrl}/_pit`;
  const body = { id: pitId };
  const exec = (): Promise<HttpResponse> =>
    httpJsonRequest("DELETE", url, body, headers, allowInsecureTLS, timeoutMs);
  const res = await requestWithRetry(exec, { maxRetries, backoffBaseMs });
  if (!(res.status >= 200 && res.status < 300))
    throw new Error(
      `ES PIT close failed ${res.status}: ${res.text.slice(0, 800)}`,
    );
}

async function closePitOs(
  baseUrl: string,
  pitId: string,
  headers: Record<string, string>,
  allowInsecureTLS: boolean | undefined,
  timeoutMs: number,
  maxRetries: number,
  backoffBaseMs: number,
): Promise<void> {
  const url = `${baseUrl}/_search/point_in_time`;
  const body = { pit_id: pitId };
  const exec = (): Promise<HttpResponse> =>
    httpJsonRequest("DELETE", url, body, headers, allowInsecureTLS, timeoutMs);
  const res = await requestWithRetry(exec, { maxRetries, backoffBaseMs });
  if (!(res.status >= 200 && res.status < 300))
    throw new Error(
      `OS PIT close failed ${res.status}: ${res.text.slice(0, 800)}`,
    );
}

async function closePit(
  baseUrl: string,
  pitId: string,
  headers: Record<string, string>,
  allowInsecureTLS: boolean | undefined,
  timeoutMs: number,
  maxRetries: number,
  backoffBaseMs: number,
  dialect?: "es" | "opensearch",
): Promise<void> {
  if (dialect === "es") {
    try {
      await closePitEs(
        baseUrl,
        pitId,
        headers,
        allowInsecureTLS,
        timeoutMs,
        maxRetries,
        backoffBaseMs,
      );
      return;
    } catch {
      // Intentionally empty - ignore errors
    }
    await closePitOs(
      baseUrl,
      pitId,
      headers,
      allowInsecureTLS,
      timeoutMs,
      maxRetries,
      backoffBaseMs,
    );
    return;
  }
  if (dialect === "opensearch") {
    try {
      await closePitOs(
        baseUrl,
        pitId,
        headers,
        allowInsecureTLS,
        timeoutMs,
        maxRetries,
        backoffBaseMs,
      );
      return;
    } catch {
      // Intentionally empty - ignore errors
    }
    await closePitEs(
      baseUrl,
      pitId,
      headers,
      allowInsecureTLS,
      timeoutMs,
      maxRetries,
      backoffBaseMs,
    );
    return;
  }
  try {
    await closePitEs(
      baseUrl,
      pitId,
      headers,
      allowInsecureTLS,
      timeoutMs,
      maxRetries,
      backoffBaseMs,
    );
    return;
  } catch {
    // Intentionally empty - ignore errors
  }
  await closePitOs(
    baseUrl,
    pitId,
    headers,
    allowInsecureTLS,
    timeoutMs,
    maxRetries,
    backoffBaseMs,
  );
}

function newSessionId(): string {
  const rnd = Math.random().toString(36).slice(2);
  return `pit_${Date.now().toString(36)}_${rnd}`;
}
function normalizeBase(url: string): string {
  return safeString(url).replace(/\/$/, "");
}
function toIsoIfDate(v: unknown): string | undefined {
  if (v == null) return undefined;
  try {
    if (v instanceof Date) return v.toISOString();
    if (typeof v === "number") return new Date(v).toISOString();
    const s = safeString(v).trim();
    if (!s) return undefined;
    if (/^\d+$/.test(s)) return new Date(parseInt(s, 10)).toISOString();
    const d = new Date(s);
    if (isNaN(d.getTime())) return undefined;
    return d.toISOString();
  } catch {
    return undefined;
  }
}

// Elasticsearch field names are case-sensitive, unlike the MDC filter keys.
const TRACE_QUERY_FIELDS = [
  ...eventKeyVariantsForCanonical("TraceID"),
  "TraceId",
  "traceID",
  "traceid",
].flatMap((field) => [
  field,
  ...["mdc", "context", "properties", "labels"].map(
    (parent) => `${parent}.${field}`,
  ),
]);

function buildElasticSearchBody(opts: ElasticsearchOptions): AnyMap {
  const must: AnyMap[] = [];
  const filter: AnyMap[] = [];

  // Immer match_all gemäß Referenz-Body
  must.push({ match_all: {} } as AnyMap);

  // environment je nach Case-Option
  const rawEnv = String(opts.environment || "").trim();
  if (rawEnv) {
    const mode = opts.environmentCase || "original";
    if (mode === "case-sensitive") {
      // Versuche exakten, nicht-analysierten Abgleich: sowohl environment als auch environment.keyword berücksichtigen
      must.push({
        bool: {
          should: [
            { term: { environment: rawEnv } } as AnyMap,
            { term: { "environment.keyword": rawEnv } } as AnyMap,
          ],
          minimum_should_match: 1,
        },
      } as AnyMap);
    } else if (mode === "lower") {
      must.push({
        match_phrase: { environment: { query: rawEnv.toLowerCase() } },
      } as AnyMap);
    } else if (mode === "upper") {
      must.push({
        match_phrase: { environment: { query: rawEnv.toUpperCase() } },
      } as AnyMap);
    } else {
      must.push({ match_phrase: { environment: { query: rawEnv } } } as AnyMap);
    }
  }

  // application_name als query_string (analyze_wildcard/allow_leading_wildcard)
  const app = String(opts.application_name || "").trim();
  if (app) {
    const q =
      app.includes(" ") || /[["*?:/()\]{}]/.test(app)
        ? `"${app.replace(/"/g, '\\"')}"`
        : app;
    must.push({
      query_string: {
        query: `application_name:${q}`,
        analyze_wildcard: true,
        allow_leading_wildcard: true,
      },
    } as AnyMap);
  }

  // Weitere Felder optional weiterhin als match_phrase
  const addField = (field: string, value?: string): void => {
    const v = safeString(value).trim();
    if (!v) return;
    must.push({ match_phrase: { [field]: { query: v } } } as AnyMap);
  };
  const loggerQuery = buildElasticMessageQuery(safeString(opts.logger), [
    "logger_name",
    "logger",
  ]);
  if (loggerQuery) {
    must.push(loggerQuery as AnyMap);
  }
  addField("level", opts.level);

  // Message: Boolesche Filter-Syntax (&, |, !, AND, OR, NOT, Klammern,
  // Phrasen, implizites AND) in eine echte Elasticsearch-Query übersetzen.
  // Zuvor wurde der gesamte Ausdruck als match_phrase gesucht, sodass z.B.
  // "foo & bar" wörtlich als Phrase "foo & bar" gesucht wurde und nie traf.
  const messageQuery = buildElasticMessageQuery(
    safeString(opts.message),
    "message",
  );
  if (messageQuery) {
    must.push(messageQuery as AnyMap);
  }

  const traceId = safeString(opts.traceId).trim();
  if (traceId) {
    // lenient: a candidate field may be mapped to a non-text type.
    must.push({
      multi_match: {
        query: traceId,
        type: "phrase",
        fields: TRACE_QUERY_FIELDS,
        lenient: true,
      },
    });
  }

  // Zeitbereich – unterstütze explizites Format
  const range: AnyMap = {};
  const dateFormat = (opts as unknown as AnyMap).dateFormat;
  const fmt = safeString(dateFormat).trim();
  const duration = opts.duration;
  if (duration && safeString(duration).trim()) {
    range.gte = `now-${opts.duration}`;
    range.lte = "now";
  } else {
    if (fmt) {
      const fromStr = opts.from != null ? safeString(opts.from) : "";
      const toStr = opts.to != null ? safeString(opts.to) : "";
      if (fromStr) range.gte = fromStr;
      if (toStr) range.lte = toStr;
      if (fromStr || toStr) range.format = fmt;
    } else {
      // epoch millis oder ISO
      const num = (x: unknown): number | null =>
        typeof x === "number"
          ? x
          : /^\d+$/.test(safeString(x))
            ? Number(x)
            : null;
      const fromNum = num(opts.from as unknown);
      const toNum = num(opts.to as unknown);
      if (fromNum != null || toNum != null) {
        if (fromNum != null) range.gte = fromNum;
        if (toNum != null) range.lte = toNum;
        range.format = "epoch_millis";
      } else {
        const from = toIsoIfDate(opts.from as unknown);
        const to = toIsoIfDate(opts.to as unknown);
        if (from) range.gte = from;
        if (to) range.lte = to;
      }
    }
  }
  if (Object.keys(range).length > 0) {
    // Range-Filter gegen das konfigurierte Zeitstempel-Feld (Default `@timestamp`).
    // Siehe Hinweis bei PRIMARY_TIMESTAMP_FIELD: ein `should` über mehrere
    // Kandidatenfelder kann auf Indizes mit abweichendem Feld-Typ Shard-Fehler
    // auslösen und damit stillschweigend 0 Treffer liefern – deshalb genau EIN
    // Feld, das der Nutzer bei Bedarf im ES-Dialog überschreiben kann.
    must.push({
      range: { [resolveTimestampField(opts)]: { ...range } },
    } as AnyMap);
  }

  // Optional: level_value Mindestwert
  const lv = (opts as unknown as AnyMap).levelValueGte;
  if (lv != null && safeString(lv).trim() !== "") {
    must.push({ range: { level_value: { gte: lv } } } as AnyMap);
  }

  return {
    size: opts.size ?? 1000,
    sort: buildSortArray(opts.sort, resolveTimestampField(opts)),
    query: {
      bool: {
        must,
        filter: filter.length ? filter : [{ match_all: {} }],
        should: [],
        must_not: [],
      },
    },
    _source: { excludes: [] },
    timeout: "30s",
  };
}

async function detectElasticDialect(
  sess: PitSession,
): Promise<PitSession["dialect"] | undefined> {
  const cached = dialectCache.get(sess.baseUrl);
  if (cached && cached.expiresAt > Date.now()) return cached.dialect;
  if (cached) dialectCache.delete(sess.baseUrl);

  try {
    const url = `${sess.baseUrl}/?filter_path=version.number,version.distribution`;
    const res = await httpJsonRequest(
      "GET",
      url,
      undefined,
      sess.headers,
      sess.allowInsecureTLS,
      Math.min(sess.timeoutMs, 5000),
    );
    if (!(res.status >= 200 && res.status < 300)) return undefined;

    const version =
      res.json && typeof res.json === "object"
        ? ((res.json as AnyMap).version as AnyMap | undefined)
        : undefined;
    const distribution = safeString(version?.distribution).toLowerCase();
    const number = safeString(version?.number);
    const match = /^(\d+)(?:\.(\d+))?/.exec(number);
    const major = match ? Number(match[1]) : NaN;
    const minor = match ? Number(match[2] || 0) : NaN;
    const dialect: PitSession["dialect"] =
      distribution === "opensearch"
        ? "opensearch"
        : Number.isFinite(major) && (major < 7 || (major === 7 && minor < 10))
          ? "scroll"
          : Number.isFinite(major)
            ? "es"
            : undefined;
    if (dialect) {
      dialectCache.set(sess.baseUrl, {
        dialect,
        expiresAt: Date.now() + DIALECT_CACHE_TTL_MS,
      });
    }
    return dialect;
  } catch (e) {
    log.debug(
      "Elasticsearch version detection failed, probing pagination APIs:",
      e instanceof Error ? e.message : String(e),
    );
    return undefined;
  }
}

function buildQueryBodyWithPit(
  opts: ElasticsearchPitOptions,
  pitId: string,
): AnyMap {
  const baseBody = buildElasticSearchBody({
    ...opts,
    searchAfter: opts.searchAfter,
  });
  baseBody.size = opts.size ?? 1000;
  // Use _shard_doc as the tie-breaker for PIT queries.
  // Sorting by _id requires fielddata on the _id field, which is disabled by
  // default in Elasticsearch 8+ (indices.id_field_data.enabled=false).
  // _shard_doc is a PIT-specific sequential per-shard identifier that works
  // without fielddata and is stable across pages of the same PIT context.
  // It is supported by ES 7.12+, ES 8.x, and OpenSearch 2.x.
  const _pitSortOrd = opts.sort ?? "desc";
  baseBody.sort = [
    {
      [resolveTimestampField(opts)]: {
        order: _pitSortOrd,
        unmapped_type: "date",
      },
    },
    { _shard_doc: { order: _pitSortOrd } },
  ] as AnyMap[];
  baseBody.pit = { id: pitId, keep_alive: opts.keepAlive ?? "1m" } as AnyMap;
  const inc = Array.isArray(opts.sourceIncludes)
    ? opts.sourceIncludes
    : undefined;
  const exc = Array.isArray(opts.sourceExcludes)
    ? opts.sourceExcludes
    : undefined;
  if (inc || exc)
    baseBody._source = {
      ...(inc ? { includes: inc } : {}),
      ...(exc ? { excludes: exc } : {}),
    } as AnyMap;
  baseBody.track_total_hits =
    opts.trackTotalHits != null ? opts.trackTotalHits : false;
  if (Array.isArray(opts.searchAfter) && opts.searchAfter.length)
    baseBody.search_after = opts.searchAfter;
  return baseBody;
}

async function searchWithPit(
  sess: PitSession,
  body: AnyMap,
): Promise<{ status: number; text: string; json: AnyMap | null }> {
  const url = `${sess.baseUrl}/_search?filter_path=hits.hits._source,hits.hits.sort,hits.hits._id,hits.hits._index,hits.total`;
  const exec = (): Promise<HttpResponse> =>
    httpJsonRequest(
      "POST",
      url,
      body,
      sess.headers,
      !!sess.allowInsecureTLS,
      sess.timeoutMs,
    );
  const res = await requestWithRetry(exec, {
    maxRetries: sess.maxRetries,
    backoffBaseMs: sess.backoffBaseMs,
  });
  return {
    status: res.status,
    text: res.text,
    json: (res.json as AnyMap) || null,
  };
}

function getOrCreateSessionSyncState(
  opts: ElasticsearchPitOptions,
): PitSession {
  const baseUrl = normalizeBase(opts.url || "");
  if (!baseUrl)
    throw new Error("Elasticsearch URL (opts.url) ist erforderlich");
  const indexRaw = String(opts.index ?? "").trim();
  const index = indexRaw ? indexRaw : "_all";
  const keepAlive = String(opts.keepAlive || "5m");
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs ?? 45000));
  const maxRetries = Math.max(0, Number(opts.maxRetries ?? 4));
  const backoffBaseMs = Math.max(50, Number(opts.backoffBaseMs ?? 300));
  const headers = buildHeadersWithAuth(opts.auth);
  if (opts.pitSessionId && pitSessions.has(opts.pitSessionId)) {
    const existing = pitSessions.get(opts.pitSessionId)!;
    existing.keepAlive = keepAlive;
    existing.lastUsed = Date.now();
    existing.timeoutMs = timeoutMs;
    existing.maxRetries = maxRetries;
    existing.backoffBaseMs = backoffBaseMs;
    existing.allowInsecureTLS = !!opts.allowInsecureTLS;
    return existing;
  }
  const sessionId =
    opts.pitSessionId && !pitSessions.has(opts.pitSessionId)
      ? String(opts.pitSessionId)
      : newSessionId();
  const sess: PitSession = {
    sessionId,
    pitId: "",
    baseUrl,
    index,
    headers,
    allowInsecureTLS: !!opts.allowInsecureTLS,
    keepAlive,
    lastUsed: Date.now(),
    timeoutMs,
    maxRetries,
    backoffBaseMs,
  };
  pitSessions.set(sessionId, sess);
  return sess;
}

async function ensurePitOpened(sess: PitSession): Promise<void> {
  if (sess.pitId) return;
  sess.dialect = sess.dialect || (await detectElasticDialect(sess));
  if (sess.dialect === "scroll") return;

  if (sess.dialect === "opensearch") {
    try {
      sess.pitId = await tryOpenPitOs(
        sess.baseUrl,
        sess.index,
        sess.keepAlive,
        sess.headers,
        sess.allowInsecureTLS,
        sess.timeoutMs,
        sess.maxRetries,
        sess.backoffBaseMs,
      );
      return;
    } catch {
      sess.dialect = "scroll";
      dialectCache.set(sess.baseUrl, {
        dialect: "scroll",
        expiresAt: Date.now() + DIALECT_CACHE_TTL_MS,
      });
      return;
    }
  }

  try {
    sess.pitId = await tryOpenPitEs(
      sess.baseUrl,
      sess.index,
      sess.keepAlive,
      sess.headers,
      sess.allowInsecureTLS,
      sess.timeoutMs,
      sess.maxRetries,
      sess.backoffBaseMs,
    );
    sess.dialect = "es";
    dialectCache.set(sess.baseUrl, {
      dialect: "es",
      expiresAt: Date.now() + DIALECT_CACHE_TTL_MS,
    });
    return;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (
      /unrecognized parameter|unknown url|_pit]|\[\/\/_pit|unknown|not found|illegal_argument/i.test(
        msg,
      )
    ) {
      try {
        sess.pitId = await tryOpenPitOs(
          sess.baseUrl,
          sess.index,
          sess.keepAlive,
          sess.headers,
          sess.allowInsecureTLS,
          sess.timeoutMs,
          sess.maxRetries,
          sess.backoffBaseMs,
        );
        sess.dialect = "opensearch";
        dialectCache.set(sess.baseUrl, {
          dialect: "opensearch",
          expiresAt: Date.now() + DIALECT_CACHE_TTL_MS,
        });
        return;
      } catch (e2) {
        const m2 = e2 instanceof Error ? e2.message : String(e2);
        if (/security_exception|unauthorized|forbidden|403/.test(m2)) {
          sess.dialect = "scroll";
          dialectCache.set(sess.baseUrl, {
            dialect: "scroll",
            expiresAt: Date.now() + DIALECT_CACHE_TTL_MS,
          });
          return;
        }
        // Generischer Fallback: ältere ES-Versionen (z. B. 6.x) -> Scroll verwenden
        sess.dialect = "scroll";
        dialectCache.set(sess.baseUrl, {
          dialect: "scroll",
          expiresAt: Date.now() + DIALECT_CACHE_TTL_MS,
        });
        return;
      }
    }
    if (/security_exception|unauthorized|forbidden|403/.test(msg)) {
      sess.dialect = "scroll";
      dialectCache.set(sess.baseUrl, {
        dialect: "scroll",
        expiresAt: Date.now() + DIALECT_CACHE_TTL_MS,
      });
      return;
    }
    // Letzte Rettung: Auch hier auf Scroll wechseln, um Suche dennoch zu ermöglichen
    sess.dialect = "scroll";
    dialectCache.set(sess.baseUrl, {
      dialect: "scroll",
      expiresAt: Date.now() + DIALECT_CACHE_TTL_MS,
    });
    return;
  }
}

function parseHitsResponse(
  data: AnyMap | null,
  size: number,
): {
  entries: Entry[];
  total: number | null;
  hasMore: boolean;
  nextSearchAfter: Array<string | number> | null;
} {
  const hitsContainer = (data && data.hits) as AnyMap | undefined;
  const totalVal = (() => {
    const t = hitsContainer && hitsContainer.total;
    if (!t) return null;
    if (typeof t === "number") return t;
    if (typeof t === "object" && typeof (t as AnyMap).value === "number")
      return Number((t as AnyMap).value) || 0;
    return null;
  })();
  const hitsArray =
    hitsContainer && Array.isArray(hitsContainer.hits)
      ? (hitsContainer.hits as unknown[])
      : [];
  const out: Entry[] = [];
  for (const h of hitsArray) {
    const hObj = h && typeof h === "object" ? (h as AnyMap) : {};
    const src = hObj._source ?? hObj.fields ?? {};
    const srcObj = src && typeof src === "object" ? (src as AnyMap) : {};
    const index = hObj._index;
    const id = hObj._id;
    const indexStr = typeof index === "string" ? index : "";
    const idStr = typeof id === "string" ? id : "";
    const e = toEntry(srcObj, "", `elastic://${indexStr}/${idStr}`);
    out.push(e);
  }
  const lastHit =
    hitsArray.length > 0 ? (hitsArray[hitsArray.length - 1] as AnyMap) : null;
  const sortVals =
    lastHit && Array.isArray(lastHit.sort)
      ? (lastHit.sort as Array<string | number>)
      : null;
  // hasMore is true when we got a full page (size entries) - indicates more data might exist
  // If we got fewer entries than requested, we've reached the end
  const hasMore = hitsArray.length >= (size || 0) && sortVals !== null;
  return {
    entries: out,
    total: totalVal,
    hasMore,
    nextSearchAfter: hasMore ? sortVals : null,
  };
}

async function openScroll(
  baseUrl: string,
  index: string,
  keepAlive: string,
  size: number,
  sortOrder: "asc" | "desc" | undefined,
  headers: Record<string, string>,
  allowInsecureTLS: boolean | undefined,
  timeoutMs: number,
  maxRetries: number,
  backoffBaseMs: number,
  queryOpts?: ElasticsearchOptions,
): Promise<{ scrollId: string; entries: Entry[]; total: number | null }> {
  const idx = index && index.trim() ? index.trim() : "_all";
  const url = `${baseUrl}/${encodeURIComponent(idx)}/_search?scroll=${encodeURIComponent(keepAlive)}&ignore_unavailable=true&allow_no_indices=true&expand_wildcards=open&filter_path=hits.hits._source,hits.hits.sort,hits.hits._id,hits.hits._index,hits.total,_scroll_id`;
  const body = buildElasticSearchBody({
    ...(queryOpts || {}),
    index: idx,
    size,
    sort: sortOrder,
  } as ElasticsearchOptions);
  const exec = () =>
    httpJsonRequest("POST", url, body, headers, allowInsecureTLS, timeoutMs);
  const res = await requestWithRetry(exec, { maxRetries, backoffBaseMs });
  if (!(res.status >= 200 && res.status < 300))
    throw new Error(
      `Scroll open failed ${res.status}: ${res.text.slice(0, 800)}`,
    );
  const j = (res.json as AnyMap) || {};
  const scrollId = (j._scroll_id as string) || (j.scroll_id as string) || "";
  const { entries, total } = parseHitsResponse(j, size);
  if (!scrollId) {
    if (entries.length === 0)
      return { scrollId: "", entries: [], total: total ?? 0 };
    throw new Error("Scroll open: Keine _scroll_id im Response");
  }
  return { scrollId, entries, total };
}

async function scrollNext(
  baseUrl: string,
  keepAlive: string,
  scrollId: string,
  headers: Record<string, string>,
  allowInsecureTLS: boolean | undefined,
  timeoutMs: number,
  maxRetries: number,
  backoffBaseMs: number,
): Promise<{ scrollId: string; entries: Entry[] }> {
  const url = `${baseUrl}/_search/scroll?filter_path=hits.hits._source,hits.hits.sort,hits.hits._id,hits.hits._index,_scroll_id`;
  const body = { scroll: keepAlive, scroll_id: scrollId } as AnyMap;
  const exec = (): Promise<HttpResponse> =>
    httpJsonRequest("POST", url, body, headers, allowInsecureTLS, timeoutMs);
  const res = await requestWithRetry(exec, { maxRetries, backoffBaseMs });
  if (!(res.status >= 200 && res.status < 300))
    throw new Error(
      `Scroll next failed ${res.status}: ${res.text.slice(0, 800)}`,
    );
  const j = (res.json as AnyMap) || {};
  const newScrollId = (j._scroll_id as string) || (j.scroll_id as string) || "";
  const entries = parseHitsResponse(j, Number.MAX_SAFE_INTEGER).entries;
  if (!newScrollId && entries.length === 0)
    return { scrollId: "", entries: [] };
  if (!newScrollId)
    throw new Error("Scroll next: Keine _scroll_id im Response");
  return { scrollId: newScrollId, entries };
}

async function closeScroll(
  baseUrl: string,
  scrollId: string,
  headers: Record<string, string>,
  allowInsecureTLS: boolean | undefined,
  timeoutMs: number,
  maxRetries: number,
  backoffBaseMs: number,
): Promise<void> {
  if (!scrollId) return;
  const url = `${baseUrl}/_search/scroll`;
  const execPost = async (payload: AnyMap) => {
    const exec = () =>
      httpJsonRequest(
        "POST",
        url,
        payload,
        headers,
        allowInsecureTLS,
        timeoutMs,
      );
    const res = await requestWithRetry(exec, { maxRetries, backoffBaseMs });
    return res.status >= 200 && res.status < 300;
  };
  const tryDeletePath = async () => {
    const delUrl = `${baseUrl}/_search/scroll/${encodeURIComponent(scrollId)}`;
    const exec = () =>
      httpJsonRequest(
        "DELETE",
        delUrl,
        {},
        headers,
        allowInsecureTLS,
        timeoutMs,
      );
    const res = await requestWithRetry(exec, { maxRetries, backoffBaseMs });
    return res.status >= 200 && res.status < 300;
  };
  const ok =
    (await execPost({ scroll_id: scrollId } as AnyMap)) ||
    (await execPost({ scroll_id: [scrollId] } as AnyMap)) ||
    (await tryDeletePath());
  if (!ok) {
    log.warn("closeScroll: failed to clear scroll_id");
  }
}

// Öffentliche API: Hole eine Seite via PIT+search_after und verwalte Session
export async function fetchElasticPitPage(
  opts: ElasticsearchPitOptions,
): Promise<{
  entries: Entry[];
  total: number | null;
  hasMore: boolean;
  nextSearchAfter: Array<string | number> | null;
  pitSessionId: string;
}> {
  const sess = getOrCreateSessionSyncState(opts);
  await ensurePitOpened(sess);
  if (sess.dialect === "scroll") {
    let entries: Entry[];
    let total: number | null = null;
    if (!sess.pitId) {
      const pageSize = opts.size ?? 1000;
      const first = await openScroll(
        sess.baseUrl,
        sess.index,
        sess.keepAlive,
        pageSize,
        opts.sort,
        sess.headers,
        sess.allowInsecureTLS,
        sess.timeoutMs,
        sess.maxRetries,
        sess.backoffBaseMs,
        opts,
      );
      sess.pitId = first.scrollId;
      entries = first.entries;
      total = first.total;
      sess.scrollPageSize = pageSize;
      sess.scrollFetched = entries.length;
      sess.scrollTotal = total;
    } else {
      try {
        const next = await scrollNext(
          sess.baseUrl,
          sess.keepAlive,
          sess.pitId,
          sess.headers,
          sess.allowInsecureTLS,
          sess.timeoutMs,
          sess.maxRetries,
          sess.backoffBaseMs,
        );
        sess.pitId = next.scrollId;
        entries = next.entries;
        sess.scrollFetched = (sess.scrollFetched || 0) + entries.length;
      } catch (scrollErr) {
        // Scroll-Kontext vermutlich abgelaufen – Session aufräumen
        log.warn(
          "scrollNext failed (scroll context likely expired), cleaning up session:",
          scrollErr instanceof Error ? scrollErr.message : String(scrollErr),
        );
        pitSessions.delete(sess.sessionId);
        throw new Error(
          `Scroll-Kontext abgelaufen oder ungültig. Bitte Suche erneut starten. (${scrollErr instanceof Error ? scrollErr.message : String(scrollErr)})`,
          { cause: scrollErr },
        );
      }
    }
    const fetched = sess.scrollFetched || 0;
    const knownTotal = sess.scrollTotal;
    const hasMore =
      entries.length > 0 &&
      (typeof knownTotal === "number"
        ? fetched < knownTotal
        : entries.length >= (sess.scrollPageSize || opts.size || 1000));
    sess.lastUsed = Date.now();
    if (!hasMore) {
      try {
        if (sess.pitId)
          await closeScroll(
            sess.baseUrl,
            sess.pitId,
            sess.headers,
            sess.allowInsecureTLS,
            sess.timeoutMs,
            sess.maxRetries,
            sess.backoffBaseMs,
          );
      } catch (e) {
        log.warn(
          "Scroll close after completion failed:",
          e instanceof Error ? e.message : String(e),
        );
      } finally {
        pitSessions.delete(sess.sessionId);
      }
    }
    return {
      entries,
      total,
      hasMore,
      nextSearchAfter: null,
      pitSessionId: sess.sessionId,
    };
  }
  // Query Body bauen und Keep-Alive verlängern
  const body = buildQueryBodyWithPit(
    { ...opts, keepAlive: sess.keepAlive },
    sess.pitId,
  );
  const res = await searchWithPit(sess, body);
  if (!(res.status >= 200 && res.status < 300))
    throw new Error(
      `Elasticsearch-Fehler ${res.status}: ${res.text.slice(0, 1200)}`,
    );
  const { entries, total, hasMore, nextSearchAfter } = parseHitsResponse(
    (res.json as AnyMap) || null,
    opts.size ?? 1000,
  );
  sess.lastUsed = Date.now();
  // Wenn keine weiteren Treffer: Session hier schließen (sauberes Lifecycle)
  if (!hasMore) {
    try {
      await closePit(
        sess.baseUrl,
        sess.pitId,
        sess.headers,
        sess.allowInsecureTLS,
        sess.timeoutMs,
        sess.maxRetries,
        sess.backoffBaseMs,
        sess.dialect,
      );
    } catch (e) {
      log.warn(
        "PIT close after completion failed:",
        e instanceof Error ? e.message : String(e),
      );
    } finally {
      pitSessions.delete(sess.sessionId);
    }
  }
  return {
    entries,
    total,
    hasMore,
    nextSearchAfter,
    pitSessionId: sess.sessionId,
  };
}

// Öffentliche API: Session explizit schließen
export async function closeElasticPitSession(sessionId: string): Promise<void> {
  try {
    if (!sessionId) return;
    const sess = pitSessions.get(sessionId);
    if (!sess) return;
    if (sess.pitId) {
      try {
        if (sess.dialect === "scroll") {
          await closeScroll(
            sess.baseUrl,
            sess.pitId,
            sess.headers,
            sess.allowInsecureTLS,
            sess.timeoutMs,
            sess.maxRetries,
            sess.backoffBaseMs,
          );
        } else {
          await closePit(
            sess.baseUrl,
            sess.pitId,
            sess.headers,
            sess.allowInsecureTLS,
            sess.timeoutMs,
            sess.maxRetries,
            sess.backoffBaseMs,
            sess.dialect,
          );
        }
      } catch (e) {
        log.warn(
          "PIT/Scroll close failed:",
          e instanceof Error ? e.message : String(e),
        );
      }
    }
  } finally {
    pitSessions.delete(sessionId);
  }
}

export {
  DEFAULT_STREAM_PARSE_CHUNK_SIZE,
  DEFAULT_STREAM_PARSE_THRESHOLD_BYTES,
  getStreamParseStrategy,
  parsePaths,
  parsePathsAsync,
  parsePathAsync,
  parseTextLines,
  parseJsonFile,
  parseZipFile,
  streamParseFile,
  toEntry,
};
