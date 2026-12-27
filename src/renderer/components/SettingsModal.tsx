/**
 * Settings dialog with macOS-inspired categories and controls.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { type Locale, useI18n } from "../../utils/i18n";
import { DEFAULT_SETTINGS } from "../../constants/settings";
import logger from "../../utils/logger";
import type {
  SettingsFormState as SettingsForm,
  SettingsTab,
} from "../../types/renderer";
import { useFeatureFlags } from "../../hooks";
import { FeatureFlagsPanel } from "./FeatureFlagsPanel";
import { FilterDiagnosticsPanel } from "./FilterDiagnosticsPanel";
import type { FilterDiagnostics } from "../filterDiagnostics";
import type { JSX, TargetedKeyboardEvent } from "preact";
import {
  getDefaultLogPath as typedGetDefaultLogPath,
  windowPermsSet,
  chooseLogFile,
  autoUpdaterCheck,
  onAutoUpdaterStatus,
} from "../../utils/typedApi";

// SVG Icons for tabs
const TabIcons: Record<SettingsTab, JSX.Element> = {
  general: (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    >
      <path d="M4 7h16M4 17h16" />
      <circle cx="9" cy="7" r="3" fill="var(--color-bg-paper)" />
      <circle cx="15" cy="17" r="3" fill="var(--color-bg-paper)" />
    </svg>
  ),
  tcp: (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5 12h14" />
      <path d="M12 5v14" />
      <circle cx="12" cy="12" r="10" />
    </svg>
  ),
  http: (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M2 12h20" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  ),
  elastic: (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <ellipse cx="12" cy="5" rx="9" ry="3" />
      <path d="M3 5v14a9 3 0 0 0 18 0V5" />
      <path d="M3 12a9 3 0 0 0 18 0" />
    </svg>
  ),
  logging: (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
      <path d="M10 9H8" />
    </svg>
  ),
  appearance: (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
    </svg>
  ),
  features: (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 2L2 7l10 5 10-5-10-5z" />
      <path d="M2 17l10 5 10-5" />
      <path d="M2 12l10 5 10-5" />
    </svg>
  ),
};

const SETTINGS_CATEGORIES = [
  { id: "general", tab: "general", icon: "general" },
  { id: "appearance", tab: "appearance", icon: "appearance" },
  { id: "connections", tab: "tcp", icon: "http" },
  { id: "logging", tab: "logging", icon: "logging" },
  { id: "advanced", tab: "features", icon: "features" },
] as const;

const CONNECTION_TABS = ["tcp", "http", "elastic"] as const;

interface SettingsModalProps {
  open: boolean;
  filterDiagnostics: FilterDiagnostics | null;
  tab: SettingsTab;
  form: SettingsForm;
  elasticHasPass: boolean;
  canTcpControlWindow: boolean;
  locale: string;
  onTabChange: (tab: SettingsTab) => void;
  onFormChange: (form: SettingsForm) => void;
  onCanTcpControlWindowChange: (value: boolean) => void;
  onLocaleChange: (locale: Locale) => void;
  onSave: () => Promise<void>;
  onClose: () => void;
  applyThemeMode: (mode: string | null | undefined) => void;
}

/**
 * Inline row in the settings dialog that lets the user manually trigger
 * an update check. Reflects the resulting status (checking / up-to-date /
 * available / failed) without depending on the global update toast.
 */
