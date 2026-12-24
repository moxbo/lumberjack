import { createServer } from "node:http";
import { test, expect } from "./electron-fixtures";

test("an HTTP tail survives clearing the logs and never counts down from more than its interval", async ({
  window,
}) => {
  await expect(window.locator("#splash-screen")).toHaveCount(0);
  const line = (message: string, index = 0) =>
    `${JSON.stringify({
      timestamp: new Date(1_700_000_000_000 + index).toISOString(),
      level: "INFO",
      logger: "e2e.tail",
      message,
    })}\n`;
  // Enough lines that clearing hits the tail while it is still delivering.
  let content = Array.from({ length: 60_000 }, (_, index) =>
    line(`initial ${index}`, index),
  ).join("");
  const server = createServer((request, response) => {
    const body = Buffer.from(content);
    const from = Number(/^bytes=(\d+)-/.exec(request.headers.range ?? "")?.[1]);
    if (!from) {
      response.writeHead(200, { "Content-Length": body.length }).end(body);
    } else if (from >= body.length) {
      response
        .writeHead(416, { "Content-Range": `bytes */${body.length}` })
        .end();
    } else {
      response
        .writeHead(206, {
          "Content-Range": `bytes ${from}-${body.length - 1}/${body.length}`,
        })
        .end(body.subarray(from));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing HTTP test server port");
  try {
    await window.evaluate(() => {
      const seconds = new Set<number>();
      Object.assign(globalThis, { tailSeconds: seconds });
      new MutationObserver(() => {
        const label = document.querySelector("#httpTailStatus + .status");
        const value = /(\d+) s/.exec(label?.textContent ?? "")?.[1];
        if (value) seconds.add(Number(value));
      }).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
    const started = await window.evaluate(
      (url) =>
        globalThis.window.api.httpTailStart({
          url,
          intervalMs: 2000,
          emitInitial: true,
        }),
      `http://127.0.0.1:${address.port}/logfile`,
    );
    expect(started.ok).toBe(true);
    const total = window.locator("#countTotal");
    await expect(total).not.toHaveText("0");
    await window
      .getByRole("button", { name: /^(Clear Logs|Logs leeren)$/ })
      .click();
    await window.getByRole("button", { name: "OK", exact: true }).click();

    content += line("after clearing", 60_000);
    await expect
      .poll(async () => {
        const { tails } = await window.evaluate(() =>
          globalThis.window.api.httpTailList(),
        );
        return tails[0]?.offset;
      })
      .toBe(Buffer.byteLength(content));
    await expect(window.locator("#httpTailStatus")).toBeVisible();
    await window.waitForTimeout(5000);
    const seconds = await window.evaluate(() => [
      ...(globalThis as unknown as { tailSeconds: Set<number> }).tailSeconds,
    ]);
    expect(seconds).toContain(2);
    expect(Math.max(...seconds)).toBe(2);
    const entries = Number((await total.textContent())?.replace(/\D/g, ""));
    expect(entries).toBeGreaterThan(0);
    expect(entries).toBeLessThan(60_001);
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
});
