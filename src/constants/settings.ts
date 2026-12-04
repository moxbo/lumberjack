import type { Settings } from "../types/ipc";
import { DEFAULT_LIVE_ENTRY_LIMIT } from "../utils/liveIngestionLimit";

/** Persisted application defaults, shared by Main, renderer and schema tooling. */
export const DEFAULT_SETTINGS = {
  windowBounds: { width: 1200, height: 800 },
  isMaximized: false,
  tcpPort: 4445,
  httpUrl: "",
  httpPollInterval: 5, // seconds
  httpTailEmitInitial: false,
  httpTailAllowInsecureSSL: false,
  httpAuthHeaderEnc: "",
  logToFile: false,
  logFilePath: "",
  logMaxBytes: 10 * 1024 * 1024,
  logMaxBackups: 3,
  elasticUrl: "",
  elasticUser: "",
  elasticPassEnc: "",
  elasticSize: 10_000,
  elasticMaxParallel: 1,
  themeMode: "system",
  locale: "en",
  histLogger: [],
  histAppName: [],
  histEnvironment: [],
  histIndex: [],
  lastEnvironmentCase: "original",
  lastTimestampField: "",
  allowPrerelease: false,
  heapSizeMB: 4096,
  liveEntryLimit: DEFAULT_LIVE_ENTRY_LIMIT,
  filterDiagnosticsEnabled: false,
} satisfies Settings;

export function isValidTcpPort(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 65535
  );
}

export function isValidPollIntervalSec(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1;
}

/** Only the old `httpInterval` key was in milliseconds. Never infer units from magnitude. */
export function migrateLegacyPollInterval(
  input: Record<string, unknown>,
): Record<string, unknown> {
  if (!("httpInterval" in input)) return input;
  const { httpInterval: legacyMs, ...settings } = input;
  if (
    settings.httpPollInterval == null &&
    typeof legacyMs === "number" &&
    Number.isInteger(legacyMs) &&
    legacyMs >= 500 &&
    legacyMs <= 300_000
  ) {
    return { ...settings, httpPollInterval: Math.max(1, legacyMs / 1000) };
  }
  return settings;
}
