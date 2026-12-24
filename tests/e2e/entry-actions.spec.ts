import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ElasticSearchOptions } from "../../src/types/ipc";
import { expect, openLogFiles, test } from "./electron-fixtures";

test("adopts a real trace ID but never installs a filter for a truncated ID", async ({
  electronApp,
  window: page,
  testUserData,
}) => {
  const file = join(testUserData, "traces.ndjson");
  await writeFile(
    file,
    [
      {
        timestamp: "2026-01-01",
        logger: "normal",
        message: "one",
        mdc: { trace_id: "trace42" },
      },
      {
        timestamp: "2026-01-02",
        logger: "retained",
        message: "x".repeat(300_000),
        mdc: { trace_id: "T".repeat(2200) },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n"),
  );
  await openLogFiles(electronApp, [file]);
  const rows = page.locator(".list .row");
  const adopt = page.getByRole("menuitem", { name: /TraceID.*MDC/i });
  await expect(rows).toHaveCount(2);
  await rows.filter({ hasText: "normal" }).click({ button: "right" });
  await adopt.click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("normal");
  await page.locator(".dc-filter-group-label").click();
  await page.getByRole("button", { name: /TraceID: trace42/i }).click();
  await rows.filter({ hasText: "retained" }).click({ button: "right" });
  await adopt.click();
  await expect(
    page.getByText(/keine filterbare Trace-ID|no filterable trace ID/i),
  ).toBeVisible();
  await expect(page.locator("#countFiltered")).toHaveText("2");
});

test("actions target the clicked selection and only offer usable fields", async ({
  electronApp,
  window: page,
  testUserData,
}) => {
  const file = join(testUserData, "scope.ndjson");
  await writeFile(
    file,
    [
      { message: "first row", logger: "first" },
      { message: "second row", logger: "second", mdc: { trace_id: "trace42" } },
      {
        message: "third row",
        logger: "third.com.example.db.HikariConnectionPool",
        thread: "thread3",
        markColor: "#10B981",
      },
    ]
      .map((entry, i) =>
        JSON.stringify({ ...entry, timestamp: `2026-01-01T10:00:0${i}Z` }),
      )
      .join("\n"),
  );
  await openLogFiles(electronApp, [file]);
  const rows = page.locator(".list .row");
  await expect(rows).toHaveCount(3);
  const menu = page.getByRole("menu", {
    name: /Entry actions|Eintragsaktionen/,
  });
  const loggerAction = menu.getByRole("menuitem", { name: /Logger/i });
  const traceAction = menu.getByRole("menuitem", { name: /TraceID.*MDC/i });
  const removeMark = menu.getByRole("menuitem", {
    name: /Remove mark|Markierung löschen/i,
  });
  await rows.nth(0).click();
  await rows.nth(1).click({ modifiers: ["ControlOrMeta"] });
  await rows.nth(1).click({ button: "right" });
  await expect(menu).toContainText(/2 (entries|Einträge)/);
  await expect(menu.getByText(/^(Markierung|Mark)$/)).toBeVisible();
  await expect(loggerAction).toHaveCount(0);
  await expect(traceAction).toBeVisible();
  await expect(removeMark).toBeDisabled();
  await menu.getByRole("menuitem", { name: /Bernstein|Amber/ }).click();
  await expect(page.locator('.row[data-marked="1"]')).toHaveCount(3);
  await rows.nth(1).click({ button: "right" });
  await removeMark.click();
  await expect(page.locator('.row[data-marked="1"]')).toHaveCount(1);
  await rows.nth(2).click({ button: "right" });
  await expect(page.locator("#countSelected")).toHaveText("1");
  await expect(menu).toContainText(/Dieser Eintrag|This entry/);
  await expect(traceAction).toHaveCount(0);
  await removeMark.click();
  await expect(rows.nth(2)).toHaveAttribute("data-marked", "0");
  await rows.nth(2).click({ button: "right" });
  await expect(removeMark).toBeDisabled();
  const threadAction = menu.getByRole("menuitem", { name: /Thread.*thread3/i });
  await expect(threadAction).toBeVisible();
  const loggerIcon = await loggerAction.locator("svg").boundingBox();
  const threadIcon = await threadAction.locator("svg").boundingBox();
  const loggerText = await loggerAction.locator("span").boundingBox();
  const threadText = await threadAction.locator("span").boundingBox();
  expect(loggerIcon!.x).toBeCloseTo(threadIcon!.x, 1);
  expect(loggerText!.x).toBeCloseTo(threadText!.x, 1);
  expect(loggerText!.height).toBeGreaterThan(threadText!.height);
  await loggerAction.click();
  await expect(page.locator("#countFiltered")).toHaveText("1");
  await expect(
    page.locator(".filter-chip").filter({ hasText: "third" }),
  ).toBeVisible();
  await expect(rows.first()).toContainText("third row");
});

test("entry actions work from the list and the window edge", async ({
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
  await expect(copy).toHaveCSS("display", "flex");
  await expect(menu.locator(".colors")).toHaveCSS("display", "flex");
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

  await list.press("ContextMenu");
  await expect(copy).toBeFocused();
  const moreColors = menu.getByRole("menuitem", {
    name: /Weitere Farbe|More colors/i,
  });
  await moreColors.click();
  await expect(moreColors).toHaveAttribute("aria-expanded", "true");
  await expect(
    menu.getByRole("menuitem", { name: /^(Anwenden|Apply)$/ }),
  ).toBeVisible();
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

test("Elasticsearch logs and files do not duplicate each other in either order", async ({
  electronApp,
  window: page,
  testUserData,
}) => {
  const file = join(testUserData, "related.ndjson");
  await writeFile(
    file,
    [
      {
        "@timestamp": "2026-01-01T10:00:00.000Z",
        logger: "app",
        message: "traced row",
        traceId: "trace42",
      },
      {
        "@timestamp": "2026-01-01T11:00:00.000Z",
        logger: "app",
        message: "untraced row",
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n"),
  );
  const requests = await electronApp.evaluateHandle(({ ipcMain }) => {
    const calls: ElasticSearchOptions[] = [];
    ipcMain.removeHandler("elastic:search");
    ipcMain.handle("elastic:search", (_event, query: ElasticSearchOptions) => {
      calls.push(query);
      const [timestamp, known] = query.traceId
        ? ["2026-01-01T10:00:00Z", "traced row"]
        : ["2026-01-01T11:00:00Z", "untraced row"];
      return {
        ok: true,
        hasMore: false,
        entries: [
          known,
          `related to ${known}`,
          ...(query.duration ? ["repeated", "repeated"] : []),
        ].map((message, index) => ({
          source: `elastic://logs/${known}-${index}`,
          timestamp,
          logger: "app",
          message,
          mdc: query.traceId ? { TraceID: query.traceId } : {},
        })),
      };
    });
    return calls;
  });
  try {
    await openLogFiles(electronApp, [file]);
    const rows = page.locator(".list .row");
    await expect(rows).toHaveCount(2);
    const windowAction = page.getByRole("menuitem", { name: /±30 / });

    await rows.filter({ hasText: "traced row" }).first().click({
      button: "right",
    });
    await expect(windowAction).toHaveCount(0);
    await page.getByRole("menuitem", { name: /TraceID.*Elastic/i }).click();
    await expect(rows).toHaveCount(3);

    await rows.filter({ hasText: "untraced row" }).click({ button: "right" });
    await windowAction.click();
    await expect(rows).toHaveCount(4);

    // A regular search adds only its two separate, equal documents.
    await page.locator(".filter-toggle-btn").click();
    await page
      .locator(".filter-section")
      .getByRole("button", { name: /Elastic/i })
      .click();
    await page
      .locator(".modal")
      .filter({ has: page.locator(".es-dialog-section") })
      .locator(".modal-actions button")
      .last()
      .click();
    await expect(page.locator("#countTotal")).toHaveText("6");
    await expect(rows.filter({ hasText: "repeated" })).toHaveCount(2);

    // The other way round, a file adds only the row Elasticsearch did not deliver.
    const later = join(testUserData, "later.ndjson");
    await writeFile(
      later,
      ["repeated", "only in file"]
        .map((message) =>
          JSON.stringify({
            "@timestamp": "2026-01-01T11:00:00,000Z",
            logger: "app",
            message,
          }),
        )
        .join("\n"),
    );
    await openLogFiles(electronApp, [later]);
    await expect(rows.filter({ hasText: "only in file" })).toHaveCount(1);
    await expect(page.locator("#countTotal")).toHaveText("7");

    const [trace, time] = await requests.jsonValue();
    expect(trace?.traceId).toBe("trace42");
    expect(time).toMatchObject({
      from: "2026-01-01T10:59:30.000Z",
      to: "2026-01-01T11:00:30.000Z",
    });
  } finally {
    await requests.dispose();
  }
});
