/**
 * Settings validation and schema utilities
 * Provides type-safe settings validation and migration
 */

import { isValidLiveEntryLimit } from "./liveIngestionLimit";
import {
  DEFAULT_SETTINGS,
  isValidTcpPort,
  isValidPollIntervalSec,
  migrateLegacyPollInterval,
} from "../constants/settings";

/**
 * Constants for validation bounds
 */
const MAX_LOG_SIZE_BYTES = 1024 * 1024 * 1024; // 1GB

/**
 * Default settings schema with types and validators
 */
export const SETTINGS_SCHEMA = {
  // Window settings
  windowBounds: {
    type: "object",
    default: { ...DEFAULT_SETTINGS.windowBounds },
    validate: (val: { width: number; height: number } | null) => {
      if (typeof val !== "object" || val === null) return false;
      const { width, height } = val;
      return width >= 400 && width <= 4096 && height >= 300 && height <= 2160;
    },
  },

  // Network settings
  tcpPort: {
    type: "number",
    default: DEFAULT_SETTINGS.tcpPort,
    validate: isValidTcpPort,
  },

  httpUrl: {
    type: "string",
    default: DEFAULT_SETTINGS.httpUrl,
    validate: (val: string) => val.length <= 2048,
  },

  httpPollInterval: {
    type: "number",
    default: DEFAULT_SETTINGS.httpPollInterval,
    validate: isValidPollIntervalSec,
  },

  // UI settings
  detailHeight: {
    type: "number",
    default: 300,
    validate: (val: number) => val >= 150 && val <= 2000,
  },
  detailWidth: {
    type: "number",
    default: 420,
    validate: (val: number) =>
      Number.isFinite(val) && val >= 280 && val <= 1600,
  },
  detailLayout: {
    type: "string",
    default: "bottom",
    validate: (val: string) => val === "bottom" || val === "right",
  },

  colTs: {
    type: "number",
    default: 220,
    validate: (val: number) => val >= 100 && val <= 600,
  },

  colLvl: {
    type: "number",
    default: 90,
    validate: (val: number) => val >= 50 && val <= 200,
  },

  colLogger: {
    type: "number",
    default: 280,
    validate: (val: number) => val >= 100 && val <= 800,
  },

  // NEW: theme mode (persisted user choice)
  themeMode: {
    type: "string",
    default: DEFAULT_SETTINGS.themeMode,
    validate: (val: string) => ["system", "light", "dark"].includes(val),
  },

  // NEW: follow flags (persisted UI behaviour)
  follow: {
    type: "boolean",
    default: false,
    validate: (val: boolean) => typeof val === "boolean",
  },
  followSmooth: {
    type: "boolean",
    default: false,
    validate: (val: boolean) => typeof val === "boolean",
  },

  // History
  histLogger: {
    type: "array",
    default: [],
    validate: (val: string[]) =>
      Array.isArray(val) &&
      val.length <= 10 &&
      val.every((item) => item.length <= 256),
  },

  // NEW: ElasticSearch histories for dropdowns
  histAppName: {
    type: "array",
    default: [],
    validate: (val: string[]) =>
      Array.isArray(val) &&
      val.length <= 10 &&
      val.every((item) => item.length <= 256),
  },
  histEnvironment: {
    type: "array",
    default: [],
    validate: (val: string[]) =>
      Array.isArray(val) &&
      val.length <= 10 &&
      val.every((item) => item.length <= 256),
  },

  histTrace: {
    type: "array",
    default: [],
    validate: (val: string[]) =>
      Array.isArray(val) &&
      val.length <= 10 &&
      val.every((item) => item.length <= 256),
  },

  // Logging settings
  logToFile: {
    type: "boolean",
    default: DEFAULT_SETTINGS.logToFile,
    // accept both true and false as valid booleans
    validate: (val: boolean) => typeof val === "boolean",
  },

  logFilePath: {
    type: "string",
    default: DEFAULT_SETTINGS.logFilePath,
    validate: (val: string) => val.length <= 4096,
  },

  logMaxBytes: {
    type: "number",
    default: DEFAULT_SETTINGS.logMaxBytes,
    validate: (val: number) =>
      Number.isInteger(val) && val >= 1024 && val <= MAX_LOG_SIZE_BYTES,
  },

  logMaxBackups: {
    type: "number",
    default: DEFAULT_SETTINGS.logMaxBackups,
    validate: (val: number) => Number.isInteger(val) && val >= 0 && val <= 99,
  },

  liveEntryLimit: {
    type: "number",
    default: DEFAULT_SETTINGS.liveEntryLimit,
    validate: isValidLiveEntryLimit,
  },
  filterDiagnosticsEnabled: {
    type: "boolean",
    default: DEFAULT_SETTINGS.filterDiagnosticsEnabled,
  },

  // Elasticsearch settings
  elasticUrl: {
    type: "string",
    default: DEFAULT_SETTINGS.elasticUrl,
    validate: (val: string) => val.length <= 2048,
  },
  elasticSize: {
    type: "number",
    default: DEFAULT_SETTINGS.elasticSize,
    validate: (val: number) =>
      Number.isInteger(val) && val >= 1 && val <= 500000,
  },
  elasticUser: {
    type: "string",
    default: DEFAULT_SETTINGS.elasticUser,
    validate: (val: string) => val.length <= 256,
  },
  elasticPassEnc: {
    type: "string",
    default: DEFAULT_SETTINGS.elasticPassEnc,
    validate: (val: string) => val.length <= 8192,
  },
};

