/**
 * Renderer-specific type extensions
 * These types extend the base IPC types with renderer-specific properties
 */

import type { LogEntry } from "./ipc";
export type { SettingsTab } from "./ipc";

/**
 * Extended LogEntry type for renderer with additional display properties
 * These properties are added by the renderer and not part of the IPC contract
 */
export interface RendererLogEntry extends LogEntry {
  /** Mark color for highlighting (e.g., "#F59E0B") */
  _mark?: string;
  /** Alternative color property (legacy support) */
  color?: string;
  /** Entry has been processed by IPC batch processor */
  _processed?: boolean;
  /** Internal ID assigned by renderer */
  _id?: number;
}

/**
 * Filter statistics for debugging
 */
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

/**
 * Elasticsearch form state for the search dialog
 */
export interface ElasticFormState {
  enabled: boolean;
  mode: "relative" | "absolute";
  duration: string;
  from: string;
  to: string;
  application_name: string;
  logger: string;
  level: string;
  environment: string;
  index: string;
  environmentCase: "original" | "lower" | "upper" | "case-sensitive";
  message?: string;
  sort?: "asc" | "desc";
  /** Timestamp field for time-range filter and sorting (default `@timestamp`) */
  timestampField?: string;
  /** Allow insecure TLS connections */
  allowInsecureTLS?: boolean;
}

/**
 * Theme mode options
 */
export type ThemeMode = "system" | "light" | "dark";

/**
 * Context menu state
 */
export interface ContextMenuState {
  open: boolean;
  x: number;
  y: number;
}

/**
 * HTTP poll form state
 */
export interface HttpPollFormState {
  url: string;
  intervalSec: number;
}

export interface ImportProgress {
  processedEntries: number;
  totalEntries?: number;
  bytesRead?: number;
  totalBytes?: number;
  filePath?: string;
  fileIndex?: number;
  totalFiles?: number;
}

/**
 * Column resize state
 */
export interface ColumnResizeState {
  active: string | null;
  startX: number;
  startW: number;
  maxW?: number;
}

/**
 * Divider resize state
 */
export interface DividerResizeState {
  _resizing: boolean;
  _startY: number;
  _startH: number;
}

/**
 * Settings form state for the settings modal
 */
export interface SettingsFormState {
  tcpPort: number;
  httpUrl: string;
  httpIntervalSec: number;
  logToFile: boolean;
  logFilePath: string;
  logMaxMB: number;
  logMaxBackups: number;
  themeMode: string;
  elasticUrl: string;
  elasticSize: number;
  elasticUser: string;
  elasticPassNew: string;
  elasticPassClear: boolean;
  elasticMaxParallel: number;
  allowPrerelease: boolean;
  heapSizeMB: number;
  liveEntryLimit: number;
  filterDiagnosticsEnabled: boolean;
}

/**
 * Time form state for Elasticsearch time filter dialog
 */
export interface TimeFormState {
  enabled: boolean;
  mode: "relative" | "absolute";
  duration: string;
  from: string;
  to: string;
  application_name: string;
  logger: string;
  level: string;
  environment: string;
  index: string;
  environmentCase: string;
  timestampField?: string;
}
