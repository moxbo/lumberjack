/**
 * useElasticSearch Hook
 *
 * Owns Elasticsearch search state and the search / pagination flow. Extracted
 * verbatim from App.tsx so behaviour is unchanged:
 *  - handleElasticApply: run a new search (append or replace mode) and
 *    auto-page up to the elasticSize budget.
 *  - esLoadMore: load the remaining hits ("load more" button).
 *  - loadRelatedLogs: append entries sharing a trace ID or a time window,
 *    without touching the pagination of the main search.
 *  - appendElasticCapped: append a batch capped to the remaining budget.
 *  - resetElasticSearchState / closePitQuiet: used by the clear-logs flow.
 *
 * Entry-store mutations that happen on a "replace" search (clearing entries,
 * dedupe caches and LoggingStore) stay in App via the `onReplaceReset`
 * callback, so this hook does not need to own entry-management internals.
 */
import { useState, useRef } from "preact/hooks";
import type { MetadataSnapshot } from "../utils/metadataSnapshot";
import logger from "../utils/logger";
import type { ElasticSearchOptions, LogEntry } from "../types/ipc";
import type { ElasticFormState } from "../types/renderer";
import {
  elasticSearch as typedElasticSearch,
  elasticClosePit as typedElasticClosePit,
  getSettings,
  patchSettings,
} from "../utils/typedApi";
import {
  assertElasticPaginationProgress,
  ElasticPaginationStalledError,
  executeElasticSearch,
  relatedLogsForm,
  type RelatedLogsTarget,
} from "../utils/elasticSearchEngine";

export interface UseElasticSearchOptions {
  entries: MetadataSnapshot;
  appendEntries: (
    entries: LogEntry[],
    options?: {
      ignoreExistingForElastic?: boolean;
      deduplicateAcrossSources?: boolean;
    },
  ) => Promise<number>;
  elasticUrl: string;
  elasticSize: number;
  withBusy: (fn: () => Promise<void>) => Promise<void>;
  showAlert: (msg: string) => void;
  showInfo: (msg: string) => void;
  /** Index used before the first search of this session. */
  defaultIndex: string;
  handleFeatureError: (msg: string) => boolean;
  t: (key: string, params?: Record<string, string | number>) => string;
  addToHistory: (kind: "app" | "env" | "index", val: string) => void;
  closeTimeDialog: () => void;
  onReplaceReset: () => void | Promise<void>;
}

