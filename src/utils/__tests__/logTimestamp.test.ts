import { expect, it } from "vitest";
import { logTimestampMs } from "../logTimestamp";

it("reads comma-separated milliseconds like dotted ones", () => {
  for (const time of ["2026-01-01 10:00:00.123", "2026-01-01T10:00:00.123Z"])
    expect(logTimestampMs(time.replace(".", ","))).toBe(Date.parse(time));
  expect(logTimestampMs("first, second")).toBeNull();
});