/**
 * Current settings version for migration
 */
export const SETTINGS_VERSION = 2;

/**
 * Validates a single setting value against its schema
 * @param {string} key - Setting key
 * @param {unknown} value - Value to validate
 * @returns {{ valid: boolean, value: unknown, error?: string }}
 */
export function validateSetting(
  key: string,
  value: unknown,
): { valid: boolean; value: unknown; error?: string } {
  const schema = (
    SETTINGS_SCHEMA as Record<
      string,
      { type: string; default: unknown; validate?: (val: unknown) => boolean }
    >
  )[key];

  if (!schema) {
    return { valid: false, value: null, error: `Unknown setting: ${key}` };
  }

  // Null/undefined check
  if (value === null || value === undefined) {
    return { valid: true, value: schema.default };
  }

  // Type check
  const actualType = Array.isArray(value) ? "array" : typeof value;
  if (actualType !== schema.type) {
    return {
      valid: false,
      value: schema.default,
      error: `Invalid type for ${key}: expected ${schema.type}, got ${actualType}`,
    };
  }

  // Custom validation
  if (schema.validate && !schema.validate(value)) {
    return {
      valid: false,
      value: schema.default,
      error: `Validation failed for ${key}`,
    };
  }

  return { valid: true, value };
}

/**
 * Validates and sanitizes a settings object
 * @param {Object} settings - Raw settings object
 * @returns {{ settings: Object, errors: string[] }}
 */
export function validateSettings(settings: Record<string, unknown>): {
  settings: Record<string, unknown>;
  errors: string[];
} {
  const validated: Record<string, unknown> = {};
  const errors: string[] = [];
  const current = migrateLegacyPollInterval(settings);

  // Validate each known setting
  for (const key of Object.keys(SETTINGS_SCHEMA)) {
    const result = validateSetting(key, current[key]);
    validated[key] = result.value;

    if (!result.valid && result.error) {
      errors.push(result.error);
    }
  }

  return { settings: validated, errors };
}

/**
 * Merges partial settings with defaults, validating each value
 * - Keys with undefined/null are ignored to preserve existing values.
 * @param {Object} partialSettings - Partial settings to merge
 * @param {Object} defaults - Default settings (optional)
 * @returns {Object}
 */
