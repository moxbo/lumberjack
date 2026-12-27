import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import { AutoUpdaterService } from "../AutoUpdaterService";

vi.mock("electron", () => ({
  app: { isPackaged: true, getVersion: () => "1.0.0" },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  shell: {},
}));
vi.mock("electron-log/main", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("fs")>()),
  existsSync: () => true,
}));

class FakeUpdater extends EventEmitter {
  checkForUpdates = vi.fn(() => {
    this.emit("update-available", { version: this.latest });
    return Promise.resolve({ updateInfo: { version: this.latest } });
  });
  quitAndInstall = vi.fn();
  latest = "1.1.0";
}

// The service loads electron-updater lazily through require(), which vi.mock
// does not intercept.
const nodeRequire = createRequire(import.meta.url);
const updaterPath = nodeRequire.resolve("electron-updater");

describe("AutoUpdaterService", () => {
  const originalModule = nodeRequire.cache[updaterPath];
  let updater: FakeUpdater;
  let service: AutoUpdaterService;
  let statuses: string[];

  beforeEach(async () => {
    vi.stubEnv("PORTABLE_EXECUTABLE_DIR", "");
    vi.stubEnv("GH_TOKEN", "");
    vi.stubEnv("GITHUB_TOKEN", "");
    Object.defineProperty(process, "resourcesPath", {
      value: "/resources",
      configurable: true,
    });
    updater = new FakeUpdater();
    nodeRequire.cache[updaterPath] = {
      exports: { autoUpdater: updater },
    } as NodeJS.Module;
    statuses = [];
    service = new AutoUpdaterService();
    service.setMainWindow({
      isDestroyed: () => false,
      webContents: {
        send: (_channel: string, status: { status: string }) =>
          statuses.push(status.status),
      },
    } as unknown as BrowserWindow);
    await service.checkForUpdates();
  });

  afterEach(() => {
    service.dispose();
    vi.unstubAllEnvs();
    if (originalModule) nodeRequire.cache[updaterPath] = originalModule;
    else delete nodeRequire.cache[updaterPath];
  });

  it("starts the installer once, after the other instances have closed", async () => {
    let closeInstances = (): void => {};
    const hook = vi.fn(
      () => new Promise<void>((resolve) => (closeInstances = resolve)),
    );
    service.setPreInstallHook(hook);
    updater.emit("update-downloaded", { version: "1.1.0" });

    const first = service.installUpdate();
    const second = service.installUpdate();
    expect(statuses.at(-1)).toBe("installing");
    expect(updater.quitAndInstall).not.toHaveBeenCalled();

    closeInstances();
    await Promise.all([first, second]);
    expect(hook).toHaveBeenCalledOnce();
    expect(updater.quitAndInstall).toHaveBeenCalledOnce();
  });

  it("allows another attempt after the installation failed", async () => {
    updater.emit("update-downloaded", { version: "1.1.0" });
    await service.installUpdate();
    updater.emit("error", new Error("signature mismatch"));
    expect(statuses.at(-1)).toBe("error");

    await service.installUpdate();
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(2);
  });

  it("offers a downloaded version for installation until a newer one appears", async () => {
    expect(statuses.at(-1)).toBe("available");
    updater.emit("update-downloaded", { version: "1.1.0" });

    await service.checkForUpdates();
    expect(statuses.at(-1)).toBe("downloaded");

    updater.emit("update-available", { version: "1.2.0" });
    expect(statuses.at(-1)).toBe("available");
  });
});
