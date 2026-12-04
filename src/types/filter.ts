import type { DcFilterEntry } from "../utils/dcMatch";
import type { SearchMode } from "../utils/msgFilter";

/** Determines which entries are visible in every filtering engine. */
export interface FilterOptions {
  stdFiltersEnabled: boolean;
  filter: { level: string; logger: string; thread: string; message: string };
  onlyMarked: boolean;
  dcFilterEnabled: boolean;
  dcFilterEntries: DcFilterEntry[];
  timeFilterEnabled: boolean;
  timeFilterFrom?: string;
  timeFilterTo?: string;
}

/** Navigation finds matches within the filtered view without removing rows. */
export interface NavigationFilterOptions extends FilterOptions {
  navigationSearch?: string;
  navigationSearchMode?: SearchMode;
}

export interface FilterStats {
  total: number;
  passed: number;
  rejectedByOnlyMarked: number;
  rejectedByLevel: number;
  rejectedByLogger: number;
  rejectedByThread: number;
  rejectedByMessage: number;
  rejectedByTime: number;
  rejectedByDC: number;
}

/** Utility IPC also has fallback responses for which no timing is available. */
export interface UtilityFilterStats extends FilterStats {
  processingTimeMs?: number;
}

export interface UtilityFilterResult {
  /** Offsets in the input batch, not stable entry IDs. */
  filteredIndices: number[];
  stats: UtilityFilterStats;
}
