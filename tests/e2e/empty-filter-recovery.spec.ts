import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, openLogFiles, test } from "./electron-fixtures";

test("recovers a filtered-out view without discarding other criteria or the navigation search", async ({
  electronApp,
  window: page,
  testUserData,
}) => {
  const file = join(testUserData, "empty-filter.ndjson");
  await writeFile(
    file,
    ["INFO", "WARN", "ERROR"]
      .map((level, i) =>
        JSON.stringify({
          level,
          timestamp: `2026-01-01T10:00:0${i}Z`,
          logger: "orders",
          message: `timeout ${i}`,
        }),
      )
      .join("\n"),
  );
  await openLogFiles(electronApp, [file]);
  await expect(page.locator("#countTotal")).toHaveText("3");
  const search = page.locator("#searchText");
  await search.fill("timeout");
  await search.press("Enter");
  const toggle = page.locator(".filter-toggle-btn");
  await toggle.click();
  await page.locator("#filterLevel").selectOption("WARN");
  const logger = page.locator("#filterLogger");
  await logger.fill("other-service");
  await logger.press("Enter");
  await expect(page.locator("#countFiltered")).toHaveText("0");
  await toggle.click();
  await page
    .getByRole("button", { name: /^(Filter bearbeiten|Edit filters)$/ })
    .click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.locator(".workspace-filterbar .chip-remove").first(),
  ).toBeFocused();
  await page.getByRole("button", { name: /Logger: other-service/ }).click();
  await expect(page.locator("#countFiltered")).toHaveText("2");
  await expect(page.locator("#filterLevel")).toHaveValue("WARN");
  await expect(search).toHaveValue("timeout");
  await search.fill("not in these rows");
  await search.press("Enter");
  await expect(page.locator("#btnNextMatch")).toBeDisabled();
  await expect(page.locator(".list-empty")).toHaveCount(0);
  // The committed logger is already empty. A full reset also clears its unsubmitted draft.
  await logger.fill("not submitted");
  await page.locator("#btnClearFilters").click();
  await expect(page.locator("#countFiltered")).toHaveText("3");
  await expect(search).toHaveValue("");
  await expect(logger).toHaveValue("");
});
