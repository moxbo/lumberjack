/**
 * Filter Section Component - Ausklappbarer Filter-Bereich
 */
import { Fragment } from "preact";
import { useI18n } from "../../utils/i18n";
import type { FilterState } from "../../hooks";
import { FilterProfilesDropdown } from "./FilterProfilesDropdown";
import type { FilterProfile } from "../../store/filterProfiles";
import { LOG_LEVELS } from "../../constants/logViewer";
import { HistoryInput } from "./HistoryInput";

interface FilterSectionProps {
  resetVersion?: number;
  expanded: boolean;
  stdFiltersEnabled: boolean;
  filter: FilterState;
  onlyMarked: boolean;
  markedCount: number;

  // History
  fltHistLogger: string[];
  fltHistThread: string[];
  fltHistMessage: string[];

  // Callbacks
  onStdFiltersEnabledChange: (enabled: boolean) => void;
  onFilterChange: (filter: FilterState) => void;
  onOnlyMarkedChange: (onlyMarked: boolean) => void;
  addFilterHistory: (
    kind: "logger" | "thread" | "message",
    val: string,
  ) => void;
  onShowDcDialog: () => void;
  onShowElasticDialog: () => void;
  onClearAllFilters: () => void;

  // Filter Profiles
  search: string;
  searchMode?: import("../../utils/msgFilter").SearchMode;
  onApplyProfile: (profile: FilterProfile) => void;
  getMdcFilters?: () => Array<{ key: string; value: string; active: boolean }>;

  // Busy state for elastic
  esBusy: boolean;
}

export function FilterSection({
  resetVersion,
  expanded,
  stdFiltersEnabled,
  filter,
  onlyMarked,
  markedCount,
  fltHistLogger,
  fltHistThread,
  fltHistMessage,
  onStdFiltersEnabledChange,
  onFilterChange,
  onOnlyMarkedChange,
  addFilterHistory,
  onShowDcDialog,
  onShowElasticDialog,
  onClearAllFilters,
  search,
  searchMode,
  onApplyProfile,
  getMdcFilters,
  esBusy,
}: FilterSectionProps) {
  const { t } = useI18n();

  const fields = [
    ["logger", "filterLogger", 150, fltHistLogger],
    ["thread", "filterThread", 130, fltHistThread],
    ["message", "filterMessage", 200, fltHistMessage],
  ] as const;

  return (
    <div
      id="workspace-filters"
      className={`filter-section ${expanded ? "expanded" : "collapsed"}`}
    >
      <div className="section" style={{ paddingTop: 0 }}>
        <label>
          <input
            type="checkbox"
            className="native-checkbox"
            checked={stdFiltersEnabled}
            onChange={(e) => onStdFiltersEnabledChange(e.currentTarget.checked)}
          />{" "}
          {t("toolbar.filterActive")}
        </label>

        <label htmlFor="filterLevel">{t("toolbar.levelMinimum")}</label>
        <select
          id="filterLevel"
          value={filter.level}
          title={t("toolbar.levelTooltip")}
          onChange={(e) =>
            onFilterChange({ ...filter, level: e.currentTarget.value })
          }
          disabled={!stdFiltersEnabled}
        >
          <option value="">{t("toolbar.levelAll")}</option>
          {LOG_LEVELS.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>

        {fields.map(([name, id, width, items]) => (
          <Fragment key={name}>
            <label htmlFor={id}>{t(`toolbar.${name}`)}</label>
            <div style={{ display: "inline-flex", alignItems: "center" }}>
              <HistoryInput
                resetVersion={resetVersion}
                id={id}
                label={t(`toolbar.${name}`)}
                placeholder={t(`toolbar.${name}Placeholder`)}
                style={{
                  minWidth: "80px",
                  width: `${width}px`,
                  flex: "1 1 80px",
                }}
                disabled={!expanded || !stdFiltersEnabled}
                value={filter[name]}
                items={items}
                onCommit={(value) => {
                  addFilterHistory(name, value);
                  onFilterChange({ ...filter, [name]: value });
                }}
              />
            </div>
          </Fragment>
        ))}

        <span className="filter-divider" />

        {/* Nur markierte Checkbox */}
        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "4px",
            cursor:
              markedCount === 0 && !onlyMarked ? "not-allowed" : "pointer",
            opacity: markedCount === 0 && !onlyMarked ? 0.5 : 1,
          }}
          title={
            !onlyMarked && markedCount === 0
              ? t("toolbar.toggleMarkedDisabled")
              : t("toolbar.toggleMarkedTooltip")
          }
        >
          <input
            type="checkbox"
            className="native-checkbox"
            checked={onlyMarked}
            disabled={!onlyMarked && markedCount === 0}
            onChange={(e) => onOnlyMarkedChange(e.currentTarget.checked)}
          />
          <span>{t("toolbar.toggleMarkedOff")}</span>
        </label>

        <span className="filter-divider" />

        <button onClick={onShowDcDialog} title={t("toolbar.dcFilterTooltip")}>
          {t("toolbar.dcFilter")}
        </button>

        <button
          disabled={esBusy}
          onClick={onShowElasticDialog}
          title={t("toolbar.elasticSearchTooltip")}
        >
          {t("toolbar.elasticSearch")}
        </button>

        <span className="filter-divider" />

        <button id="btnClearFilters" onClick={onClearAllFilters}>
          {t("toolbar.clearFilters")}
        </button>

        <span className="filter-divider" />

        <FilterProfilesDropdown
          filter={filter}
          search={search}
          stdFiltersEnabled={stdFiltersEnabled}
          searchMode={searchMode}
          onlyMarked={onlyMarked}
          onApplyProfile={onApplyProfile}
          getMdcFilters={getMdcFilters}
          disabled={esBusy}
        />
      </div>
    </div>
  );
}
