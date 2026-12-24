import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { randomUUID } from "crypto";
import { app } from "electron";
import { SettingsService } from "../SettingsService";
import {
  normalizeSettingsForm,
  settingsFormPatch,
} from "../../utils/settingsForm";
import { DEFAULT_LIVE_ENTRY_LIMIT } from "../../utils/liveIngestionLimit";

const keychain = vi.hoisted(() => ({
  isAsyncEncryptionAvailable:
    vi.fn<Electron.SafeStorage["isAsyncEncryptionAvailable"]>(),
  encryptStringAsync: vi.fn<Electron.SafeStorage["encryptStringAsync"]>(),
  decryptStringAsync: vi.fn<Electron.SafeStorage["decryptStringAsync"]>(),
}));
const logInfo = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({
  app: { getPath: vi.fn() },
  safeStorage: keychain,
}));
vi.mock("electron-log/main", () => ({
  default: { debug: vi.fn(), info: logInfo, warn: vi.fn(), error: vi.fn() },
}));

let directory: string;
let settingsPath: string;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv("PORTABLE_EXECUTABLE_DIR", "");
  directory = path.join(
    process.cwd(),
    `.settings-live-limit-test-${randomUUID()}`,
  );
  settingsPath = path.join(directory, "settings.json");
  await fs.promises.mkdir(directory);
  vi.spyOn(app, "getPath").mockReturnValue(directory);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.promises.rm(directory, { recursive: true, force: true });
});

describe("connection settings round trip", () => {
  it("rejects invalid IPC values while preserving valid custom seconds", () => {
    const service = new SettingsService();
    expect(service.validate({ tcpPort: 4.5 }).success).toBe(false);
    expect(service.validate({ httpPollInterval: NaN }).success).toBe(false);
    expect(service.validate({ httpPollInterval: 0.1 }).success).toBe(false);
    expect(
      service.validate({ tcpPort: 443, httpPollInterval: 7.5 }).success,
    ).toBe(true);
  });

  it.each([
    [undefined, 4445, 5],
    [{ tcpPort: 8443 }, 8443, 5],
    [{ httpPollInterval: 13 }, 4445, 13],
    [{ tcpPort: 443, httpPollInterval: 5000, httpInterval: 7000 }, 443, 5000],
    [{ httpInterval: 7500 }, 4445, 7.5],
  ] as const)(
    "loads, displays and saves %j without changing units",
    async (stored, tcpPort, intervalSec) => {
      if (stored)
        await fs.promises.writeFile(settingsPath, JSON.stringify(stored));
      const service = new SettingsService();
      await service.load();
      const expected = { tcpPort, httpPollInterval: intervalSec };
      expect(service.get()).toMatchObject(expected);
      const form = normalizeSettingsForm(service.get());
      expect(form).toMatchObject({ tcpPort, httpIntervalSec: intervalSec });
      const patch = settingsFormPatch(form);
      expect(patch).toMatchObject(expected);
      service.update(patch!);
      expect(await service.save()).toBe(true);
      const disk = JSON.parse(await fs.promises.readFile(settingsPath, "utf8"));
      expect(disk).toMatchObject(expected);
      expect(disk).not.toHaveProperty("httpInterval");
      const reopened = new SettingsService();
      reopened.loadSync();
      expect(reopened.get()).toMatchObject(expected);
    },
  );
});

describe("stored secrets", () => {
  it("keeps the ss1 envelope and reads the plaintext result from the OS", async () => {
    const bytes = Buffer.from([0, 255, 128]);
    keychain.isAsyncEncryptionAvailable.mockResolvedValueOnce(true);
    keychain.encryptStringAsync.mockResolvedValueOnce(bytes);
    keychain.decryptStringAsync.mockResolvedValueOnce({
      result: "fixture",
      shouldReEncrypt: false,
    });
    const service = new SettingsService();
    const encrypted = await service.encryptSecret("fixture");
    expect(encrypted).toBe("ss1:AP+A");
    expect(keychain.encryptStringAsync).toHaveBeenCalledWith("fixture");
    expect(await new SettingsService().decryptSecret(encrypted)).toBe(
      "fixture",
    );
    expect(keychain.decryptStringAsync).toHaveBeenCalledWith(bytes);
  });

  it("can still read gcm1 values without a keychain", async () => {
    keychain.isAsyncEncryptionAvailable.mockResolvedValueOnce(false);
    const encrypted = await new SettingsService().encryptSecret("fixture");
    expect(encrypted).toMatch(/^gcm1:/);
    expect(await new SettingsService().decryptSecret(encrypted)).toBe(
      "fixture",
    );
    expect(keychain.decryptStringAsync).not.toHaveBeenCalled();
  });

  it("removes a plaintext auth header left by older versions while loading", async () => {
    await fs.promises.writeFile(
      settingsPath,
      JSON.stringify({ tcpPort: 8443, httpAuthHeaderPlain: "Bearer fixture" }),
    );
    const service = new SettingsService();
    await service.load();
    expect(service.get()).not.toHaveProperty("httpAuthHeaderPlain");
    const disk = await fs.promises.readFile(settingsPath, "utf8");
    expect(disk).not.toContain("Bearer fixture");
    expect(JSON.parse(disk)).toMatchObject({ tcpPort: 8443 });
    expect(JSON.stringify(logInfo.mock.calls)).not.toContain("Bearer fixture");
  });

  it.each(["save", "saveSync"] as const)(
    "never writes plaintext or logs secrets in %s",
    async (save) => {
      const service = new SettingsService();
      await service.load();
      service.update({
        elasticPassEnc: "gcm1:password",
        httpAuthHeaderEnc: "gcm1:header",
        httpAuthHeaderPlain: "Bearer fixture",
        elasticPassPlain: "fixture-password",
      });
      expect(await service[save]()).toBe(true);
      const disk = await fs.promises.readFile(settingsPath, "utf8");
      expect(JSON.parse(disk)).toMatchObject({
        elasticPassEnc: "gcm1:password",
        httpAuthHeaderEnc: "gcm1:header",
      });
      expect(disk).not.toMatch(/Bearer fixture|fixture-password/);
      const logged = JSON.stringify(logInfo.mock.calls);
      expect(logged).toContain("httpAuthHeaderEnc");
      expect(logged).not.toMatch(/gcm1:|Bearer fixture|fixture-password/);
    },
  );

  it("does not downgrade to the fallback when OS encryption fails", async () => {
    keychain.isAsyncEncryptionAvailable.mockResolvedValueOnce(true);
    keychain.encryptStringAsync.mockRejectedValueOnce(
      new Error("keychain locked"),
    );
    await expect(
      new SettingsService().encryptSecret("fixture"),
    ).rejects.toThrow("keychain locked");
  });
});

