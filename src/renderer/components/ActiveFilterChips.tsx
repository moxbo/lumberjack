/**
 * ActiveFilterChips Component
 *
 * Renders inline filter chip badges showing the currently active filters
 * (level, logger, thread, message, only-marked, DC entries, trace timeline).
 * Includes a "clear all" button.
 */
import { DiagnosticContextFilter } from "../../store/dcFilter";
import { patchSettingsQuiet } from "../../utils/typedApi";
import { createPortal } from "preact";
import type { JSX } from "preact/jsx-runtime";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "preact/hooks";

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
  const [dcOpen, setDcOpen] = useState(false);
  const dcButtonRef = useRef<HTMLButtonElement>(null);
  const dcPopupRef = useRef<HTMLDivElement>(null);
  const dcPopupId = useId();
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

  useEffect(() => {
    if (!dcActive) setDcOpen(false);
  }, [dcActive]);

  useEffect(() => {
    if (!dcOpen || !dcActive) return;
    const onMouseDown = (event: MouseEvent) => {
      if (
        event.target instanceof Node &&
        !dcButtonRef.current?.contains(event.target) &&
        !dcPopupRef.current?.contains(event.target)
      )
        setDcOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setDcOpen(false);
      dcButtonRef.current?.focus();
    };
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [dcOpen, dcActive]);

  useLayoutEffect(() => {
    const popup = dcPopupRef.current;
    const button = dcButtonRef.current;
    if (!dcOpen || !dcActive || !popup || !button) return;
    const place = () => {
      const bounds = button.getBoundingClientRect();
      const left = Math.max(
        8,
        Math.min(bounds.left, innerWidth - popup.offsetWidth - 8),
      );
      const below = bounds.bottom + 5;
      const top =
        below + popup.offsetHeight <= innerHeight - 8
          ? below
          : Math.max(8, bounds.top - popup.offsetHeight - 5);
      popup.style.left = `${left}px`;
      popup.style.top = `${top}px`;
    };
    place();
    popup
      .querySelector<HTMLButtonElement>("button")
      ?.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(popup);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [dcOpen, dcActive]);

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
            ref={dcButtonRef}
            onClick={() => setDcOpen(!dcOpen)}
            title={t("activeFilters.showDc")}
            aria-label={t("activeFilters.dcCount", {
              count: String(dcEntries.length),
            })}
            aria-expanded={dcOpen}
            aria-controls={dcOpen ? dcPopupId : undefined}
          >
            DC <span>{dcEntries.length}</span>
            <span aria-hidden="true">▾</span>
          </button>
          {dcOpen &&
            createPortal(
              <div
                ref={dcPopupRef}
                id={dcPopupId}
                className="workspace-app dc-filter-popup"
                role="region"
                aria-label={t("activeFilters.showDc")}
              >
                <div className="dc-filter-popup-heading">
                  {t("activeFilters.showDc")}
                </div>
                <div className="dc-filter-popup-list">
                  {dcEntries.map((entry) => (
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
                        onClick={() => {
                          dcButtonRef.current?.focus();
                          DiagnosticContextFilter.deactivateMdcEntry(
                            entry.key,
                            entry.val,
                          );
                        }}
                        aria-label={t("activeFilters.removeNamed", {
                          criterion: `${entry.key}: ${entry.val || "*"}`,
                        })}
                        title={t("activeFilters.removeFilter")}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  className="dc-filter-edit"
                  onClick={() => {
                    setDcOpen(false);
                    onShowDcDialog();
                  }}
                >
                  {t("activeFilters.editDc")}
                </button>
              </div>,
              document.body,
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