export function mergeSettings(
  partialSettings: Record<string, unknown>,
  defaults: Record<string, unknown> | null = null,
): Record<string, unknown> {
  const base = defaults
    ? migrateLegacyPollInterval(defaults)
    : getDefaultSettings();
  const result: Record<string, unknown> = { ...base };

  if (!partialSettings || typeof partialSettings !== "object") {
    return result;
  }

  for (const [key, value] of Object.entries(
    migrateLegacyPollInterval(partialSettings),
  )) {
    if (key in SETTINGS_SCHEMA) {
      // Skip undefined/null to avoid resetting to defaults unintentionally
      if (value === undefined || value === null) continue;
      const validation = validateSetting(key, value);
      result[key] = validation.value;
    }
  }

  return result;
}

/**
 * Gets default settings for all schema entries
 * @returns {Object}
 */
export function getDefaultSettings(): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(SETTINGS_SCHEMA)) {
    const schemaObj = schema as Record<string, unknown>;
    defaults[key] = schemaObj.default;
  }
  return defaults;
}

/**
 * Migrates settings from an older version
 * @param {Object} settings - Settings to migrate
 * @param {number} fromVersion - Current version of settings
 * @returns {Object}
 */
export function migrateSettings(
  settings: Record<string, unknown>,
  fromVersion: number,
): Record<string, unknown> {
  const migrated: Record<string, unknown> = {
    ...migrateLegacyPollInterval(settings),
  };

  // Migration from version 0 (no version) to version 1
  if (fromVersion < 1) {
    // Add any new fields with defaults
    const defaults = getDefaultSettings();
    for (const key of Object.keys(defaults)) {
      if (!(key in migrated)) {
        migrated[key] = defaults[key];
      }
    }
  }

  return migrated;
}

/**
 * Safely parses settings JSON with error handling
 * @param {string} jsonString - JSON string to parse
 * @returns {{ success: boolean, settings?: Object, error?: string }}
 */
export function parseSettingsJSON(jsonString: string): {
  success: boolean;
  settings?: Record<string, unknown>;
  error?: string;
} {
  try {
    if (!jsonString) {
      return { success: false, error: "Invalid input: not a string" };
    }

    const parsed = JSON.parse(jsonString) as unknown;

    if (typeof parsed !== "object" || parsed === null) {
      return { success: false, error: "Invalid JSON: not an object" };
    }

    // Check version and migrate if needed
    const parsedObj = parsed as Record<string, unknown>;
    const version =
      typeof parsedObj._version === "number" ? parsedObj._version : 0;
    const settings =
      version < SETTINGS_VERSION
        ? migrateSettings(parsedObj, version)
        : parsedObj;

    // Validate and sanitize
    const { settings: validated, errors } = validateSettings(
      settings as Record<string, unknown>,
    );

    if (errors.length > 0) {
      // Use console.warn to avoid depending on renderer logger in Node context
      console.warn("Settings validation warnings:", errors);
    }

    // Add current version
    (validated as any)._version = SETTINGS_VERSION;

    return { success: true, settings: validated };
  } catch (err) {
    return {
      success: false,
      error: `JSON parse error: ${(err as any)?.message || String(err)}`,
    };
  }
}

/**
 * Safely stringifies settings to JSON
 * @param {Object} settings - Settings to stringify
 * @returns {{ success: boolean, json?: string, error?: string }}
 */
export function stringifySettingsJSON(settings: Record<string, any>): {
  success: boolean;
  json?: string;
  error?: string;
} {
  try {
    if (typeof settings !== "object" || settings === null) {
      return { success: false, error: "Invalid settings: not an object" };
    }

    // Validate before stringifying
    const { settings: validated } = validateSettings(settings);

    // Add version marker
    (validated as any)._version = SETTINGS_VERSION;

    const json = JSON.stringify(validated, null, 2);
    return { success: true, json };
  } catch (err) {
    return {
      success: false,
      error: `JSON stringify error: ${(err as any)?.message || String(err)}`,
    };
  }
}
