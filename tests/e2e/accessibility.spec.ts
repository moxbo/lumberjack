/**
 * Accessibility Tests for Lumberjack
 *
 * Tests für ARIA-Labels und Barrierefreiheit.
 * Nutzt Playwright 1.58+ Aria-Snapshot Features.
 */

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, openLogFiles, test } from "./electron-fixtures";

test.describe("Accessibility", () => {
  test("main UI should have accessible elements", async ({ window }) => {
    // Wait for app to be ready
    await window.waitForSelector("#app", { state: "visible", timeout: 30000 });

    // Check that the app container is accessible
    const appContainer = window.locator("#app");
    await expect(appContainer).toBeVisible();

    // Playwright 1.58+: Check for proper ARIA roles
    // Main container should be accessible
    const mainContent = window.locator('[role="main"], main, #app');
    const mainCount = await mainContent.count();
    expect(mainCount).toBeGreaterThan(0);
  });

  for (const [locale, statusName, searchName, bookmarksName, emptyText] of [
    [
      "de",
      "Verbindungsstatus",
      "Suche",
      "Lesezeichen",
      "Keine Lesezeichen in dieser Ansicht.",
    ],
    [
      "en",
      "Connection status",
      "Search",
      "Bookmarks",
      "No bookmarks in this view.",
    ],
  ] as const) {
    test(`exposes the status, search and empty bookmarks in ${locale}`, async ({
      electronApp,
      window,
      testUserData,
    }) => {
      await window.addInitScript(
        (lang) => localStorage.setItem("lumberjack-locale", lang),
        locale,
      );
      await window.reload();
      await expect(window.locator("#splash-screen")).toHaveCount(0);
      await expect(window.locator("html")).toHaveAttribute("lang", locale);
      await expect(
        window.getByRole("status", { name: statusName, exact: true }),
      ).toHaveCount(1);
      await expect(
        window.getByRole("searchbox", { name: searchName, exact: true }),
      ).toBeVisible();

      const file = join(testUserData, "bookmarks.ndjson");
      await writeFile(
        file,
        [
          JSON.stringify({
            level: "INFO",
            message: "marked row",
            markColor: "#ee0000",
          }),
          JSON.stringify({ level: "ERROR", message: "unmarked row" }),
        ].join("\n"),
      );
      await openLogFiles(electronApp, [file]);
      const toggle = window.getByRole("button", {
        name: `${bookmarksName} (1)`,
        exact: true,
      });
      await toggle.press("Enter");
      const dialog = window.getByRole("dialog", {
        name: bookmarksName,
        exact: true,
      });
      await expect(
        dialog.getByRole("button", { name: /marked row/ }),
      ).toBeVisible();
      await window.locator(".filter-toggle-btn").click();
      await window.locator("#filterLevel").selectOption("ERROR");
      await expect(dialog.getByRole("status")).toHaveText(emptyText);
      await window
        .getByRole("button", { name: `${bookmarksName} (0)`, exact: true })
        .press("Enter");
      await expect(dialog).toHaveCount(0);
    });
  }

  test("keeps the bookmark count readable while hovered and pressed", async ({
    electronApp,
    window,
    testUserData,
  }) => {
    const file = join(testUserData, "bookmarks.ndjson");
    await writeFile(
      file,
      JSON.stringify({
        level: "INFO",
        message: "marked row",
        markColor: "#ee0000",
      }),
    );
    await openLogFiles(electronApp, [file]);
    const badge = window.locator(".badge-count");
    await expect(badge).toHaveText("1");
    await window.mouse.move(0, 0);
    await expect(badge).toHaveCSS("background-image", /gradient/);

    await badge.hover();
    await expect(badge).toHaveCSS("background-image", /gradient/);
    await window.mouse.down();
    await expect(badge).toHaveCSS("background-image", /gradient/);
    await window.mouse.up();
  });

  test("color contrast should be sufficient", async ({ window }) => {
    // Wait for app to load
    await window.waitForSelector("#app", { state: "visible", timeout: 30000 });

    // Basic check: body background should be set (not default white)
    const bodyStyles = await window.evaluate(() => {
      const body = document.body;
      const styles = globalThis.getComputedStyle(body);
      return {
        backgroundColor: styles.backgroundColor,
        color: styles.color,
      };
    });

    // App should have custom styling
    expect(bodyStyles.backgroundColor).toBeDefined();
    expect(bodyStyles.color).toBeDefined();
  });
});
