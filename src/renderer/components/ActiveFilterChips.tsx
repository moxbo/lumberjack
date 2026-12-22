/**
 * ActiveFilterChips Component
 *
 * Renders inline filter chip badges showing the currently active filters
 * (level, logger, thread, message, only-marked, DC entries, trace timeline).
 * Includes a "clear all" button.
 */
import { DiagnosticContextFilter } from "../../store/dcFilter";
import { patchSettingsQuiet } from "../../utils/typedApi";
import type { JSX } from "preact/jsx-runtime";

export interface ActiveFilterChipsProps {
  filter: { level: string; logger: string; thread: string; message: string };
  stdFiltersEnabled: boolean;
  onlyMarked: boolean;
  setFilter: (fn: (prev: any) => any) => void;
  setOnlyMarked: (v: boolean) => void;
  setTraceTimelineId: (v: string) => void;
  setShowTraceTimeline: (v: boolean) => void;
  onShowDcDialog: () => void;
  onClearAllFilters: () => void;
  /** Current DC filter version (used as render dependency) */
  dcVersion: number;
  t: (key: string, params?: Record<string, string>) => string;
}

interface ActiveFilter {
  type: string;
  label: string;
  value: string;
  onRemove: () => void;
  colorClass?: string;
}

export function ActiveFilterChips({
  filter,
  stdFiltersEnabled,
  onlyMarked,
  setFilter,
  setOnlyMarked,
  setTraceTimelineId,
  setShowTraceTimeline,
  onShowDcDialog,
  onClearAllFilters,
  dcVersion: _dcVersion,
  t,
}: ActiveFilterChipsProps): JSX.Element | null {
  const activeFilters: ActiveFilter[] = [];

  if (filter.level && stdFiltersEnabled) {
    activeFilters.push({
      type: "level",
      label: t("toolbar.levelMinimum"),
      value: filter.level,
      colorClass: `level-${filter.level.toLowerCase()}`,
      onRemove: () => setFilter((prev: any) => ({ ...prev, level: "" })),
    });
  }
  if (filter.logger && stdFiltersEnabled) {
    activeFilters.push({
      type: "logger",
      label: t("toolbar.logger"),
      value: filter.logger,
      onRemove: () => setFilter((prev: any) => ({ ...prev, logger: "" })),
    });
  }
  if (filter.thread && stdFiltersEnabled) {
    activeFilters.push({
      type: "thread",
      label: t("toolbar.thread"),
      value: filter.thread,
      onRemove: () => setFilter((prev: any) => ({ ...prev, thread: "" })),
    });
  }
  if (filter.message && stdFiltersEnabled) {
    activeFilters.push({
      type: "message",
      label: t("toolbar.message"),
      value:
        filter.message.length > 20
          ? filter.message.substring(0, 20) + "…"
          : filter.message,
      onRemove: () => setFilter((prev: any) => ({ ...prev, message: "" })),
    });
  }
  if (onlyMarked) {
    activeFilters.push({
      type: "marked",
      label: "",
      value: t("activeFilters.marked"),
      onRemove: () => {
        setOnlyMarked(false);
        try {
          patchSettingsQuiet({ onlyMarked: false });
        } catch {}
      },
    });
  }

  const dcEntries = DiagnosticContextFilter.getDcEntries().filter(
    (e) => e.active,
  );
  const activeTraceId = dcEntries.find(
    (e) => e.key === "TraceID" || e.key.toLowerCase().includes("trace"),
  );
  const dcActive = DiagnosticContextFilter.isEnabled() && dcEntries.length > 0;

  if (activeFilters.length === 0 && !dcActive) return null;

  return (
    <>
      {activeFilters.map((f, i) => (
        <span
          key={`${f.type}-${i}`}
          className={`filter-chip ${f.colorClass || ""}`}
        >
          {f.label && <span className="chip-label">{f.label}:</span>}
          <span className="chip-value" title={f.value}>
            {f.value}
          </span>
          <button
            className="chip-remove"
            onClick={f.onRemove}
            aria-label={t("activeFilters.removeNamed", {
              criterion: [f.label, f.value].filter(Boolean).join(": "),
            })}
            title={t("activeFilters.removeFilter")}
          >
            ×
          </button>
        </span>
      ))}
      {dcActive && (
        <div
          className="dc-filter-group"
          role="group"
          aria-label={t("dcFilterDialog.title")}
        >
          <button
            type="button"
            className="dc-filter-group-label"
            onClick={onShowDcDialog}
            title={t("toolbar.dcFilterTooltip")}
            aria-label={t("toolbar.dcFilterTooltip")}
          >
            DC <span>{dcEntries.length}</span>
          </button>
          {dcEntries.slice(0, 3).map((entry) => (
            <span
              key={JSON.stringify([entry.key, entry.val])}
              className="filter-chip dc-filter"
            >
              <span className="chip-label" title={entry.key}>
                {entry.key}:
              </span>
              <span className="chip-value" title={entry.val || "*"}>
                {entry.val || "*"}
              </span>
              <button
                className="chip-remove"
                onClick={() =>
                  DiagnosticContextFilter.deactivateMdcEntry(
                    entry.key,
                    entry.val,
                  )
                }
                aria-label={t("activeFilters.removeNamed", {
                  criterion: `${entry.key}: ${entry.val || "*"}`,
                })}
                title={t("activeFilters.removeFilter")}
              >
                ×
              </button>
            </span>
          ))}
          {dcEntries.length > 3 && (
            <button
              type="button"
              className="dc-filter-more"
              onClick={onShowDcDialog}
              title={t("toolbar.dcFilterTooltip")}
              aria-label={t("activeFilters.showMoreDc", {
                count: String(dcEntries.length - 3),
              })}
            >
              +{dcEntries.length - 3}
            </button>
          )}
        </div>
      )}
      {dcActive && activeTraceId && (
        <button
          className="filter-chip trace-timeline-chip"
          onClick={() => {
            setTraceTimelineId(activeTraceId.val);
            setShowTraceTimeline(true);
          }}
          title={t("traceTimeline.openTimelineTooltip")}
        >
          <span className="chip-label">📊</span>
          <span className="chip-value">{t("traceTimeline.openTimeline")}</span>
        </button>
      )}
      <button
        style={{
          fontSize: "11px",
          padding: "2px 6px",
          marginLeft: "4px",
        }}
        onClick={onClearAllFilters}
        title={t("toolbar.clearFilters")}
      >
        {t("toolbar.clearFilters")}
      </button>
    </>
  );
}
