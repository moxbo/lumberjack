/**
 * Electron Test Fixtures for Playwright
 *
 * Provides reusable fixtures for launching and interacting with
 * the Lumberjack Electron application.
 */

import {
  test as base,
  expect,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { _electron as electron } from "playwright";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { createRequire } from "node:module";
import { fileURLToPath } from "url";

// Get __dirname equivalent in ESM
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Custom test fixture that launches the Electron app
export const test = base.extend<{
  electronApp: ElectronApplication;
  window: Page;
  testUserData: string;
  appRoot: string;
}>({
  appRoot: [path.resolve(__dirname, "../.."), { option: true }],
  // eslint-disable-next-line no-empty-pattern
  testUserData: async ({}, use) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lumberjack-e2e-"));
    try {
      await use(directory);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
  electronApp: async ({ testUserData, appRoot: projectRoot }, use) => {
    for (const artifact of [
      "dist-main/main.cjs",
      "release/app/dist/preload/preload.js",
      "release/app/dist/renderer/index.html",
    ]) {
      if (!fs.existsSync(path.join(projectRoot, artifact))) {
        throw new Error(
          `Missing ${artifact}. Run 'npm run build:prod' before the Electron tests.`,
        );
      }
    }

    // Detect CI environment
    const isCI = process.env.CI === "true" || process.env.CI === "1";

    // Launch Electron app with the project directory as cwd
    const electronApp = await electron.launch({
      executablePath: createRequire(path.join(projectRoot, "package.json"))(
        "electron",
      ) as string,
      args: [
        projectRoot,
        // Disable GPU for CI stability (headless environments)
        ...(isCI
          ? [
              "--disable-gpu",
              "--disable-software-rasterizer",
              "--no-sandbox",
              "--disable-dev-shm-usage",
            ]
          : []),
      ],
      cwd: projectRoot,
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITE_DEV_SERVER_URL: "",
        LUMBERJACK_E2E_TEST: "1",
        LUMBERJACK_E2E_USER_DATA: testUserData,
        PORTABLE_EXECUTABLE_DIR: "",
        // Disable hardware acceleration for CI stability
        LUMBERJACK_DISABLE_GPU: isCI ? "1" : "0",
        // Increase timeout for CI
        ELECTRON_ENABLE_LOGGING: isCI ? "1" : "0",
      },
      timeout: isCI ? 120000 : 60000, // Longer timeout for CI
    });
    const electronProcess = electronApp.process();
    const exited = new Promise<void>((resolve) => {
      if (
        electronProcess.exitCode !== null ||
        electronProcess.signalCode !== null
      ) {
        resolve();
      } else {
        electronProcess.once("exit", () => resolve());
      }
    });

    try {
      const profile = await electronApp.evaluate(({ app }) =>
        app.getPath("userData"),
      );
      expect(profile).toBe(testUserData);
      await use(electronApp);
    } finally {
      let closeTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          electronApp.close(),
          new Promise<never>((_, reject) => {
            closeTimeout = setTimeout(
              () =>
                reject(new Error("Electron did not close within 10 seconds")),
              10_000,
            );
          }),
        ]);
      } finally {
        clearTimeout(closeTimeout);
        // A lost debugger connection must not leave Electron writing to a deleted profile.
        if (
          electronProcess.exitCode === null &&
          electronProcess.signalCode === null
        ) {
          electronProcess.kill("SIGKILL");
        }
        await exited;
      }
    }
  },

  window: async ({ electronApp }, use) => {
    // Wait for the first BrowserWindow to open
    const window = await electronApp.firstWindow();

    // Wait for the window to be fully loaded
    await window.waitForLoadState("domcontentloaded");

    // Use the fixture
    await use(window);
  },
});

export { expect };

export async function openLogFiles(
  app: ElectronApplication,
  paths: string[],
): Promise<void> {
  // This helper sends menu:cmd directly, bypassing Main's window-ready queue.
  const window = await app.firstWindow();
  await expect(window.locator("#btnOpenLogs")).toBeVisible();
  await expect(window.locator("#splash-screen")).toHaveCount(0);
  await app.evaluate(({ dialog, BrowserWindow }, filePaths) => {
    BrowserWindow.getFocusedWindow = () =>
      BrowserWindow.getAllWindows()[0] ?? null;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
    BrowserWindow.getAllWindows()[0]!.webContents.send("menu:cmd", {
      type: "open-files",
    });
  }, paths);
}

/**
 * Helper to wait for the app to be fully initialized
 */
export async function waitForAppReady(
  window: Page,
  timeout = 30000,
): Promise<void> {
  // Wait for main content to be visible
  await window.waitForSelector('[data-testid="app-container"], #root, .app', {
    state: "visible",
    timeout,
  });
}

/**
 * Helper to take a screenshot with timestamp
 */
export async function takeDebugScreenshot(
  window: Page,
  name: string,
): Promise<void> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  await window.screenshot({
    path: `test-results/debug-${name}-${timestamp}.png`,
    fullPage: true,
  });
}

/**
 * Helper to get app info from main process
 */
export async function getAppInfo(electronApp: ElectronApplication): Promise<{
  name: string;
  version: string;
  isPackaged: boolean;
}> {
  return await electronApp.evaluate(async ({ app }) => ({
    name: app.getName(),
    version: app.getVersion(),
    isPackaged: app.isPackaged,
  }));
}