function UpdateCheckRow(): JSX.Element {
  const { t } = useI18n();
  type CheckState =
    | { kind: "idle" }
    | { kind: "checking" }
    | { kind: "upToDate"; version: string }
    | { kind: "available"; version: string }
    | { kind: "failed"; error: string };

  const [state, setState] = useState<CheckState>({ kind: "idle" });
  // Only react to status events that originated from a user-triggered check
  // in this row, otherwise the global update flow would override our state.
  const [active, setActive] = useState(false);

  useEffect(() => {
    if (!active) return;
    const unsubscribe = onAutoUpdaterStatus(
      (status: {
        status: string;
        info?: { version?: string };
        error?: string;
      }) => {
        switch (status.status) {
          case "checking":
            setState({ kind: "checking" });
            break;
          case "available":
          case "available-portable":
          case "downloaded":
            setState({
              kind: "available",
              version: status.info?.version ?? "?",
            });
            setActive(false);
            break;
          case "not-available":
            setState({
              kind: "upToDate",
              version: status.info?.version ?? "",
            });
            setActive(false);
            break;
          case "error":
            setState({
              kind: "failed",
              error: status.error ?? "unknown",
            });
            setActive(false);
            break;
          default:
            // ignore downloading/installing for inline status
            break;
        }
      },
    );
    return () => {
      unsubscribe?.();
    };
  }, [active]);

  const onClick = async () => {
    setState({ kind: "checking" });
    setActive(true);
    try {
      await autoUpdaterCheck();
    } catch (e) {
      logger.warn("[SettingsModal] manual update check failed:", e);
      setState({
        kind: "failed",
        error: e instanceof Error ? e.message : String(e),
      });
      setActive(false);
    }
  };

  let statusEl: JSX.Element | null = null;
  if (state.kind === "checking") {
    statusEl = (
      <span className="settings-field-hint">
        {t("settings.updates.checking")}
      </span>
    );
  } else if (state.kind === "upToDate") {
    statusEl = (
      <span className="settings-field-hint settings-update-ok">
        {t("settings.updates.upToDate", { version: state.version })}
      </span>
    );
  } else if (state.kind === "available") {
    statusEl = (
      <span className="settings-field-hint settings-update-available">
        {t("settings.updates.available", { version: state.version })}
      </span>
    );
  } else if (state.kind === "failed") {
    statusEl = (
      <span className="settings-field-hint settings-update-error">
        {t("settings.updates.checkFailed", { error: state.error })}
      </span>
    );
  }

  return (
    <div className="settings-field">
      <span className="settings-label">{t("settings.updates.checkNow")}</span>
      <p className="settings-field-hint">
        {t("settings.updates.checkNowHint")}
      </p>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "0.75rem",
          flexWrap: "wrap",
          marginTop: "0.5rem",
        }}
      >
        <button
          type="button"
          className="settings-btn settings-btn-secondary"
          onClick={onClick}
          disabled={state.kind === "checking"}
        >
          {state.kind === "checking"
            ? t("settings.updates.checking")
            : t("settings.updates.checkNow")}
        </button>
        <span role="status" aria-live="polite">
          {statusEl}
        </span>
      </div>
    </div>
  );
}