export function useElasticSearch({
  entries,
  appendEntries,
  elasticUrl,
  elasticSize,
  withBusy,
  showAlert,
  showInfo,
  defaultIndex,
  handleFeatureError,
  t,
  addToHistory,
  closeTimeDialog,
  onReplaceReset,
}: UseElasticSearchOptions) {
  const [esHasMore, setEsHasMore] = useState<boolean>(false);
  const [esNextSearchAfter, setEsNextSearchAfter] = useState<Array<
    string | number
  > | null>(null);
  const [lastEsForm, setLastEsForm] = useState<ElasticFormState | null>(null);
  const [esTotal, setEsTotal] = useState<number | null>(null);
  // Anzahl der im aktuellen Suchvorgang ABGERUFENEN ES-Einträge (inkl. bereits
  // vorhandener/deduplizierter). Wird bei jeder neuen Suche zurückgesetzt und
  // beim Nachladen ("Weitere laden") fortgeschrieben. Dient als "geladen"-Anzeige,
  // damit deduplizierte Einträge mitzählen und keine Abweichung zu "gefunden" entsteht.
  const [esLoadedCount, setEsLoadedCount] = useState<number>(0);
  const [esPitSessionId, setEsPitSessionId] = useState<string | null>(null);
  const [esBusy, setEsBusy] = useState<boolean>(false);
  const esLoadMoreRunningRef = useRef(false);
  const relatedRunningRef = useRef(false);

  const esElasticCountAll = entries.elasticCount;

  const esLoaded = esLoadedCount;
  const esTarget = Math.max(1, Number(elasticSize || 0));
  const esPct =
    esTotal && esTotal > 0
      ? Math.min(100, Math.round((esLoaded / esTarget) * 100))
      : Math.round((esLoaded / esTarget) * 100) || 0;

  // Hilfsfunktion: Anhängen mit Kappung auf das verbleibende Budget.
  // WICHTIG: Alle ES-Einträge werden in den State geladen (kein Filtern vor dem
  // Speichern). Die Anzeige-Filterung (Filter-Worker) steuert die Sichtbarkeit.
  //
  // Der Rückgabewert ist die Anzahl der ABGERUFENEN Einträge (vor Deduplizierung).
  // Ein bereits vorhandener (deduplizierter) Eintrag gilt als erfolgreich geladen –
  // er ist ja bereits in der Ansicht. Dadurch stimmen "geladen" und "gefunden"
  // überein und es wird nicht über das Ziel (elasticSize) hinaus nachgeladen.
  async function appendElasticCapped(
    batch: any[],
    available: number,
    options?: { ignoreExistingForElastic?: boolean; messageFilter?: string },
  ): Promise<number> {
    const list = Array.isArray(batch) ? batch : [];
    const take = Math.max(0, Math.min(available, list.length));
    if (take <= 0) return 0;
    await appendEntries(
      take === list.length ? list : list.slice(0, take),
      options,
    );
    return take;
  }

  /** Load next page of Elasticsearch results (invoked by ElasticStatusBar "load more" button) */
  async function esLoadMore(): Promise<void> {
    if (!esHasMore || !lastEsForm || esLoadMoreRunningRef.current) return;
    // Fortsetzung benötigt entweder einen search_after-Token (PIT) ODER eine
    // aktive Session-ID (Scroll-Dialekt liefert KEIN nextSearchAfter und wird
    // ausschließlich über die pitSessionId fortgesetzt).
    const hasToken =
      Array.isArray(esNextSearchAfter) && esNextSearchAfter.length > 0;
    if (!esPitSessionId && !hasToken) return;
    esLoadMoreRunningRef.current = true;
    setEsBusy(true);
    try {
      // "Weitere laden" lädt den verbleibenden Rest der Treffermenge in EINEM
      // Schwung nach (so wie vor dem Refactoring). Budget großzügig – mindestens
      // 50.000 Einträge pro Klick –, damit nicht mehrfach geklickt werden muss,
      // um alle Treffer zu laden. Sicherheitsobergrenze gegen Speicherüberlauf.
      let available = Math.max(elasticSize || 0, 50000);
      let hasMore: boolean = esHasMore;
      let nextToken = esNextSearchAfter;
      let carriedPit = esPitSessionId;

      while (available > 0 && hasMore) {
        const opts: ElasticSearchOptions = {
          url: elasticUrl || undefined,
          size: Math.max(1, available),
          index: lastEsForm.index,
          sort: lastEsForm.sort,
          duration:
            lastEsForm.mode === "relative" ? lastEsForm.duration : undefined,
          from: lastEsForm.mode === "absolute" ? lastEsForm.from : undefined,
          to: lastEsForm.mode === "absolute" ? lastEsForm.to : undefined,
          application_name: lastEsForm.application_name,
          logger: lastEsForm.logger,
          level: lastEsForm.level,
          environment: lastEsForm.environment,
          message: lastEsForm.message,
          environmentCase: lastEsForm.environmentCase || "original",
          timestampField: lastEsForm.timestampField || undefined,
          allowInsecureTLS: !!lastEsForm.allowInsecureTLS,
          keepAlive: "5m",
          trackTotalHits: false,
          ...(nextToken && Array.isArray(nextToken) && nextToken.length > 0
            ? { searchAfter: nextToken }
            : {}),
          pitSessionId: carriedPit || undefined,
        };

        const r = await typedElasticSearch(opts);
        if (!r?.ok) {
          throw new Error(r?.error || t("status.errorUnknown"));
        }
        assertElasticPaginationProgress(nextToken, r);
        hasMore = !!r.hasMore;
        nextToken = r.nextSearchAfter || null;
        carriedPit = r.pitSessionId || carriedPit;
        setEsHasMore(hasMore);
        setEsNextSearchAfter(nextToken);
        setEsPitSessionId(carriedPit);

        if (Array.isArray(r.entries) && r.entries.length) {
          const used = await appendElasticCapped(r.entries, available, {
            messageFilter: lastEsForm.message || "",
          });
          available = Math.max(0, available - used);
          setEsLoadedCount((c) => c + used);
        }
        if (!hasMore) break;
      }
      if (!hasMore) {
        setEsPitSessionId(null);
      }
    } catch (e) {
      logger.error("[Elastic] Load more failed:", e);
      if (e instanceof ElasticPaginationStalledError) {
        setEsHasMore(false);
        if (esPitSessionId) {
          await typedElasticClosePit(esPitSessionId).catch((closeError) => {
            logger.warn(
              "Closing stalled Elasticsearch pagination failed:",
              closeError,
            );
          });
        }
        setEsPitSessionId(null);
      }
      const errorMsg = e instanceof Error ? e.message : String(e);
      if (!handleFeatureError(errorMsg)) {
        showAlert(t("status.elasticError", { message: errorMsg }));
      }
    } finally {
      esLoadMoreRunningRef.current = false;
      setEsBusy(false);
    }
  }

  // Handler for the Elasticsearch dialog "Apply/Search" action. Extracted from
  // the inline JSX to keep the render tree readable. Behaviour is unchanged.
  const handleElasticApply = async (formVals: ElasticFormState) => {
    try {
      closeTimeDialog();
      addToHistory("app", formVals?.application_name || "");
      addToHistory("env", formVals?.environment || "");
      addToHistory("index", formVals?.index || ""); // NEW: save index to history
      setLastEsForm(formVals);
      try {
        const envCase = (formVals?.environmentCase || "original") as
          "original" | "lower" | "upper" | "case-sensitive";
        await patchSettings({
          lastEnvironmentCase: envCase,
          // Zuletzt genutztes Zeitstempel-Feld als Default merken.
          lastTimestampField: String(formVals?.timestampField || ""),
        });
      } catch (e) {
        logger.warn("Persisting lastEnvironmentCase failed:", e as any);
      }

      // Bestimme Load-Mode gleich zu Beginn
      const loadMode: "append" | "replace" =
        formVals.loadMode === "replace" ? "replace" : "append";

      // Falls wir ersetzen: offene PIT-Session vorher schließen
      if (loadMode === "replace" && esPitSessionId) {
        try {
          await typedElasticClosePit(esPitSessionId);
        } catch (e) {
          logger.warn("elasticClosePit before new search failed:", e as any);
        }
        setEsPitSessionId(null);
      }

      await withBusy(async () => {
        setEsBusy(true);
        setEsTotal(null);
        try {
          await executeElasticSearch(formVals, loadMode, {
            elasticUrl,
            elasticSize,
            search: typedElasticSearch,
            appendCapped: appendElasticCapped,
            onReplaceReset,
            setHasMore: setEsHasMore,
            setNextSearchAfter: setEsNextSearchAfter,
            setPitSessionId: setEsPitSessionId,
            setTotal: setEsTotal,
            resetLoaded: () => setEsLoadedCount(0),
            addLoaded: (n) => setEsLoadedCount((c) => c + n),
            onError: (msg) => {
              if (!handleFeatureError(msg)) {
                showAlert(t("status.elasticError", { message: msg }));
              }
            },
            errorUnknownText: t("status.errorUnknown"),
          });
        } finally {
          setEsBusy(false);
        }
      });
    } catch (e) {
      logger.error("[Elastic] Search failed", e);
      const errorMsg = e instanceof Error ? e.message : String(e);
      if (!handleFeatureError(errorMsg)) {
        showAlert(t("status.elasticError", { message: errorMsg }));
      }
    }
  };

  async function loadRelatedLogs(target: RelatedLogsTarget): Promise<void> {
    if (relatedRunningRef.current) return;
    relatedRunningRef.current = true;
    const session: { pit: string | null } = { pit: null };
    try {
      await withBusy(async () => {
        const form = relatedLogsForm(target, {
          index: lastEsForm?.index || defaultIndex,
          timestampField:
            lastEsForm?.timestampField ??
            (await getSettings())?.lastTimestampField,
          allowInsecureTLS: lastEsForm?.allowInsecureTLS,
        });
        let added = 0;
        let loaded = 0;
        let hasMore = false;
        await executeElasticSearch(form, "append", {
          elasticUrl,
          elasticSize,
          search: typedElasticSearch,
          appendCapped: async (batch, available) => {
            const page = batch.slice(0, available);
            added += await appendEntries(page, {
              deduplicateAcrossSources: true,
            });
            return page.length;
          },
          onReplaceReset: () => {},
          setHasMore: (value) => {
            hasMore = value;
          },
          setNextSearchAfter: () => {},
          setPitSessionId: (value) => {
            session.pit = value;
          },
          setTotal: () => {},
          resetLoaded: () => {},
          addLoaded: (count) => {
            loaded += count;
          },
          onError: (message) => {
            throw new Error(message);
          },
          errorUnknownText: t("status.errorUnknown"),
        });
        const result = t("status.relatedLoaded", { added, loaded });
        showInfo(
          hasMore ? `${result} ${t("status.relatedLimitReached")}` : result,
        );
      });
    } catch (e) {
      logger.error("[Elastic] Loading related entries failed:", e);
      const message = e instanceof Error ? e.message : String(e);
      if (!handleFeatureError(message))
        showAlert(t("status.elasticError", { message }));
    } finally {
      relatedRunningRef.current = false;
      if (session.pit) {
        const closed = await typedElasticClosePit(session.pit);
        if (!closed.ok)
          logger.warn("Closing related-entry search failed:", closed.error);
      }
    }
  }

  // Elastic-Suchzustand zurücksetzen (verwendet vom "Logs leeren"-Flow).
  function resetElasticSearchState(): void {
    setEsHasMore(false);
    setEsNextSearchAfter(null);
    setLastEsForm(null);
    setEsTotal(null);
    setEsLoadedCount(0);
  }

  // Offene PIT-Session best-effort schließen (verwendet vom "Logs leeren"-Flow).
  async function closePitQuiet(): Promise<void> {
    try {
      if (esPitSessionId) await typedElasticClosePit(esPitSessionId);
    } catch {}
    setEsPitSessionId(null);
  }

  return {
    // State
    esBusy,
    esHasMore,
    esNextSearchAfter,
    esTotal,
    esLoadedCount,
    esPitSessionId,
    lastEsForm,
    setLastEsForm,

    // Derived
    esElasticCountAll,
    esLoaded,
    esTarget,
    esPct,

    // Actions
    appendElasticCapped,
    esLoadMore,
    handleElasticApply,
    loadRelatedLogs,
    resetElasticSearchState,
    closePitQuiet,
  };
}
