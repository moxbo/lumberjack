"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/utils/settings.ts
var settings_exports = {};
__export(settings_exports, {
  SETTINGS_SCHEMA: () => SETTINGS_SCHEMA,
  SETTINGS_VERSION: () => SETTINGS_VERSION,
  getDefaultSettings: () => getDefaultSettings,
  mergeSettings: () => mergeSettings,
  migrateSettings: () => migrateSettings,
  parseSettingsJSON: () => parseSettingsJSON,
  stringifySettingsJSON: () => stringifySettingsJSON,
  validateSetting: () => validateSetting,
  validateSettings: () => validateSettings
});
module.exports = __toCommonJS(settings_exports);

// src/utils/liveIngestionLimit.ts
var DEFAULT_LIVE_ENTRY_LIMIT = 5e5;
function isValidLiveEntryLimit(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

// src/constants/settings.ts
var DEFAULT_SETTINGS = {
  windowBounds: { width: 1200, height: 800 },
  isMaximized: false,
  tcpPort: 4445,
  httpUrl: "",
  httpPollInterval: 5,
  // seconds
  httpTailEmitInitial: false,
  httpTailAllowInsecureSSL: false,
  httpAuthHeaderEnc: "",
  logToFile: false,
  logFilePath: "",
  logMaxBytes: 10 * 1024 * 1024,
  logMaxBackups: 3,
  elasticUrl: "",
  elasticUser: "",
  elasticPassEnc: "",
  elasticSize: 1e4,
  elasticMaxParallel: 1,
  themeMode: "system",
  locale: "en",
  histLogger: [],
  histAppName: [],
  histEnvironment: [],
  histIndex: [],
  lastEnvironmentCase: "original",
  lastTimestampField: "",
  allowPrerelease: false,
  heapSizeMB: 4096,
  liveEntryLimit: DEFAULT_LIVE_ENTRY_LIMIT,
  filterDiagnosticsEnabled: false
};
function isValidTcpPort(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}
function isValidPollIntervalSec(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 1;
}
function migrateLegacyPollInterval(input) {
  if (!("httpInterval" in input)) return input;
  const { httpInterval: legacyMs, ...settings } = input;
  if (settings.httpPollInterval == null && typeof legacyMs === "number" && Number.isInteger(legacyMs) && legacyMs >= 500 && legacyMs <= 3e5) {
    return { ...settings, httpPollInterval: Math.max(1, legacyMs / 1e3) };
  }
  return settings;
}

// src/utils/settings.ts
var MAX_LOG_SIZE_BYTES = 1024 * 1024 * 1024;
var SETTINGS_SCHEMA = {
  // Window settings
  windowBounds: {
    type: "object",
    default: { ...DEFAULT_SETTINGS.windowBounds },
    validate: (val) => {
      if (typeof val !== "object" || val === null) return false;
      const { width, height } = val;
      return width >= 400 && width <= 4096 && height >= 300 && height <= 2160;
    }
  },
  // Network settings
  tcpPort: {
    type: "number",
    default: DEFAULT_SETTINGS.tcpPort,
    validate: isValidTcpPort
  },
  httpUrl: {
    type: "string",
    default: DEFAULT_SETTINGS.httpUrl,
    validate: (val) => val.length <= 2048
  },
  httpPollInterval: {
    type: "number",
    default: DEFAULT_SETTINGS.httpPollInterval,
    validate: isValidPollIntervalSec
  },
  // UI settings
  detailHeight: {
    type: "number",
    default: 300,
    validate: (val) => val >= 150 && val <= 2e3
  },
  detailWidth: {
    type: "number",
    default: 420,
    validate: (val) => Number.isFinite(val) && val >= 280 && val <= 1600
  },
  detailLayout: {
    type: "string",
    default: "bottom",
    validate: (val) => val === "bottom" || val === "right"
  },
  colTs: {
    type: "number",
    default: 220,
    validate: (val) => val >= 100 && val <= 600
  },
  colLvl: {
    type: "number",
    default: 90,
    validate: (val) => val >= 50 && val <= 200
  },
  colLogger: {
    type: "number",
    default: 280,
    validate: (val) => val >= 100 && val <= 800
  },
  // NEW: theme mode (persisted user choice)
  themeMode: {
    type: "string",
    default: DEFAULT_SETTINGS.themeMode,
    validate: (val) => ["system", "light", "dark"].includes(val)
  },
  // NEW: follow flags (persisted UI behaviour)
  follow: {
    type: "boolean",
    default: false,
    validate: (val) => typeof val === "boolean"
  },
  followSmooth: {
    type: "boolean",
    default: false,
    validate: (val) => typeof val === "boolean"
  },
  // History
  histLogger: {
    type: "array",
    default: [],
    validate: (val) => Array.isArray(val) && val.length <= 10 && val.every((item) => item.length <= 256)
  },
  // NEW: ElasticSearch histories for dropdowns
  histAppName: {
    type: "array",
    default: [],
    validate: (val) => Array.isArray(val) && val.length <= 10 && val.every((item) => item.length <= 256)
  },
  histEnvironment: {
    type: "array",
    default: [],
    validate: (val) => Array.isArray(val) && val.length <= 10 && val.every((item) => item.length <= 256)
  },
  histTrace: {
    type: "array",
    default: [],
    validate: (val) => Array.isArray(val) && val.length <= 10 && val.every((item) => item.length <= 256)
  },
  // Logging settings
  logToFile: {
    type: "boolean",
    default: DEFAULT_SETTINGS.logToFile,
    // accept both true and false as valid booleans
    validate: (val) => typeof val === "boolean"
  },
  logFilePath: {
    type: "string",
    default: DEFAULT_SETTINGS.logFilePath,
    validate: (val) => val.length <= 4096
  },
  logMaxBytes: {
    type: "number",
    default: DEFAULT_SETTINGS.logMaxBytes,
    validate: (val) => Number.isInteger(val) && val >= 1024 && val <= MAX_LOG_SIZE_BYTES
  },
  logMaxBackups: {
    type: "number",
    default: DEFAULT_SETTINGS.logMaxBackups,
    validate: (val) => Number.isInteger(val) && val >= 0 && val <= 99
  },
  liveEntryLimit: {
    type: "number",
    default: DEFAULT_SETTINGS.liveEntryLimit,
    validate: isValidLiveEntryLimit
  },
  filterDiagnosticsEnabled: {
    type: "boolean",
    default: DEFAULT_SETTINGS.filterDiagnosticsEnabled
  },
  // Elasticsearch settings
  elasticUrl: {
    type: "string",
    default: DEFAULT_SETTINGS.elasticUrl,
    validate: (val) => val.length <= 2048
  },
  elasticSize: {
    type: "number",
    default: DEFAULT_SETTINGS.elasticSize,
    validate: (val) => Number.isInteger(val) && val >= 1 && val <= 5e5
  },
  elasticUser: {
    type: "string",
    default: DEFAULT_SETTINGS.elasticUser,
    validate: (val) => val.length <= 256
  },
  elasticPassEnc: {
    type: "string",
    default: DEFAULT_SETTINGS.elasticPassEnc,
    validate: (val) => val.length <= 8192
  }
};
var SETTINGS_VERSION = 2;
function validateSetting(key, value) {
  const schema = SETTINGS_SCHEMA[key];
  if (!schema) {
    return { valid: false, value: null, error: `Unknown setting: ${key}` };
  }
  if (value === null || value === void 0) {
    return { valid: true, value: schema.default };
  }
  const actualType = Array.isArray(value) ? "array" : typeof value;
  if (actualType !== schema.type) {
    return {
      valid: false,
      value: schema.default,
      error: `Invalid type for ${key}: expected ${schema.type}, got ${actualType}`
    };
  }
  if (schema.validate && !schema.validate(value)) {
    return {
      valid: false,
      value: schema.default,
      error: `Validation failed for ${key}`
    };
  }
  return { valid: true, value };
}
function validateSettings(settings) {
  const validated = {};
  const errors = [];
  const current = migrateLegacyPollInterval(settings);
  for (const key of Object.keys(SETTINGS_SCHEMA)) {
    const result = validateSetting(key, current[key]);
    validated[key] = result.value;
    if (!result.valid && result.error) {
      errors.push(result.error);
    }
  }
  return { settings: validated, errors };
}
function mergeSettings(partialSettings, defaults = null) {
  const base = defaults ? migrateLegacyPollInterval(defaults) : getDefaultSettings();
  const result = { ...base };
  if (!partialSettings || typeof partialSettings !== "object") {
    return result;
  }
  for (const [key, value] of Object.entries(
    migrateLegacyPollInterval(partialSettings)
  )) {
    if (key in SETTINGS_SCHEMA) {
      if (value === void 0 || value === null) continue;
      const validation = validateSetting(key, value);
      result[key] = validation.value;
    }
  }
  return result;
}
function getDefaultSettings() {
  const defaults = {};
  for (const [key, schema] of Object.entries(SETTINGS_SCHEMA)) {
    const schemaObj = schema;
    defaults[key] = schemaObj.default;
  }
  return defaults;
}
function migrateSettings(settings, fromVersion) {
  const migrated = {
    ...migrateLegacyPollInterval(settings)
  };
  if (fromVersion < 1) {
    const defaults = getDefaultSettings();
    for (const key of Object.keys(defaults)) {
      if (!(key in migrated)) {
        migrated[key] = defaults[key];
      }
    }
  }
  return migrated;
}
function parseSettingsJSON(jsonString) {
  try {
    if (!jsonString) {
      return { success: false, error: "Invalid input: not a string" };
    }
    const parsed = JSON.parse(jsonString);
    if (typeof parsed !== "object" || parsed === null) {
      return { success: false, error: "Invalid JSON: not an object" };
    }
    const parsedObj = parsed;
    const version = typeof parsedObj._version === "number" ? parsedObj._version : 0;
    const settings = version < SETTINGS_VERSION ? migrateSettings(parsedObj, version) : parsedObj;
    const { settings: validated, errors } = validateSettings(
      settings
    );
    if (errors.length > 0) {
      console.warn("Settings validation warnings:", errors);
    }
    validated._version = SETTINGS_VERSION;
    return { success: true, settings: validated };
  } catch (err) {
    return {
      success: false,
      error: `JSON parse error: ${err?.message || String(err)}`
    };
  }
}
function stringifySettingsJSON(settings) {
  try {
    if (typeof settings !== "object" || settings === null) {
      return { success: false, error: "Invalid settings: not an object" };
    }
    const { settings: validated } = validateSettings(settings);
    validated._version = SETTINGS_VERSION;
    const json = JSON.stringify(validated, null, 2);
    return { success: true, json };
  } catch (err) {
    return {
      success: false,
      error: `JSON stringify error: ${err?.message || String(err)}`
    };
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SETTINGS_SCHEMA,
  SETTINGS_VERSION,
  getDefaultSettings,
  mergeSettings,
  migrateSettings,
  parseSettingsJSON,
  stringifySettingsJSON,
  validateSetting,
  validateSettings
});
