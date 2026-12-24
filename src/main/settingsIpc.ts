import { app, ipcMain } from "electron";
import log from "electron-log/main";
import * as path from "node:path";
import { setLocale, t } from "../locales/mainI18n";
import type { SettingsService } from "../services/SettingsService";
import type { Settings, SettingsResult } from "../types/ipc";

interface SettingsIpcDependencies {
  settingsService: Pick<
    SettingsService,
    "get" | "validate" | "encryptSecret" | "update" | "save"
  >;
  onLoggingSettingsChanged?: () => Promise<void>;
  updateWindowTitles: () => void;
  updateAppMenu: () => void;
}

export function registerSettingsIpc({
  settingsService,
  onLoggingSettingsChanged,
  updateWindowTitles,
  updateAppMenu,
}: SettingsIpcDependencies): void {
  ipcMain.handle("settings:get", (): SettingsResult => {
    try {
      return { ok: true, settings: settingsService.get() };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error("Error getting settings:", message);
      return { ok: false, error: message };
    }
  });

  ipcMain.handle("settings:getDefaultLogPath", (): string => {
    try {
      return log.transports.file.getFile().path;
    } catch {
      return path.join(app.getPath("logs"), "main.log");
    }
  });

  // Keychain operations may finish out of order. Queue mutations and saves,
  // but leave the logging barrier outside the queue so other patches can proceed.
  let tail: Promise<unknown> = Promise.resolve();
  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const pending = tail.then(operation);
    tail = pending.catch(() => undefined);
    return pending;
  }

  ipcMain.handle(
    "settings:set",
    async (_event, patch: Partial<Settings>): Promise<SettingsResult> => {
      try {
        if (!patch || typeof patch !== "object")
          return { ok: false, error: t("main.errors.invalidPatch") };

        const {
          elasticPassPlain,
          elasticPassClear,
          httpAuthHeaderPlain,
          httpAuthHeaderClear,
          ...changes
        } = patch;
        const validation = settingsService.validate(changes);
        if (!validation.success) return { ok: false, error: validation.error };

        await serialize(async () => {
          if (elasticPassClear) changes.elasticPassEnc = "";
          else if (elasticPassPlain?.trim()) {
            changes.elasticPassEnc = await settingsService.encryptSecret(
              elasticPassPlain.trim(),
            );
          }
          if (httpAuthHeaderClear) changes.httpAuthHeaderEnc = "";
          else if (httpAuthHeaderPlain?.trim()) {
            changes.httpAuthHeaderEnc = await settingsService.encryptSecret(
              httpAuthHeaderPlain.trim(),
            );
          }
          settingsService.update(changes);
        });
        if (
          ["logToFile", "logFilePath", "logMaxBytes", "logMaxBackups"].some(
            (key) => Object.hasOwn(changes, key),
          )
        ) {
          await onLoggingSettingsChanged?.();
        }

        if (!(await serialize(() => settingsService.save())))
          return { ok: false, error: t("main.errors.saveFailed") };

        const { locale, follow } = patch;
        const localeChanged = locale === "de" || locale === "en";
        if (localeChanged) setLocale(locale);
        updateWindowTitles();
        if (typeof follow === "boolean" || localeChanged) updateAppMenu();
        return { ok: true, settings: settingsService.get() };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log.error("Error setting settings:", message);
        return { ok: false, error: message };
      }
    },
  );
}
