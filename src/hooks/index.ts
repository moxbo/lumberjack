/**
 * Re-export all custom hooks
 */

export { useDebounce, useThrottledValue } from "./useDebounce";
export { useSelection } from "./useSelection";
export { useFilterState, INITIAL_FILTER_STATE } from "./useFilterState";
export type { FilterState, FilterStateReturn } from "./useFilterState";
export { usePopover } from "./usePopover";
export { useContextMenu } from "./useContextMenu";
export { useSettings } from "./useSettings";
export type { ThemeMode, SettingsTab, SettingsForm } from "./useSettings";
export { useHttpPolling } from "./useHttpPolling";
export { useElasticSearch } from "./useElasticSearch";
export type { UseElasticSearchOptions } from "./useElasticSearch";
export { useEntryManagement } from "./useEntryManagement";
export { useLogImport } from "./useLogImport";
export { useKeyboardNavigation } from "./useKeyboardNavigation";
export { useResizable } from "./useResizable";
export { useFeatureFlags } from "./useFeatureFlags";
export type { FeatureName } from "./useFeatureFlags";
export { useAlerts } from "./useAlerts";
export type { AlertType } from "./useAlerts";
export { useConfirmDialog } from "./useConfirmDialog";
export { useToasts } from "./useToasts";
export type { Toast, ToastSeverity } from "./useToasts";
export { useAlertRules } from "./useAlertRules";
export { useAlertRunner } from "./useAlertRunner";
export { useFileWatcher } from "./useFileWatcher";
export type { ActiveWatcher, WatchStatusPayload } from "./useFileWatcher";
export { useHttpTail } from "./useHttpTail";
export type { ActiveHttpTail, HttpTailStatusPayload } from "./useHttpTail";
export { useHistoryPopovers } from "./useHistoryPopovers";
export { useFilterProfiles } from "./useFilterProfiles";
export type { UseFilterProfilesReturn } from "./useFilterProfiles";

// New hooks for code extraction
export { useContextMenuActions } from "./useContextMenuActions";
export type {
  UseContextMenuActionsOptions,
  UseContextMenuActionsReturn,
} from "./useContextMenuActions";
export { useResizeHandlers } from "./useResizeHandlers";
export type {
  UseResizeHandlersOptions,
  UseResizeHandlersReturn,
} from "./useResizeHandlers";
export { useCommands } from "./useCommands";
export { useFilterWorker } from "./useFilterWorker";
export { useA11yAnnouncer } from "./useA11yAnnouncer";
export type { UseA11yAnnouncerReturn } from "./useA11yAnnouncer";
export { useHttpPollCountdown } from "./useHttpPollCountdown";
export type {
  UseHttpPollCountdownOptions,
  UseHttpPollCountdownReturn,
} from "./useHttpPollCountdown";
export { useTimeFilterDialog } from "./useTimeFilterDialog";
export type {
  UseTimeFilterDialogOptions,
  UseTimeFilterDialogReturn,
} from "./useTimeFilterDialog";
