import { defineConfig } from "@playwright/test";
import { resolve } from "node:path";
import { repetitions } from "./scenario";

const statsBoard = process.env.STATS_BOARD === "1";
// Deliberately outside the default E2E suite; there is no production instrumentation.
export default defineConfig({
  testDir: ".",
  testMatch: statsBoard ? "stats.board.spec.ts" : "filter.board.spec.ts",
  workers: 1,
  repeatEach: statsBoard ? 1 : repetitions,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 90_000 },
  reporter: "list",
  outputDir: resolve(
    statsBoard ? "performance-board/stats" : "performance-board/runs",
  ),
  use: { trace: "off", video: "off", screenshot: "off" },
});