it("requires explicit boolean opt-in for filter diagnostics and persists it", async () => {
  const service = new SettingsService();
  expect(service.get().filterDiagnosticsEnabled).toBe(false);
  await fs.promises.writeFile(
    settingsPath,
    JSON.stringify({ filterDiagnosticsEnabled: "true" }),
  );
  await service.load();
  expect(service.get().filterDiagnosticsEnabled).toBe(false);
  expect(
    service.validate({ filterDiagnosticsEnabled: "true" as never }).success,
  ).toBe(false);
  service.update({ filterDiagnosticsEnabled: true });
  expect(await service.save()).toBe(true);
  const restored = new SettingsService();
  restored.loadSync();
  expect(restored.get().filterDiagnosticsEnabled).toBe(true);
});

describe("live entry limit validation", () => {
  it("uses the finite default and permits unrelated settings patches", () => {
    const service = new SettingsService();
    expect(SettingsService.getDefaults().liveEntryLimit).toBe(
      DEFAULT_LIVE_ENTRY_LIMIT,
    );
    expect(service.get().liveEntryLimit).toBe(DEFAULT_LIVE_ENTRY_LIMIT);
    expect(service.validate({ follow: true })).toEqual({ success: true });
  });

  it.each([1, 42, DEFAULT_LIVE_ENTRY_LIMIT, Number.MAX_SAFE_INTEGER])(
    "accepts positive safe integer %s",
    (liveEntryLimit) => {
      expect(new SettingsService().validate({ liveEntryLimit })).toEqual({
        success: true,
      });
    },
  );

  it.each([
    null,
    0,
    -1,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    "",
    "500000",
    true,
    {},
    [],
  ])("explicitly rejects invalid limit %s", (value) => {
    const service = new SettingsService();
    expect(service.validate({ liveEntryLimit: value as number })).toEqual({
      success: false,
      error: `liveEntryLimit must be an integer between 1 and ${Number.MAX_SAFE_INTEGER}`,
    });
    expect(service.get().liveEntryLimit).toBe(DEFAULT_LIVE_ENTRY_LIMIT);
  });
});

describe.each(["sync", "async"] as const)(
  "live entry limit %s persistence",
  (mode) => {
    async function load(service: SettingsService): Promise<void> {
      if (mode === "sync") service.loadSync();
      else await service.load();
    }

    async function save(service: SettingsService): Promise<boolean> {
      return mode === "sync" ? service.saveSync() : service.save();
    }

    it.each([1, 73, DEFAULT_LIVE_ENTRY_LIMIT, Number.MAX_SAFE_INTEGER])(
      "persists and reloads the exact limit %s",
      async (liveEntryLimit) => {
        const service = new SettingsService();
        await load(service);
        service.update({ liveEntryLimit });
        expect(await save(service)).toBe(true);
        expect(
          JSON.parse(await fs.promises.readFile(settingsPath, "utf8")),
        ).toMatchObject({ liveEntryLimit });
        const restored = new SettingsService();
        await load(restored);
        expect(restored.get().liveEntryLimit).toBe(liveEntryLimit);
      },
    );

    it.each([
      undefined,
      null,
      0,
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
      "500000",
    ])(
      "defaults missing or invalid stored limit %s without changing other settings",
      async (liveEntryLimit) => {
        await fs.promises.writeFile(
          settingsPath,
          JSON.stringify({ liveEntryLimit, follow: true, tcpPort: 6123 }),
        );
        const service = new SettingsService();
        await load(service);
        expect(service.get()).toMatchObject({
          liveEntryLimit: DEFAULT_LIVE_ENTRY_LIMIT,
          follow: true,
          tcpPort: 6123,
        });
        expect(await save(service)).toBe(true);
        expect(
          JSON.parse(await fs.promises.readFile(settingsPath, "utf8")),
        ).toMatchObject({
          liveEntryLimit: DEFAULT_LIVE_ENTRY_LIMIT,
          follow: true,
          tcpPort: 6123,
        });
      },
    );

    it("preserves a concurrent limit update when saving unrelated settings", async () => {
      const first = new SettingsService();
      const second = new SettingsService();
      await load(first);
      await load(second);
      first.update({ liveEntryLimit: 100 });
      second.update({ follow: true });
      expect(await save(first)).toBe(true);
      expect(await save(second)).toBe(true);
      expect(second.get()).toMatchObject({
        liveEntryLimit: 100,
        follow: true,
      });
    });
  },
);
