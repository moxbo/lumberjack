/** Log timestamps are dates or Unix milliseconds, never the current wall clock. */
export function logTimestampMs(value: unknown): number | null {
  let ms: number;
  if (typeof value === "number") ms = value;
  else if (value instanceof Date) ms = value.getTime();
  else if (typeof value === "string") {
    // Parsers also deliver epoch milliseconds as strings. Keep ISO years (e.g. "2026") as dates.
    const text = value.trim();
    ms =
      text === "0" || /^-?\d{11,}$/.test(text)
        ? Number(text)
        : Date.parse(text);
  } else return null;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? ms : null;
}
