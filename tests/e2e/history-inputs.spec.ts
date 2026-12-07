import { expect, test } from "./electron-fixtures";

test.beforeEach(async ({ electronApp, window }) => {
  await expect(window.locator("#splash-screen")).toHaveCount(0);
  await expect(window.locator("#searchText")).toBeVisible();
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.webContents.send(
      "logs:append",
      [
        ["jobs.database", "worker-db", "timeout database"],
        ["jobs.queue", "worker-queue", "timeout queue"],
        ["system", "main", "ready"],
      ].map(([logger, thread, message], i) => ({
        timestamp: new Date(1_700_000_000_000 + i).toISOString(),
        level: "INFO",
        source: "tcp:history-inputs",
        logger,
        thread,
        message,
      })),
    );
  });
  await expect(window.locator("#countTotal")).toHaveText("3");
});

for (const [id, history, broad, suffix] of [
  ["searchText", "timeout database", "timeout", " queue"],
  ["filterLogger", "jobs.database", "jobs.", "queue"],
  ["filterThread", "worker-db", "worker-", "queue"],
  ["filterMessage", "timeout database", "timeout", " queue"],
] as const) {
  test(`${id}: Enter uses the draft unless an arrow chose a suggestion`, async ({
    window: page,
  }) => {
    const input = page.locator(`#${id}`);
    const list = page.locator(".autocomplete-dropdown").getByRole("listbox");
    const option = (name: string) =>
      list.getByRole("option", { name, exact: true });
    const search = id === "searchText";
    const matches = page.locator("#btnPrevMatch + span");
    const resultCount = (n: number) =>
      search
        ? expect(matches).toHaveText(new RegExp(`/${n}$`))
        : expect(page.locator("#countFiltered")).toHaveText(String(n));
    if (!search && !(await input.isVisible()))
      await page.locator(".filter-toggle-btn").click();

    await input.fill(history);
    await expect(list).toHaveCount(0);
    await input.press("Enter");
    await resultCount(1);
    await input.fill("");
    if (search) await expect(matches).toHaveText("");
    else {
      await input.press("Enter");
      await resultCount(3);
    }

    // Applying a choice must not also record the draft through a second handler.
    await input.fill("unsubmitted draft");
    await expect(list).toBeVisible();
    await expect(input).toHaveRole("combobox");
    await expect(input).not.toHaveAttribute("list");
    await expect(input).toHaveAttribute(
      "aria-controls",
      (await list.getAttribute("id"))!,
    );
    await input.press("ArrowDown");
    await expect(input).toHaveAttribute(
      "aria-activedescendant",
      (await option(history).getAttribute("id"))!,
    );
    await expect(option(history)).toHaveAttribute("aria-selected", "true");
    await input.press("Enter");
    await expect(input).toHaveValue(history);
    await resultCount(1);
    await expect(input).toBeFocused();
    await expect(list).toHaveCount(0);

    await input.fill(broad);
    await expect(list.getByRole("option")).toHaveCount(1);
    await option(history).hover();
    await expect(option(history)).toHaveAttribute("aria-selected", "false");
    await expect(input).not.toHaveAttribute("aria-activedescendant");
    await resultCount(1); // typing did not apply the broader query
    await page.keyboard.press("Enter");
    await expect(input).toHaveValue(broad);
    await resultCount(2);
    if (!search)
      await expect(page.locator(".row .col.msg")).toHaveText([
        "timeout database",
        "timeout queue",
      ]);

    await input.fill("click draft");
    await option(broad).click();
    await expect(input).toHaveValue(broad);
    await expect(input).toBeFocused();
    await expect(list).toHaveCount(0);
    if (search) {
      await expect(matches).toHaveText("1/2");
      await input.press("Enter");
      await expect(matches).toHaveText("2/2");
      await expect(page.locator(".row.sel .col.msg")).toHaveText(
        "timeout queue",
      );
    }

    await input.click({ position: { x: 8, y: 8 } });
    await option(history).click();
    await expect(input).toHaveValue(history);
    await resultCount(1);
    await input.fill(broad);
    await input.press("ArrowDown");
    await expect(option(history)).toHaveAttribute("aria-selected", "true");
    if (id === "filterMessage") {
      // Deliver a paste edit without modifying the user's system clipboard.
      await input.evaluate((element: HTMLInputElement, text) => {
        element.setRangeText(
          text,
          element.selectionStart!,
          element.selectionEnd!,
          "end",
        );
        element.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            inputType: "insertFromPaste",
            data: text,
          }),
        );
      }, suffix);
    } else {
      await input.pressSequentially(suffix);
    }
    await expect(option(history)).toHaveAttribute("aria-selected", "false");
    await input.press("Enter");
    await expect(input).toHaveValue(broad + suffix);
    await resultCount(1);
    await expect(
      page.locator(search ? ".row.sel .col.msg" : ".row .col.msg"),
    ).toHaveText("timeout queue");

    await input.fill("keep this draft");
    await input.press("ArrowDown");
    await input.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(input).toHaveValue("keep this draft");
    await expect(input).toBeFocused();
    await resultCount(1);
    await input.click({ position: { x: 8, y: 8 } });
    await expect(list).toBeVisible();
    await expect(input).not.toHaveAttribute("aria-activedescendant");
    await input.press("Tab");
    await expect(list).toHaveCount(0);
    await input.focus();
    await expect(list).toBeVisible();
    // This outside button prevents mousedown focus changes; blur alone isn't enough.
    await page.locator(".search-syntax-help-btn").click();
    await expect(list).toHaveCount(0);
    await expect(input).toBeFocused();
    await resultCount(1);

    if (search) {
      await page.locator(".search-clear").click();
      await expect(input).toHaveValue("");
      await expect(matches).toHaveText(""); // immediate; no Enter
    }
  });
}
