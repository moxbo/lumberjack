/**
 * Elasticsearch query dialog and history. Its date range affects server requests only.
 */
import { useState } from "preact/hooks";
import logger from "../utils/logger";
import { getSettings, patchSettingsQuiet } from "../utils/typedApi";
import type { ElasticFormState, TimeFormState } from "../types/renderer";

interface ElasticQueryDialogOptions {
  showAlert: (msg: string) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  /** Lazily read the last Elastic search form (owned by useElasticSearch). */
  getLastEsForm: () => ElasticFormState | null;
}

export function useElasticQueryDialog({
  showAlert,
  t,
  getLastEsForm,
}: ElasticQueryDialogOptions) {
  const [showTimeDialog, setShowTimeDialog] = useState<boolean>(false);
  const [timeForm, setTimeForm] = useState<TimeFormState>({
    enabled: true,
    mode: "relative",
    duration: "15m",
    from: "",
    to: "",
    application_name: "",
    logger: "",
    level: "",
    environment: "",
    index: "",
    environmentCase: "original",
  });

  // Filter-Historien
  // Entfernt: persistente Logger-Historie; stattdessen flüchtige Verlaufslisten
  const [histAppName, setHistAppName] = useState<string[]>([]);
  const [histEnvironment, setHistEnvironment] = useState<string[]>([]);
  // Index history
  const [histIndex, setHistIndex] = useState<string[]>([]);

  // The range belongs to the query form; opening it never changes the list.
  async function openElasticDialog(): Promise<void> {
    // Helper: get last used values from in-memory history or settings as fallback
    const getLasts = async (): Promise<{
      lastApp: string;
      lastEnv: string;
      lastIndex: string;
      lastEnvCase: ElasticFormState["environmentCase"] | undefined;
      lastTimestampField: string;
    }> => {
      let lastApp =
        (histAppName && histAppName.length > 0 ? String(histAppName[0]) : "") ||
        "";
      let lastEnv =
        (histEnvironment && histEnvironment.length > 0
          ? String(histEnvironment[0])
          : "") || "";
      let lastIndex =
        (histIndex && histIndex.length > 0 ? String(histIndex[0]) : "") || "";
      let lastEnvCase: ElasticFormState["environmentCase"] | undefined;
      let lastTimestampField = "";
      try {
        const r = await getSettings();
        if (!lastApp && Array.isArray(r?.histAppName) && r.histAppName.length)
          lastApp = String(r.histAppName[0] || "");
        if (
          !lastEnv &&
          Array.isArray(r?.histEnvironment) &&
          r.histEnvironment.length
        )
          lastEnv = String(r.histEnvironment[0] || "");
        if (!lastIndex && Array.isArray(r?.histIndex) && r.histIndex.length)
          lastIndex = String(r.histIndex[0] || "");
        if (r && typeof r.lastEnvironmentCase === "string")
          lastEnvCase = r.lastEnvironmentCase;
        if (r && typeof r.lastTimestampField === "string")
          lastTimestampField = r.lastTimestampField;
      } catch {
        // ignore
      }
      return { lastApp, lastEnv, lastIndex, lastEnvCase, lastTimestampField };
    };

    const { lastApp, lastEnv, lastIndex, lastEnvCase, lastTimestampField } =
      await getLasts();
    const prev = getLastEsForm();
    setTimeForm((draft) => ({
      enabled: true,
      mode: draft.mode,
      duration: draft.duration,
      from: draft.from,
      to: draft.to,
      application_name: lastApp,
      logger: "",
      level: "",
      environment: lastEnv,
      index: prev?.index || lastIndex,
      environmentCase:
        prev?.environmentCase ||
        lastEnvCase ||
        draft.environmentCase ||
        "original",
      timestampField:
        prev?.timestampField ||
        lastTimestampField ||
        draft.timestampField ||
        "",
    }));
    setShowTimeDialog(true);
  }

  // Setzt das lokale Formular zurück und schließt den Dialog
  function resetQueryForm(): void {
    setTimeForm({
      enabled: true,
      mode: "relative",
      duration: "15m",
      from: "",
      to: "",
      application_name: "",
      logger: "",
      level: "",
      environment: "",
      index: "",
      environmentCase: "original",
    });
    setShowTimeDialog(false);
  }

  // History-Pflege für Elastic-Dialog
  function addToHistory(kind: "app" | "env" | "index", val: string): void {
    const v = String(val || "").trim();
    if (!v) return;
    if (kind === "app") {
      setHistAppName((prev) => {
        const list = [v, ...prev.filter((x) => x !== v)].slice(0, 10);
        try {
          patchSettingsQuiet({ histAppName: list });
        } catch (e) {
          logger.error("Failed to save histAppName settings:", e);
          showAlert(t("errors.histAppNameSaveFailed"));
        }
        return list;
      });
    } else if (kind === "env") {
      setHistEnvironment((prev) => {
        const list = [v, ...prev.filter((x) => x !== v)].slice(0, 10);
        try {
          patchSettingsQuiet({ histEnvironment: list });
        } catch (e) {
          logger.error("Failed to save histEnvironment settings:", e);
          showAlert(t("errors.histEnvironmentSaveFailed"));
        }
        return list;
      });
    } else if (kind === "index") {
      setHistIndex((prev) => {
        const list = [v, ...prev.filter((x) => x !== v)].slice(0, 10);
        try {
          patchSettingsQuiet({ histIndex: list });
        } catch (e) {
          logger.error("Failed to save histIndex settings:", e);
          showAlert(t("errors.histIndexSaveFailed"));
        }
        return list;
      });
    }
  }

  return {
    showTimeDialog,
    setShowTimeDialog,
    timeForm,
    setTimeForm,
    openElasticDialog,
    resetQueryForm,
    histAppName,
    setHistAppName,
    histEnvironment,
    setHistEnvironment,
    histIndex,
    setHistIndex,
    addToHistory,
  };
}
