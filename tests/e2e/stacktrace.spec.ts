import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { expect, openLogFiles, test } from "./electron-fixtures";

test.describe("Stacktrace details", () => {
  test("skips an unavailable stack and keeps focus in the list on selection change", async ({
    electronApp,
    window,
    testUserData,
  }) => {
    const file = path.join(testUserData, "inspector.ndjson");
    fs.writeFileSync(
      file,
      [
        {
          timestamp: "2026-07-24T10:00:00Z",
          message: "with stack",
          stack_trace: "Error: boom",
        },
        { timestamp: "2026-07-24T10:00:01Z", message: "plain log" },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n"),
    );
    await openLogFiles(electronApp, [file]);
    await window.locator(".row", { hasText: "with stack" }).click();
    // An unavailable tab also states the reason in its name.
    const stack = window.getByRole("tab", { name: /^Stacktrace/ });
    await stack.click();
    await expect(window.getByRole("tabpanel")).toContainText("Error: boom");
    await window.locator(".row", { hasText: "plain log" }).click();
    await expect(stack).toBeDisabled();
    await expect(window.getByRole("tabpanel")).toContainText("plain log");
    await expect(window.locator(".list")).toBeFocused();
    const message = window.getByRole("tab", { name: /^(Nachricht|Message)$/ });
    await message.press("ArrowRight");
    const advanced = window.getByRole("tab", { name: /Erweitert|Advanced/ });
    await expect(advanced).toBeFocused();
    await window.keyboard.press("Home");
    await expect(message).toBeFocused();
    await window.keyboard.press("End");
    await expect(advanced).toBeFocused();
  });

  test("shows an offloaded stacktrace for the selected entry", async ({
    electronApp,
    window,
  }) => {
    const message = `E2E stacktrace ${Date.now()}`;
    const stackTrace = [
      "java.lang.IllegalStateException: E2E_STACKTRACE_START",
      ...Array.from(
        { length: 100 },
        (_, index) =>
          `\tat com.example.service.PaymentService.process(PaymentService.java:${index + 1})`,
      ),
      "\tat com.example.Application.main(Application.java:42) E2E_STACKTRACE_END",
    ].join("\n");
    const logPath = path.join(
      os.tmpdir(),
      `lumberjack-stacktrace-${Date.now()}.json`,
    );

    fs.writeFileSync(
      logPath,
      JSON.stringify([
        {
          timestamp: "2026-07-24T10:00:00.000Z",
          level: "ERROR",
          logger: "com.example.service.PaymentService",
          message,
          stackTrace,
        },
      ]),
    );

    try {
      await expect(window.locator("#splash-screen")).toBeHidden({
        timeout: 30000,
      });
      await electronApp.evaluate(
        async ({ dialog }, { testPath }) => {
          dialog.showOpenDialog = async () => ({
            canceled: false,
            filePaths: [testPath],
          });
        },
        { testPath: logPath },
      );

      await window.locator(".list-empty-actions .btn-primary").click();

      const row = window.locator(".row", { hasText: message });
      await expect(row).toBeVisible({ timeout: 30000 });
      await row.click();

      await window
        .getByRole("tab", { name: "Stacktrace", exact: true })
        .click();
      const displayedStackTrace = window.getByRole("tabpanel", {
        name: "Stacktrace",
      });
      await expect(displayedStackTrace).toBeVisible();
      await expect(displayedStackTrace).toContainText("E2E_STACKTRACE_START");
      await expect(displayedStackTrace).toContainText("E2E_STACKTRACE_END");
    } finally {
      fs.rmSync(logPath, { force: true });
    }
  });
});
