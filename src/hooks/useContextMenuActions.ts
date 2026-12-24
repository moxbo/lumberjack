/**
 * useContextMenuActions Hook
 *
 * Manages the log-list context menu: menu state, color palette / custom
 * colors, mark application, "adopt trace IDs", and clipboard copy.
 *
 * Performance note: marks are stored exclusively in `marksMap`
 * (signature -> color) which is owned by the caller. This hook never writes
 * a `_mark` field into entry objects and never rebuilds the `entries` array,
 * so marking a selection does not trigger a full scan / re-filter.
 */

import {
  useState,
  useRef,
  useEffect,
  useCallback,
  useMemo,
} from "preact/hooks";
import type { ContextMenuState } from "../types/renderer";
import type { RefObject } from "preact";
import { BASE_MARK_COLORS } from "../constants";
import { patchSettingsQuiet } from "../utils/typedApi";
import { fmtTimestamp } from "../utils/format";
import { DiagnosticContextFilter } from "../store/dcFilter";
import type { PagedEntryMetadata } from "./useEntryManagement";
import { compareByTimestampId } from "../utils/sort";
import { findTraceId } from "../utils/mdc";
import { matchesDcFilter } from "../utils/dcMatch";
import type { PagedLogRepository } from "../store/paged/PagedLogRepository";
import type { PagedTimestamp } from "../store/paged/types";
import { pagedLogRepository } from "../store/paged/session";
import logger from "../utils/logger";
import { loadFullEntry } from "../utils/entryPayload";
import { logTimestampMs } from "../utils/logTimestamp";
import type { RelatedLogsTarget } from "../utils/elasticSearchEngine";

type PayloadRepository = Pick<
  PagedLogRepository,
  "getPayloads" | "databaseName"
>;

export interface UseContextMenuActionsOptions {
  selected: Set<number>;
  setSelected: (fn: (prev: Set<number>) => Set<number>) => void;
  marksMap: Record<string, string>;
  setMarksMap: (map: Record<string, string>) => void;
  parentRef: RefObject<HTMLDivElement | null>;
  showAlert: (msg: string) => void;
  t: (key: string) => string;
  repository?: PayloadRepository;
  getMetadata: (id: number) => PagedEntryMetadata | undefined;
  onLoadRelated: (target: RelatedLogsTarget) => Promise<void>;
}

export interface UseContextMenuActionsReturn {
  // Context menu state
  ctxMenu: ContextMenuState;
  ctxRef: RefObject<HTMLDivElement | null>;
  openContextMenu: (ev: MouseEvent, id: number) => void;
  openSelectionMenu: (trigger: HTMLElement) => void;
  closeContextMenu: (restoreFocus?: boolean) => void;
  singleEntry?: PagedEntryMetadata;
  canRemoveMark: boolean;
  canAdoptTraceIds: boolean;

  // Color palette
  customColors: string[];
  setCustomColors: (fn: string[] | ((prev: string[]) => string[])) => void;
  pickerColor: string;
  setPickerColor: (color: string) => void;
  palette: string[];
  addCustomColor: (color: string) => void;

  // Marking actions
  applyMarkColor: (color?: string) => void;

  // Clipboard actions
  copyTsMsg: () => Promise<void>;

  // MDC actions
  adoptTraceIds: () => void;

  // Elasticsearch actions
  canLoadByTrace: boolean;
  canLoadByTime: boolean;
  loadRelatedByTrace: () => Promise<void>;
  loadRelatedByTime: (seconds: number) => void;
}

