import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, openLogFiles, test } from "./electron-fixtures";

test("open statistics follows visible live timestamps, including late arrivals", async ({
  electronApp,
  window: page,
  testUserData,
}) => {
  // Use local wall times so the labels don't depend on the machine's time zone.
  const first = new Date(2026, 0, 1, 10).getTime();
  const last = first + 60_000;
  const file = join(testUserData, "stats.ndjson");
  await writeFile(
    file,
    [
      {
        timestamp: new Date(first).toISOString(),
        level: "ERROR",
        message: "visible",
      },
      {
        timestamp: new Date(last + 3_600_000).toISOString(),
        level: "INFO",
        message: "hidden",
      },
    ]
      .map((row) => JSON.stringify(row))
      .join("\n"),
  );
  await expect(page.locator("#splash-screen")).toHaveCount(0);
  await openLogFiles(electronApp, [file]);
  await expect(page.locator("#countTotal")).toHaveText("2");
  await page.locator(".filter-toggle-btn").click();
  await page.locator("#filterLevel").selectOption("ERROR");
  await expect(page.locator("#countFiltered")).toHaveText("1");
  await page
    .getByRole("button", { name: /^(More actions|Weitere Aktionen)$/ })
    .click();
  await page
    .locator(".command-palette-item-label")
    .filter({ hasText: /statistics|statistik/i })
    .click();
  const dialog = page.locator(".stats-dialog");
  const span = dialog.locator(".stats-timespan");
  await expect(span).toHaveText(
    "2026-01-01 10:00:00.000 — 2026-01-01 10:00:00.000",
  );
  // Parser output can contain numeric Unix milliseconds encoded as strings.
  await electronApp.evaluate(
    ({ BrowserWindow }, times) => {
      BrowserWindow.getAllWindows()[0]!.webContents.send(
        "logs:append",
        times.map((timestamp, i) => ({
          source: "tcp:stats",
          level: "ERROR",
          message: `live-${i}`,
          timestamp,
        })),
      );
    },
    [String(last), "invalid", new Date(first - 60_000).toISOString()],
  );
  await expect(dialog.locator(".stats-tile-value").first()).toHaveText("4");
  await expect(span).toHaveText(
    "2026-01-01 09:59:00.000 — 2026-01-01 10:01:00.000",
  );
});
