import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, openLogFiles, test } from "./electron-fixtures";

test("entry actions work from the list, the actions button and the window edge", async ({
  electronApp,
  window: page,
  testUserData,
}) => {
  const file = join(testUserData, "actions.ndjson");
  await writeFile(
    file,
    JSON.stringify({
      timestamp: "2026-01-01",
      level: "INFO",
      message: "one entry",
    }),
  );
  await openLogFiles(electronApp, [file]);
  const list = page.locator(".list");
  await expect(list.getByRole("option")).toHaveCount(1);
  await list.press("Home");
  await list.press("Shift+F10");
  const menu = page.getByRole("menu", {
    name: /Eintragsaktionen|Entry actions/,
  });
  const copy = menu.getByRole("menuitem", { name: /Kopieren|Copy/i });
  await expect(copy).toBeFocused();
  await page.keyboard.press("ArrowDown");
  const amber = menu.getByRole("menuitem", { name: /Bernstein|Amber/i });
  await expect(amber).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(list).toBeFocused();
  await expect(page.locator(".details.inspector")).toHaveAttribute(
    "data-tinted",
    "1",
  );

  const trigger = page.getByRole("button", {
    name: /^(Eintragsaktionen|Entry actions)$/,
  });
  await trigger.click();
  await expect(copy).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await list.press("ContextMenu");
  await expect(copy).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(list).toBeFocused();

  const viewport = await page.evaluate(() => ({
    x: innerWidth,
    y: innerHeight,
  }));
  await list.getByRole("option").dispatchEvent("contextmenu", {
    clientX: viewport.x - 1,
    clientY: viewport.y - 1,
    button: 2,
  });
  await expect(copy).toBeFocused();
  const bounds = await menu.boundingBox();
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.x);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.y);
});
