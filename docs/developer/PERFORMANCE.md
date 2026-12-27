# Performance

This page lists the available measurements and explains how to read them. Compare results only when they come from the same machine under similar load.

| Question | Command |
| --- | --- |
| How fast is a list filter in the real app? | `npm run perf:board` |
| How fast does the statistics dialog open and update? | `npm run perf:stats` |
| Does filtering block the interface? | `npm run test:filter-latency` |
| How does search behave with millions of entries or a real file? | See [large datasets](#large-datasets) |
| How fast are filters on my own logs? | [Live filter measurements](#live-filter-measurements) in the app |

## Filter performance board

**Local:** With Node 22.22.1+ and a desktop display, run `npm ci` and `npm run perf:board` from the repository root. It builds Lumberjack, starts Electron with temporary profiles and prints a Markdown table. On headless Linux use `xvfb-run -a npm run perf:board`. Find the table in `performance-board/report.md` and the raw measurements in `performance-board/results.json`. The normal app, unit tests and E2E suite do not run the board.

**GitHub:** In **Actions → Filter performance board → Run workflow**, select a branch. For a pull request targeting `main`, add the `perf-board` label (create it once if necessary); subsequent pushes run the board while the label is present. Maintainers can start it for contributors without Actions write access. The workflow builds both revisions and measures them in sequence on the same runner with the same benchmark. The job summary compares the medians against `main`; the `filter-performance-board` artifact contains both sets of raw samples. A timing regression alone never fails the job; an incorrect result or an incomplete measurement does.

**What is measured:** Each of three fresh Electron sessions imports the same 50,000 synthetic NDJSON entries. After import, the test applies a message filter, switches to a query without matches and repeats the first query. “First” means first search after import, not cold OS disk caches. Times start at Enter in the renderer:

| Metric | End point |
| --- | --- |
| First visible result | First animation frame with matching message text in the visible list area (not an overscan row or worker reply), or the visible no-match message. |
| Complete list | A result is visible, the expected final count is displayed and filter progress is gone. Virtualized off-screen rows do not need to render. |
| Longest UI task | Longest overlap with a Chromium renderer Long Task during that interval. Tasks shorter than 50 ms are not reported; zero is not a guarantee of perfectly smooth scrolling. |

For a local comparison, save the baseline `results.json` under another name, then set `PERF_BOARD_BASELINE` to that path for the candidate run. Compare on the same machine under similar load, keep the Electron window visible, and use the same fixture and board version. For an already-built checkout, `npm run perf:board:measure` skips the build; `PERF_BOARD_APP_ROOT` can point it at a separately installed and built checkout to measure both revisions with the same harness.

## Live filter measurements

**Settings → Advanced → Measure filter performance → Save** starts local recording for real list filters. Open the same panel after filtering for the latest run, medians and JSON export. Only the setting persists. Each window keeps its last 100 completed runs in memory; export before disabling recording, reloading or closing the window. No data is uploaded.

The version 1 JSON file contains `unit: "ms"` and `samples` in submission order. `trigger` distinguishes a changed filter or dataset (`new-view`) from recalculating the same view, for example after an append (`refresh`). `inputCount` and `resultCount` are the submitted list size and final number of matches. There are no log entries, filter values, paths or wall-clock timestamps.

| Field | Interpretation |
| --- | --- |
| `firstVisibleMs` | From filter submission to the first observed animation frame with a hydrated result or final no-match title inside the visible list. Off-screen and placeholder rows do not count. `null` if not observed within the probe window (up to one second after a publication). |
| `finalListMs` | From the same submission to the DOM commit displaying the final count. It can precede the first visible frame; it does not include typing, debounce or hydration of off-screen rows. |
| `longestTaskMs` | Longest overlap of a Chromium renderer task of at least 50 ms with the interval ending at the final commit. `0` means none observed, `null` means the API was unavailable. |

Medians exclude unavailable values. Canceled, failed and background runs are omitted, as are submissions with a navigation search (the highlighted match need not be in the viewport). Unlike the synthetic benchmark, live results depend on the actual data, viewport and machine and do not measure time from the Enter key.

## Statistics benchmark

`npm run perf:stats` builds the app and measures the statistics dialog with 50,000 and 500,000 entries, both unfiltered and filtered to ERROR. For each view it opens the dialog three times and appends three single live entries.

The clock stops at the first frame that shows the correct number of entries. The append time therefore includes storage, publication and filtering, not just the statistics calculation.

## Large datasets

Build the app first with `npm run build:prod`.

- **Synthetic messages:** `SEARCH_BENCH_ROWS=1000000 npx playwright test tests/e2e/search-performance.spec.ts`
- **Your own NDJSON file:** `FILTER_BENCH_FILE=/absolute/path/logs.ndjson npx playwright test tests/e2e/message-filter-performance.spec.ts --trace=off`

The [renderer hooks guide](../../src/hooks/README.md#progressive-search) explains the search index, the options of these tests and how to compare index variants.

## Startup

The app log contains the time until the window is ready:

```text
[PERF] Window ready-to-show: <time>ms
```

Above 3 seconds, Lumberjack adds a warning. If the window is still not ready after 1.5 seconds on Windows or 3 seconds elsewhere, the app shows it anyway. The renderer logs its own steps to the developer console as `[RENDERER-PERF]`.

To find a slow start:

1. Compare the first launch with a second one. Antivirus scans and cold disk caches mostly affect the first.
2. On Windows, compare the installed app with the portable version. The portable EXE unpacks about 330 MB on every start, without showing anything meanwhile. The installed app and the ZIP skip this step.
3. Check whether the settings folder is on a network drive or in a synced folder.

The splash screen stays until the renderer has the settings. `useSettings` therefore requests them in a layout effect; a normal effect would wait for the first paint and add about 100 ms.

Keep startup fast by loading modules on demand if the first window does not need them. `adm-zip`, the parsers and the larger dialogs already work this way. On Windows, Lumberjack also enables V8 code caching. It does not use a custom V8 snapshot.
