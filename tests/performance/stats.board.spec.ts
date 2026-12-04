import { open } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Page } from "@playwright/test";
import { expect, openLogFiles, test } from "../e2e/electron-fixtures";

test.use({ appRoot: resolve(process.env.PERF_BOARD_APP_ROOT || ".") });

async function openPalette(page: Page) {
  await page
    .getByRole("button", { name: /^(More actions|Weitere Aktionen)$/ })
    .click();
  await expect(
    page
      .locator(".command-palette-item-label")
      .filter({ hasText: /statistics|statistik/i }),
  ).toBeVisible();
}

// Measure until the first frame with the expected statistics, not Playwright's polling interval.
function startMeasurement(page: Page, expected: number, opening: boolean) {
  return page.evaluateHandle(
    ({ expected, opening }) => {
      if (!PerformanceObserver.supportedEntryTypes.includes("longtask"))
        throw new Error("Missing Long Tasks API");
      const tasks: PerformanceEntry[] = [];
      const observer = new PerformanceObserver((list) =>
        tasks.push(...list.getEntries()),
      );
      observer.observe({ type: "longtask" });
      let start = performance.now();
      const off = opening
        ? undefined
        : window.api.onAppend(() => {
            start = performance.now();
          });
      const result = new Promise<{ ms: number; longest: number }>(
        (resolve, reject) => {
          function frame() {
            if (document.hidden || performance.now() - start > 20_000) {
              off?.();
              observer.disconnect();
              reject(new Error("Hidden window or statistics did not settle"));
              return;
            }
            if (
              document.querySelector(".stats-dialog .stats-tile-value")
                ?.textContent !== String(expected)
            ) {
              requestAnimationFrame(frame);
              return;
            }
            const end = performance.now();
            requestAnimationFrame(() => {
              tasks.push(...observer.takeRecords());
              observer.disconnect();
              off?.();
              resolve({
                ms: end - start,
                longest: tasks.reduce(
                  (max, task) =>
                    Math.max(
                      max,
                      Math.min(end, task.startTime + task.duration) -
                        Math.max(start, task.startTime),
                    ),
                  0,
                ),
              });
            });
          }
          if (opening) {
            const item = [
              ...document.querySelectorAll<HTMLElement>(
                ".command-palette-item",
              ),
            ].find((el) =>
              /statistics|statistik/i.test(
                el.querySelector(".command-palette-item-label")?.textContent ??
                  "",
              ),
            );
            if (!item) throw new Error("Missing statistics command");
            start = performance.now();
            item.click();
          }
          requestAnimationFrame(frame);
        },
      );
      return { result };
    },
    { expected, opening },
  );
}

for (const rows of [50_000, 500_000]) {
  test(`open statistics and append live rows (${rows})`, async ({
    electronApp,
    window: page,
    testUserData,
  }) => {
    const file = join(testUserData, "stats.ndjson");
    const fd = await open(file, "w");
    const epoch = Date.UTC(2026, 0, 1);
    try {
      for (let offset = 0; offset < rows; offset += 5000) {
        const lines = Array.from({ length: 5000 }, (_, i) => {
          const n = offset + i;
          return JSON.stringify({
            timestamp: new Date(epoch + n).toISOString(),
            level: n % 1000 === 0 ? "ERROR" : "INFO",
            logger: `service.${n % 24}`,
            message: `entry ${n}`,
          });
        });
        await fd.writeFile(lines.join("\n") + "\n");
      }
    } finally {
      await fd.close();
    }
    await expect(page.locator("#splash-screen")).toHaveCount(0);
    await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      win.show();
      win.focus();
    });
    await page.bringToFront();
    await openLogFiles(electronApp, [file]);
    await expect(page.locator("#countTotal")).toHaveText(String(rows));
    await expect(page.locator("#btnOpenLogs")).toBeEnabled();
    const foreground = await page.evaluateHandle(() => {
      let interrupted = false;
      const ready = new Promise<boolean>((resolve) => {
        window.api.onWindowVisibilityChange((visible) => {
          interrupted ||= !visible;
          resolve(visible);
        });
      });
      return { ready, interrupted: () => interrupted || document.hidden };
    });
    expect(await foreground.evaluate((p) => p.ready)).toBe(true);
    let appended = 0;
    for (const scope of ["all", "sparse"]) {
      if (scope === "sparse") {
        await page.locator(".filter-toggle-btn").click();
        await page.locator("#filterLevel").selectOption("ERROR");
      }
      let visible = (scope === "all" ? rows : rows / 1000) + appended;
      await expect(page.locator("#countFiltered")).toHaveText(String(visible));
      await expect(page.locator(".filter-progress")).toHaveCount(0);
      for (let repetition = 0; repetition < 3; repetition++) {
        await openPalette(page);
        const opening = await startMeasurement(page, visible, true);
        const opened = await opening.evaluate((handle) => handle.result);
        await opening.dispose();
        const update = await startMeasurement(page, ++visible, false);
        await electronApp.evaluate(
          ({ BrowserWindow }, timestamp) => {
            BrowserWindow.getAllWindows()[0]!.webContents.send("logs:append", [
              {
                timestamp,
                source: "tcp:stats-board",
                message: "next",
                level: "ERROR",
                logger: "service.0",
              },
            ]);
          },
          new Date(epoch + rows + ++appended).toISOString(),
        );
        const updated = await update.evaluate((handle) => handle.result);
        await update.dispose();
        process.stdout.write(
          `STATS_SAMPLE ${JSON.stringify({ rows, scope, repetition, opened, updated })}\n`,
        );
        await page.locator(".stats-dialog .modal-actions button").click();
        await expect(page.locator(".stats-dialog")).toHaveCount(0);
      }
    }
    expect(await foreground.evaluate((p) => p.interrupted())).toBe(false);
    await foreground.dispose();
  });
}
