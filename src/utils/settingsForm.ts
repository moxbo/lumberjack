import type { Settings } from "../types/ipc";
import type { SettingsFormState, ThemeMode } from "../types/renderer";
import { isValidLiveEntryLimit } from "./liveIngestionLimit";
import {
  DEFAULT_SETTINGS,
  isValidPollIntervalSec,
  isValidTcpPort,
} from "../constants/settings";

const MB = 1024 * 1024;
const numberOr = (value: unknown, fallback: number): number => {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric !== 0 ? numeric : fallback;
};
const theme = (value: unknown): ThemeMode =>
  value === "light" || value === "dark" ? value : DEFAULT_SETTINGS.themeMode;
const heapSize = (value: unknown): number =>
  Math.max(512, Math.min(8192, numberOr(value, DEFAULT_SETTINGS.heapSizeMB)));

export function normalizeSettingsForm(
  settings: Partial<Settings>,
): SettingsFormState {
  return {
    tcpPort: isValidTcpPort(settings.tcpPort)
      ? settings.tcpPort
      : DEFAULT_SETTINGS.tcpPort,
    httpUrl: settings.httpUrl ?? DEFAULT_SETTINGS.httpUrl,
    httpIntervalSec: isValidPollIntervalSec(settings.httpPollInterval)
      ? settings.httpPollInterval
      : DEFAULT_SETTINGS.httpPollInterval,
    logToFile: !!settings.logToFile,
    logFilePath: settings.logFilePath ?? "",
    logMaxMB: Math.max(
      1,
      numberOr(settings.logMaxBytes, DEFAULT_SETTINGS.logMaxBytes) / MB,
    ),
    logMaxBackups: Math.max(
      0,
      Number.isFinite(settings.logMaxBackups)
        ? settings.logMaxBackups!
        : DEFAULT_SETTINGS.logMaxBackups,
    ),
    themeMode: theme(settings.themeMode),
    elasticUrl: settings.elasticUrl ?? "",
    elasticSize: Math.max(
      1,
      numberOr(settings.elasticSize, DEFAULT_SETTINGS.elasticSize),
    ),
    elasticUser: settings.elasticUser ?? "",
    elasticPassNew: "",
    elasticPassClear: false,
    elasticMaxParallel: Math.max(
      1,
      numberOr(
        settings.elasticMaxParallel,
        DEFAULT_SETTINGS.elasticMaxParallel,
      ),
    ),
    allowPrerelease: !!settings.allowPrerelease,
    heapSizeMB: heapSize(settings.heapSizeMB),
    filterDiagnosticsEnabled: settings.filterDiagnosticsEnabled === true,
    liveEntryLimit: isValidLiveEntryLimit(settings.liveEntryLimit)
      ? settings.liveEntryLimit
      : DEFAULT_SETTINGS.liveEntryLimit,
  };
}

export function settingsFormPatch(
  form: SettingsFormState,
  elasticMaxParallel = DEFAULT_SETTINGS.elasticMaxParallel,
): Partial<Settings> | null {
  const port = Number(form.tcpPort);
  if (!isValidTcpPort(port)) return null;
  if (!isValidLiveEntryLimit(form.liveEntryLimit)) return null;
  const patch: Partial<Settings> = {
    tcpPort: port,
    httpUrl: form.httpUrl.trim(),
    httpPollInterval: Math.max(
      1,
      numberOr(form.httpIntervalSec, DEFAULT_SETTINGS.httpPollInterval),
    ),
    logToFile: form.logToFile,
    logFilePath: form.logFilePath.trim(),
    logMaxBytes: Math.round(
      Math.max(1, numberOr(form.logMaxMB, DEFAULT_SETTINGS.logMaxBytes / MB)) *
        MB,
    ),
    logMaxBackups: Math.max(0, numberOr(form.logMaxBackups, 0)),
    themeMode: theme(form.themeMode),
    elasticUrl: form.elasticUrl.trim(),
    elasticSize: Math.max(
      1,
      numberOr(form.elasticSize, DEFAULT_SETTINGS.elasticSize),
    ),
    elasticUser: form.elasticUser.trim(),
    elasticMaxParallel: Math.max(
      1,
      numberOr(form.elasticMaxParallel, elasticMaxParallel),
    ),
    allowPrerelease: form.allowPrerelease,
    heapSizeMB: heapSize(form.heapSizeMB),
    liveEntryLimit: form.liveEntryLimit,
    filterDiagnosticsEnabled: form.filterDiagnosticsEnabled === true,
  };
  if (form.elasticPassClear) patch.elasticPassClear = true;
  else if (form.elasticPassNew.trim())
    patch.elasticPassPlain = form.elasticPassNew.trim();
  return patch;
}