export function SettingsModal({
  open,
  filterDiagnostics,
  tab,
  form,
  elasticHasPass,
  canTcpControlWindow,
  locale,
  onTabChange,
  onFormChange,
  onCanTcpControlWindowChange,
  onLocaleChange,
  onSave,
  onClose,
  applyThemeMode,
}: SettingsModalProps) {
  const { t } = useI18n();
  const { features, loading } = useFeatureFlags();
  const [defaultLogPath, setDefaultLogPath] = useState<string>("");
  const [compactNavigation, setCompactNavigation] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 640px)");
    const update = () => setCompactNavigation(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement;
    dialogRef.current
      ?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
      ?.focus();
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, [open]);

  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [tab]);

  // Load default log path when modal opens
  useEffect(() => {
    if (open && !defaultLogPath) {
      typedGetDefaultLogPath()
        .then(setDefaultLogPath)
        .catch(() => {
          // Fallback if API call fails
          setDefaultLogPath("");
        });
    }
  }, [open, defaultLogPath]);

  if (!open) return null;

  // Feature-Status prüfen
  // Ein Feature ist deaktiviert wenn: nicht loading UND enabled explizit false ist
  const tcpEnabled = loading || features["TCP_SERVER"]?.enabled !== false;
  const httpEnabled = loading || features["HTTP_POLLING"]?.enabled !== false;
  const elasticEnabled =
    loading || features["ELASTICSEARCH"]?.enabled !== false;
  const fileLoggingEnabled =
    loading || features["FILE_LOGGING"]?.enabled !== false;

  const handleClose = () => {
    applyThemeMode(form.themeMode);
    onClose();
  };

  const handleSave = async () => {
    await onSave();
    // Modal closes automatically on success via the hook
  };

  const category =
    tab === "tcp" || tab === "http" || tab === "elastic"
      ? "connections"
      : tab === "features"
        ? "advanced"
        : tab;

  const handleDialogKeyDown = (
    event: TargetedKeyboardEvent<HTMLDivElement>,
  ) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      handleClose();
    } else if (event.key === "Tab") {
      const controls = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]',
        ),
      ).filter(
        (control) =>
          control.tabIndex >= 0 && control.getClientRects().length > 0,
      );
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  };

  return (
    <div className="modal-backdrop settings-backdrop" onClick={handleClose}>
      <div
        className="modal modal-settings modal-settings-modern"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onKeyDown={handleDialogKeyDown}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="settings-header">
          <h3 id="settings-title">{t("settings.title")}</h3>
          <button
            className="settings-close-btn"
            onClick={handleClose}
            aria-label={t("settings.close")}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Main Content with Sidebar */}
        <div className="settings-layout">
          {/* Sidebar Navigation */}
          <nav
            className="settings-sidebar"
            role="tablist"
            aria-orientation={compactNavigation ? "horizontal" : "vertical"}
            aria-label={t("settings.navAriaLabel")}
          >
            {SETTINGS_CATEGORIES.map((item, index) => (
              <button
                key={item.id}
                id={`settings-tab-${item.id}`}
                type="button"
                className={`settings-nav-item${category === item.id ? " active" : ""}`}
                role="tab"
                aria-selected={category === item.id}
                aria-controls="settings-panel"
                tabIndex={category === item.id ? 0 : -1}
                onClick={() =>
                  onTabChange(
                    item.id === "connections" && category === "connections"
                      ? tab
                      : item.tab,
                  )
                }
                onKeyDown={(event) => {
                  let nextIndex: number;
                  switch (event.key) {
                    case "ArrowDown":
                    case "ArrowRight":
                      nextIndex = (index + 1) % SETTINGS_CATEGORIES.length;
                      break;
                    case "ArrowUp":
                    case "ArrowLeft":
                      nextIndex =
                        (index + SETTINGS_CATEGORIES.length - 1) %
                        SETTINGS_CATEGORIES.length;
                      break;
                    case "Home":
                      nextIndex = 0;
                      break;
                    case "End":
                      nextIndex = SETTINGS_CATEGORIES.length - 1;
                      break;
                    default:
                      return;
                  }
                  event.preventDefault();
                  const next = SETTINGS_CATEGORIES[nextIndex];
                  if (next) {
                    onTabChange(next.tab);
                    document.getElementById(`settings-tab-${next.id}`)?.focus();
                  }
                }}
              >
                <span className="settings-nav-icon" aria-hidden="true">
                  {TabIcons[item.icon]}
                </span>
                <span className="settings-nav-label">
                  {t("settings.tabs." + item.id)}
                </span>
              </button>
            ))}
          </nav>

          {/* Content Area */}
          <div
            className="settings-content"
            ref={contentRef}
            id="settings-panel"
            role="tabpanel"
            aria-labelledby={`settings-tab-${category}`}
            tabIndex={0}
          >
            {category === "connections" && (
              <div
                className="settings-connection-selector"
                role="group"
                aria-label={t("settings.tabs.connections")}
              >
                {CONNECTION_TABS.map((connection) => (
                  <button
                    type="button"
                    className="settings-connection-btn"
                    aria-pressed={tab === connection}
                    onClick={() => onTabChange(connection)}
                  >
                    {t(`settings.tabs.${connection}`)}
                  </button>
                ))}
              </div>
            )}
            {/* TCP Tab */}
            {tab === "tcp" && (
              <div className="settings-panel">
                <div className="settings-panel-header">
                  <h4>{t("settings.tabs.tcp")}</h4>
                  <p className="settings-panel-description">
                    {t("settings.descriptions.tcp")}
                  </p>
                </div>
                {!tcpEnabled && (
                  <div className="feature-disabled-warning">
                    {t("featureFlags.disabledWarning")}
                  </div>
                )}
                <div className="settings-card">
                  <div className="settings-field">
                    <label className="settings-label" htmlFor="tcp-port">
                      {t("settings.tcp.port")}
                    </label>
                    <p className="settings-field-hint">
                      {t("settings.descriptions.tcpPortHint")}
                    </p>
                    <input
                      id="tcp-port"
                      type="number"
                      min="1"
                      max="65535"
                      value={form.tcpPort}
                      disabled={!tcpEnabled}
                      className="settings-input"
                      onInput={(e) =>
                        onFormChange({
                          ...form,
                          tcpPort: Number(e.currentTarget.value || 0),
                        })
                      }
                    />
                  </div>
                  <div className="settings-field">
                    <label className="settings-checkbox-label">
                      <input
                        type="checkbox"
                        className="settings-checkbox"
                        checked={canTcpControlWindow}
                        disabled={!tcpEnabled}
                        onChange={async (e) => {
                          const v = e.currentTarget.checked;
                          onCanTcpControlWindowChange(v);
                          try {
                            await windowPermsSet({ canTcpControl: v });
                          } catch (err) {
                            logger.warn("windowPermsSet failed:", err);
                          }
                        }}
                      />
                      <span className="settings-checkbox-text">
                        <span className="settings-checkbox-title">
                          {t("settings.tcp.windowControl")}
                        </span>
                        <span className="settings-checkbox-hint">
                          {t("settings.descriptions.tcpWindowControlHint")}
                        </span>
                      </span>
                    </label>
                  </div>
                </div>
              </div>
            )}

            {/* HTTP Tab */}
            {tab === "http" && (
              <div className="settings-panel">
                <div className="settings-panel-header">
                  <h4>{t("settings.tabs.http")}</h4>
                  <p className="settings-panel-description">
                    {t("settings.descriptions.http")}
                  </p>
                </div>
                {!httpEnabled && (
                  <div className="feature-disabled-warning">
                    {t("featureFlags.disabledWarning")}
                  </div>
                )}
                <div className="settings-card">
                  <div className="settings-field">
                    <label className="settings-label" htmlFor="http-url">
                      {t("settings.http.url")}
                    </label>
                    <p className="settings-field-hint">
                      {t("settings.descriptions.httpUrlHint")}
                    </p>
                    <input
                      id="http-url"
                      type="text"
                      value={form.httpUrl}
                      disabled={!httpEnabled}
                      className="settings-input"
                      onInput={(e) =>
                        onFormChange({
                          ...form,
                          httpUrl: e.currentTarget.value,
                        })
                      }
                      placeholder="https://…/logs.json"
                    />
                  </div>
                  <div className="settings-field">
                    <label className="settings-label" htmlFor="http-interval">
                      {t("settings.http.interval")}
                    </label>
                    <p className="settings-field-hint">
                      {t("settings.descriptions.httpIntervalHint")}
                    </p>
                    <input
                      id="http-interval"
                      type="number"
                      min="1"
                      step="any"
                      value={form.httpIntervalSec}
                      disabled={!httpEnabled}
                      className="settings-input"
                      onInput={(e) =>
                        onFormChange({
                          ...form,
                          httpIntervalSec: Number(
                            e.currentTarget.value ||
                              DEFAULT_SETTINGS.httpPollInterval,
                          ),
                        })
                      }
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Elasticsearch Tab */}
            {tab === "elastic" && (
              <div className="settings-panel">
                <div className="settings-panel-header">
                  <h4>{t("settings.tabs.elastic")}</h4>
                  <p className="settings-panel-description">
                    {t("settings.descriptions.elastic")}
                  </p>
                </div>
                {!elasticEnabled && (
                  <div className="feature-disabled-warning">
                    {t("featureFlags.disabledWarning")}
                  </div>
                )}
                <div className="settings-card">
                  <div className="settings-field">
                    <label className="settings-label" htmlFor="es-url">
                      {t("settings.elastic.url")}
                    </label>
                    <p className="settings-field-hint">
                      {t("settings.descriptions.elasticUrlHint")}
                    </p>
                    <input
                      id="es-url"
                      type="text"
                      value={form.elasticUrl}
                      disabled={!elasticEnabled}
                      className="settings-input"
                      onInput={(e) =>
                        onFormChange({
                          ...form,
                          elasticUrl: e.currentTarget.value,
                        })
                      }
                      placeholder="https://es:9200"
                    />
                  </div>

                  <div className="settings-field-group">
                    <div className="settings-field">
                      <label className="settings-label" htmlFor="es-size">
                        {t("settings.elastic.size")}
                      </label>
                      <p className="settings-field-hint">
                        {t("settings.descriptions.elasticSizeHint")}
                      </p>
                      <input
                        id="es-size"
                        type="number"
                        min="1"
                        max="500000"
                        value={form.elasticSize}
                        disabled={!elasticEnabled}
                        className="settings-input"
                        onInput={(e) =>
                          onFormChange({
                            ...form,
                            elasticSize: Math.min(
                              500000,
                              Math.max(
                                1,
                                Number(
                                  e.currentTarget.value ||
                                    DEFAULT_SETTINGS.elasticSize,
                                ),
                              ),
                            ),
                          })
                        }
                      />
                    </div>
                    <div className="settings-field">
                      <label className="settings-label" htmlFor="es-parallel">
                        {t("settings.elastic.maxParallel")}
                      </label>
                      <p className="settings-field-hint">
                        {t("settings.descriptions.elasticParallelHint")}
                      </p>
                      <input
                        id="es-parallel"
                        type="number"
                        min="1"
                        max="8"
                        value={form.elasticMaxParallel || 1}
                        disabled={!elasticEnabled}
                        className="settings-input"
                        onInput={(e) =>
                          onFormChange({
                            ...form,
                            elasticMaxParallel: Math.max(
                              1,
                              Number(e.currentTarget.value || 1),
                            ),
                          })
                        }
                      />
                    </div>
                  </div>

                  <div className="settings-divider" />

                  <div className="settings-field-group">
                    <div className="settings-field">
                      <label className="settings-label" htmlFor="es-user">
                        {t("settings.elastic.user")}
                      </label>
                      <input
                        id="es-user"
                        type="text"
                        value={form.elasticUser}
                        disabled={!elasticEnabled}
                        className="settings-input"
                        onInput={(e) =>
                          onFormChange({
                            ...form,
                            elasticUser: e.currentTarget.value,
                          })
                        }
                        placeholder="user"
                      />
                    </div>
                    <div className="settings-field">
                      <label className="settings-label" htmlFor="es-pass">
                        {t("settings.elastic.password")}
                      </label>
                      <div className="settings-input-group">
                        <input
                          id="es-pass"
                          type="password"
                          value={form.elasticPassNew}
                          disabled={!elasticEnabled}
                          className="settings-input"
                          onInput={(e) =>
                            onFormChange({
                              ...form,
                              elasticPassNew: e.currentTarget.value,
                              elasticPassClear: false,
                            })
                          }
                          placeholder={
                            elasticHasPass
                              ? t("settings.elastic.passwordSet")
                              : t("settings.elastic.passwordPlaceholder")
                          }
                        />
                        <button
                          type="button"
                          className="settings-btn-secondary"
                          disabled={!elasticEnabled}
                          onClick={() =>
                            onFormChange({
                              ...form,
                              elasticPassNew: "",
                              elasticPassClear: true,
                            })
                          }
                          title={t("settings.elastic.passwordDelete")}
                        >
                          {t("settings.elastic.passwordDeleteButton")}
                        </button>
                      </div>
                      <p className="settings-field-hint">
                        {elasticHasPass && !form.elasticPassClear
                          ? t("settings.elastic.passwordCurrentSet")
                          : t("settings.elastic.passwordCurrentNotSet")}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Logging Tab */}
            {tab === "logging" && (
              <div className="settings-panel">
                <div className="settings-panel-header">
                  <h4>{t("settings.tabs.logging")}</h4>
                  <p className="settings-panel-description">
                    {t("settings.descriptions.logging")}
                  </p>
                </div>
                {!fileLoggingEnabled && (
                  <div className="feature-disabled-warning">
                    {t("featureFlags.disabledWarning")}
                  </div>
                )}
                <div className="settings-card">
                  <div className="settings-field">
                    <label className="settings-checkbox-label">
                      <input
                        type="checkbox"
                        className="settings-checkbox"
                        checked={form.logToFile}
                        disabled={!fileLoggingEnabled}
                        onChange={(e) =>
                          onFormChange({
                            ...form,
                            logToFile: e.currentTarget.checked,
                          })
                        }
                      />
                      <span className="settings-checkbox-text">
                        <span className="settings-checkbox-title">
                          {t("settings.logging.toFile")}
                        </span>
                        <span className="settings-checkbox-hint">
                          {t("settings.descriptions.loggingToFileHint")}
                        </span>
                      </span>
                    </label>
                  </div>

                  <div className="settings-field">
                    <label className="settings-label" htmlFor="log-file">
                      {t("settings.logging.file")}
                    </label>
                    <div className="settings-input-group">
                      <input
                        id="log-file"
                        type="text"
                        value={form.logFilePath}
                        className="settings-input"
                        onInput={(e) =>
                          onFormChange({
                            ...form,
                            logFilePath: e.currentTarget.value,
                          })
                        }
                        placeholder={
                          defaultLogPath ||
                          t("settings.logging.filePlaceholder")
                        }
                        disabled={!fileLoggingEnabled || !form.logToFile}
                      />
                      <button
                        className="settings-btn-secondary"
                        onClick={async () => {
                          try {
                            const p = await chooseLogFile();
                            if (p) onFormChange({ ...form, logFilePath: p });
                          } catch (e) {
                            logger.warn("chooseLogFile failed:", e);
                          }
                        }}
                        disabled={!fileLoggingEnabled || !form.logToFile}
                      >
                        {t("settings.logging.choose")}
                      </button>
                    </div>
                  </div>

                  <div className="settings-field-group">
                    <div className="settings-field">
                      <label className="settings-label" htmlFor="log-max-size">
                        {t("settings.logging.maxSize")}
                      </label>
                      <p className="settings-field-hint">
                        {t("settings.descriptions.loggingMaxSizeHint")}
                      </p>
                      <input
                        id="log-max-size"
                        type="number"
                        min="1"
                        step="1"
                        value={form.logMaxMB}
                        className="settings-input"
                        onInput={(e) =>
                          onFormChange({
                            ...form,
                            logMaxMB: Number(
                              e.currentTarget.value ||
                                DEFAULT_SETTINGS.logMaxBytes / (1024 * 1024),
                            ),
                          })
                        }
                        disabled={!fileLoggingEnabled || !form.logToFile}
                      />
                    </div>
                    <div className="settings-field">
                      <label className="settings-label" htmlFor="log-backups">
                        {t("settings.logging.maxBackups")}
                      </label>
                      <p className="settings-field-hint">
                        {t("settings.descriptions.loggingMaxBackupsHint")}
                      </p>
                      <input
                        id="log-backups"
                        type="number"
                        min="0"
                        step="1"
                        value={form.logMaxBackups}
                        className="settings-input"
                        onInput={(e) =>
                          onFormChange({
                            ...form,
                            logMaxBackups: Number(e.currentTarget.value || 0),
                          })
                        }
                        disabled={!fileLoggingEnabled || !form.logToFile}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Appearance Tab */}
            {tab === "appearance" && (
              <div className="settings-panel">
                <div className="settings-panel-header">
                  <h4>{t("settings.tabs.appearance")}</h4>
                  <p className="settings-panel-description">
                    {t("settings.descriptions.appearance")}
                  </p>
                </div>
                <div className="settings-card">
                  <div className="settings-field">
                    <label className="settings-label" htmlFor="theme">
                      {t("settings.appearance.theme")}
                    </label>
                    <p className="settings-field-hint">
                      {t("settings.descriptions.appearanceThemeHint")}
                    </p>
                    <select
                      id="theme"
                      className="settings-select"
                      value={form.themeMode}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        if (
                          value === "system" ||
                          value === "light" ||
                          value === "dark"
                        ) {
                          onFormChange({ ...form, themeMode: value });
                          applyThemeMode(value);
                        }
                      }}
                    >
                      <option value="system">
                        {t("settings.appearance.themeSystem")}
                      </option>
                      <option value="light">
                        {t("settings.appearance.themeLight")}
                      </option>
                      <option value="dark">
                        {t("settings.appearance.themeDark")}
                      </option>
                    </select>
                  </div>

                  <div className="settings-divider" />

                  <div className="settings-field">
                    <span className="settings-label">
                      {t("settings.appearance.accent")}
                    </span>
                    <p className="settings-field-hint">
                      {t("settings.appearance.accentInfo")}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {tab === "general" && (
              <div className="settings-panel">
                <div className="settings-panel-header">
                  <h4>{t("settings.tabs.general")}</h4>
                  <p className="settings-panel-description">
                    {t("settings.descriptions.general")}
                  </p>
                </div>
                <div className="settings-card">
                  <div className="settings-field">
                    <label className="settings-label" htmlFor="language">
                      {t("settings.language.label")}
                    </label>
                    <p className="settings-field-hint">
                      {t("settings.descriptions.languageHint")}
                    </p>
                    <select
                      id="language"
                      className="settings-select"
                      value={locale}
                      onChange={(e) =>
                        onLocaleChange(e.currentTarget.value as Locale)
                      }
                    >
                      <option value="de">
                        {t("settings.language.german")}
                      </option>
                      <option value="en">
                        {t("settings.language.english")}
                      </option>
                    </select>
                  </div>

                  <div className="settings-divider" />

                  {/* Auto-Update Pre-Release Toggle */}
                  <div className="settings-field">
                    <div className="settings-toggle-row">
                      <div className="settings-toggle-info">
                        <label
                          className="settings-label"
                          htmlFor="allowPrerelease"
                        >
                          {t("settings.updates.betaChannel")}
                        </label>
                        <p className="settings-field-hint">
                          {t("settings.updates.betaChannelHint")}
                        </p>
                      </div>
                      <label className="settings-toggle">
                        <input
                          type="checkbox"
                          id="allowPrerelease"
                          checked={form.allowPrerelease}
                          onChange={(e) =>
                            onFormChange({
                              ...form,
                              allowPrerelease: e.currentTarget.checked,
                            })
                          }
                        />
                        <span className="settings-toggle-slider" />
                      </label>
                    </div>
                  </div>

                  {/* Manual update check */}
                  <UpdateCheckRow />
                </div>
              </div>
            )}

            {tab === "features" && (
              <div className="settings-panel">
                <div className="settings-panel-header">
                  <h4>{t("settings.tabs.advanced")}</h4>
                  <p className="settings-panel-description">
                    {t("settings.descriptions.advanced")}
                  </p>
                </div>
                <div className="settings-card">
                  {/* Heap Size Setting */}
                  <div className="settings-field">
                    <label className="settings-label" htmlFor="heapSizeMB">
                      {t("settings.performance.heapSize")}
                    </label>
                    <p className="settings-field-hint">
                      {t("settings.performance.heapSizeHint")}
                    </p>
                    <select
                      id="heapSizeMB"
                      className="settings-select"
                      value={String(form.heapSizeMB)}
                      onChange={(e) => {
                        const newValue = parseInt(e.currentTarget.value, 10);
                        onFormChange({
                          ...form,
                          heapSizeMB: newValue,
                        });
                      }}
                    >
                      <option value="512">512 MB</option>
                      <option value="1024">1 GB</option>
                      <option value="2048">2 GB</option>
                      <option value="4096">
                        4 GB ({t("settings.performance.default")})
                      </option>
                      <option value="8192">8 GB</option>
                    </select>
                  </div>
                  <div className="settings-divider" />
                  <div className="settings-field">
                    <label className="settings-label" htmlFor="liveEntryLimit">
                      {t("settings.performance.liveEntryLimit")}
                    </label>
                    <p id="liveEntryLimitHint" className="settings-field-hint">
                      {t("settings.performance.liveEntryLimitHint")}
                    </p>
                    <input
                      id="liveEntryLimit"
                      type="number"
                      min="1"
                      max={Number.MAX_SAFE_INTEGER}
                      step="1"
                      required
                      aria-describedby="liveEntryLimitHint"
                      className="settings-input"
                      value={
                        Number.isFinite(form.liveEntryLimit)
                          ? form.liveEntryLimit
                          : ""
                      }
                      onInput={(e) =>
                        onFormChange({
                          ...form,
                          liveEntryLimit: e.currentTarget.valueAsNumber,
                        })
                      }
                    />
                  </div>
                </div>
                <FilterDiagnosticsPanel
                  enabled={form.filterDiagnosticsEnabled}
                  onChange={(filterDiagnosticsEnabled) =>
                    onFormChange({ ...form, filterDiagnosticsEnabled })
                  }
                  recorder={filterDiagnostics}
                />
                <div className="settings-card">
                  <FeatureFlagsPanel />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="settings-footer">
          <button
            className="settings-btn settings-btn-secondary"
            onClick={handleClose}
          >
            {t("settings.cancel")}
          </button>
          <button
            className="settings-btn settings-btn-primary"
            onClick={handleSave}
          >
            {t("settings.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