export function useContextMenuActions(
  options: UseContextMenuActionsOptions,
): UseContextMenuActionsReturn {
  const {
    selected,
    setSelected,
    marksMap,
    setMarksMap,
    parentRef,
    showAlert,
    t,
    repository = pagedLogRepository,
    getMetadata,
    onLoadRelated,
  } = options;

  const [ctxMenu, setCtxMenu] = useState<ContextMenuState>({
    open: false,
    x: 0,
    y: 0,
  });
  const ctxRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const [customColors, setCustomColors] = useState<string[]>([]);
  const [pickerColor, setPickerColor] = useState<string>("#ffcc00");

  const palette = useMemo(
    () => [...BASE_MARK_COLORS, ...customColors],
    [customColors],
  );
  const targets = useMemo(
    () =>
      ctxMenu.open
        ? Array.from(selected, getMetadata).filter(
            (entry): entry is PagedEntryMetadata => entry !== undefined,
          )
        : [],
    [ctxMenu.open, selected, getMetadata],
  );

  const addCustomColor = useCallback((c: string): void => {
    const color = String(c || "").trim();
    if (!color) return;
    setCustomColors((prev) => {
      const list = prev.includes(color) ? prev : [...prev, color];
      try {
        patchSettingsQuiet({ customMarkColors: list });
      } catch (e) {
        logger.error("Failed to save customMarkColors settings:", e);
      }
      return list;
    });
  }, []);

  const closeContextMenu = useCallback(
    (restoreFocus = true): void => {
      const trigger = triggerRef.current;
      triggerRef.current = null;
      setCtxMenu({ open: false, x: 0, y: 0 });
      if (restoreFocus)
        (trigger?.isConnected ? trigger : parentRef.current)?.focus({
          preventScroll: true,
        });
    },
    [parentRef],
  );

  useEffect(() => {
    if (!ctxMenu.open) return;
    const onMouseDown = (event: MouseEvent): void => {
      if (!(event.target instanceof Node)) return;
      if (ctxRef.current?.contains(event.target)) return;
      if (
        triggerRef.current !== parentRef.current &&
        triggerRef.current?.contains(event.target)
      )
        return;
      closeContextMenu(false);
    };
    window.addEventListener("mousedown", onMouseDown, true);
    return () => window.removeEventListener("mousedown", onMouseDown, true);
  }, [ctxMenu.open, closeContextMenu, parentRef]);

  const openSelectionMenu = (trigger: HTMLElement): void => {
    if (!selected.size) return;
    if (ctxMenu.open && trigger === triggerRef.current) {
      closeContextMenu();
      return;
    }
    const anchor =
      trigger === parentRef.current
        ? (trigger.querySelector('[role="option"][aria-selected="true"]') ??
          trigger)
        : trigger;
    const bounds = anchor.getBoundingClientRect();
    triggerRef.current = trigger;
    setCtxMenu({ open: true, x: bounds.left, y: bounds.bottom });
  };

  const openContextMenu = useCallback(
    (ev: MouseEvent, id: number): void => {
      ev.preventDefault();
      setSelected((prev) => (prev.has(id) ? prev : new Set([id])));
      triggerRef.current = parentRef.current;
      setCtxMenu({ open: true, x: ev.clientX, y: ev.clientY });
    },
    [setSelected, parentRef],
  );

  const applyMarkColor = useCallback(
    (color?: string): void => {
      const newMap: Record<string, string> = { ...marksMap };
      for (const metadata of targets) {
        if (color) {
          newMap[metadata.signature] = color;
        } else {
          delete newMap[metadata.signature];
          if (metadata.legacyMarkKey) delete newMap[metadata.legacyMarkKey];
        }
      }
      setMarksMap(newMap);
      try {
        patchSettingsQuiet({ marksMap: newMap });
      } catch {
        /* ignore */
      }
      closeContextMenu();
    },
    [targets, marksMap, setMarksMap, closeContextMenu],
  );

  const adoptTraceIds = useCallback((): void => {
    const dataset = repository.databaseName;
    closeContextMenu();
    void (async () => {
      try {
        const ids = new Set<string>();
        const unknown: number[] = [];
        for (const entry of targets) {
          if (entry.traceId) ids.add(entry.traceId);
          else if (entry.traceId === undefined) unknown.push(entry._id);
        }
        for (let start = 0; start < unknown.length; start += 256) {
          const previews = await repository.getPayloads(
            unknown.slice(start, start + 256),
          );
          for (const preview of previews.values()) {
            const full = preview._payloadMdcTruncated
              ? await loadFullEntry(preview)
              : preview;
            const id =
              full.mdc && typeof full.mdc === "object"
                ? findTraceId(full.mdc as Record<string, unknown>)
                : null;
            // A clipped preview must not turn a trace prefix into a real ID,
            // nor install a filter that would exclude the clicked entry.
            if (
              id &&
              matchesDcFilter(preview.mdc as Record<string, unknown> | null, [
                { key: "TraceID", value: id, active: true },
              ])
            )
              ids.add(id);
          }
        }
        if (repository.databaseName !== dataset) return;
        if (!ids.size) {
          showAlert(t("contextMenu.noTraceId"));
          return;
        }
        for (const id of ids)
          DiagnosticContextFilter.addMdcEntry("TraceID", id);
        DiagnosticContextFilter.setEnabled(true);
      } catch (e) {
        logger.warn("adoptTraceIds failed:", e);
        showAlert(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [repository, targets, showAlert, t, closeContextMenu]);

  const singleEntry = targets.length === 1 ? targets[0] : undefined;
  const singleTimestamp = logTimestampMs(singleEntry?.timestamp);

  const loadRelatedByTrace = async (): Promise<void> => {
    if (!singleEntry) return;
    const dataset = repository.databaseName;
    closeContextMenu();
    try {
      let traceId = singleEntry.traceId;
      // Only a clipped preview leaves the ID undecided.
      if (traceId === undefined) {
        const preview = (await repository.getPayloads([singleEntry._id])).get(
          singleEntry._id,
        );
        const full = preview && (await loadFullEntry(preview));
        traceId =
          full?.mdc && typeof full.mdc === "object"
            ? findTraceId(full.mdc as Record<string, unknown>)
            : null;
        if (repository.databaseName !== dataset) return;
      }
      if (!traceId) {
        showAlert(t("contextMenu.noTraceIdForElastic"));
        return;
      }
      await onLoadRelated({ traceId });
    } catch (e) {
      logger.warn("Resolving the trace ID failed:", e);
      showAlert(e instanceof Error ? e.message : String(e));
    }
  };

  const loadRelatedByTime = (seconds: number): void => {
    if (singleTimestamp === null) return;
    closeContextMenu();
    void onLoadRelated({ timestampMs: singleTimestamp, seconds });
  };

  const copyTsMsg = useCallback(async (): Promise<void> => {
    const dataset = repository.databaseName;
    closeContextMenu();
    try {
      const selectedIdsInVisualOrder = targets
        .slice()
        .sort(compareByTimestampId)
        .map((entry) => entry._id);
      const lines: string[] = [];
      for (
        let start = 0;
        start < selectedIdsInVisualOrder.length;
        start += 256
      ) {
        if (repository.databaseName !== dataset) return;
        const ids = selectedIdsInVisualOrder.slice(start, start + 256);
        const payloads = await repository.getPayloads(ids);
        for (const id of ids) {
          const preview = payloads.get(id);
          if (!preview) continue;
          const entry = await loadFullEntry(preview);
          lines.push(
            `${fmtTimestamp(entry.timestamp as PagedTimestamp)}\n${String(
              entry.message ?? "",
            )}`,
          );
        }
      }
      const text = lines.join("\n");
      if (repository.databaseName !== dataset) return;
      if ((navigator as any)?.clipboard?.writeText)
        await (navigator as any).clipboard.writeText(text);
      else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
    } catch (e) {
      logger.error("Failed to copy to clipboard:", e);
      showAlert(t("errors.copyFailed"));
    }
  }, [repository, targets, showAlert, t, closeContextMenu]);

  return {
    ctxMenu,
    ctxRef,
    openContextMenu,
    openSelectionMenu,
    closeContextMenu,
    singleEntry,
    canRemoveMark: targets.some((entry) => Boolean(marksMap[entry.signature])),
    canAdoptTraceIds: targets.some(
      (entry) => entry.traceId === undefined || Boolean(entry.traceId),
    ),
    customColors,
    setCustomColors,
    pickerColor,
    setPickerColor,
    palette,
    addCustomColor,
    applyMarkColor,
    copyTsMsg,
    adoptTraceIds,
    canLoadByTrace: singleEntry !== undefined && singleEntry.traceId !== null,
    canLoadByTime:
      singleEntry !== undefined &&
      !singleEntry.traceId &&
      singleTimestamp !== null,
    loadRelatedByTrace,
    loadRelatedByTime,
  };
}
