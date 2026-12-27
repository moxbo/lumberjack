# Architecture

Lumberjack is an Electron app written in TypeScript, with Preact for the interface. Vite builds the renderer; esbuild bundles everything else.

## Processes

| Process | Entry point | Responsibility |
| --- | --- | --- |
| Main | `src/main/main.ts` | Windows, menus, files, network sources, settings and updates |
| Preload | `preload.ts` | Typed bridge between main and renderer |
| Renderer | `index.html` → `src/main/util/main.tsx` → `src/renderer/App.tsx` | Interface, log storage and search |
| Filter worker | `src/workers/filterWorker.ts` | Filtering and search inside the renderer process |
| Filter process | `src/main/filterProcess.ts` | Fallback for filtering when the worker is unavailable |

The renderer runs sandboxed, with context isolation and without Node.js access. All access to the system goes through the IPC interface in `src/types/ipc.ts`.

## How log entries flow

1. A source delivers raw data. Files are read by `src/main/parsers.ts`, TCP and HTTP by `src/services/NetworkService.ts`, HTTP tails by `src/main/HttpTailManager.ts` and local tails by `src/main/FileWatcher.ts`.
2. The main process turns the data into entries. It moves large originals to compressed temporary files (`src/main/EntryPayloadStore.ts`) and keeps a preview.
3. Entries reach the renderer in batches. The source waits until the renderer has stored each batch, so a slow window slows the source down instead of losing data.
4. The renderer stores entries in IndexedDB (`src/store/paged/`). Only lightweight metadata stays in memory; full entries are loaded for visible rows.
5. The filter worker reads the stored pages and publishes matches step by step. The list renders visible rows only.

The [renderer hooks guide](../../src/hooks/README.md) describes the rules for steps 3 to 5. Read it before changing storage, search or live intake.

## Limits

| What | Limit | Defined in |
| --- | --- | --- |
| Live entries per window | 500,000, configurable | `src/utils/liveIngestionLimit.ts` |
| TCP connections | 16 | `src/services/NetworkService.ts` |
| HTTP pollers | 4 | `src/services/NetworkService.ts` |
| Single HTTP line or array element | 16 MiB | `src/services/NetworkService.ts` |
| HTTP wait for a response or more data | 30 seconds | `src/services/NetworkService.ts` |
| File tails and HTTP tails | 16 each | `src/main/FileWatcher.ts`, `src/main/HttpTailManager.ts` |
| Memory limit | 512 to 8192 MB, default 4096 MB | `src/main/util/settingsLoader.ts` |

## Several windows and instances

Windows in one process share the settings and the TCP server, but each has its own logs and live limit. Additional app instances share the settings folder and use separate browser storage and log files. Before an update, `src/main/util/instanceCoordinator.ts` asks the other instances to quit.

## Build output

`npm run build:prod` creates two layouts from the same source:

- **Local:** `electron .` starts `dist-main/main.cjs`.
- **Packaged:** `release/app/` is the app folder and starts `dist/main/main.js`.

Both use the preload script and renderer under `release/app/dist/`. `scripts/build-electron.mjs` compiles each Electron entry once and copies it where needed. The folders `dist-main/` and `release/` are generated; do not edit them.

## Updates and installer

"Install & Restart" in `src/services/AutoUpdaterService.ts` closes the other instances, starts the downloaded setup and quits without the usual confirmation. The setup then shows only its progress page and restarts the app. The pages, texts and update behavior are in `assets/installer.nsh`; electron-builder supplies the rest. Its texts exist only in the languages listed under `build.nsis.installerLanguages`, because NSIS treats a missing translation as an error.

`npm run installer:art` creates the images for the Windows setup and the macOS DMG in `assets/` from the app icon. If you change the DMG window size or icon positions in `package.json`, adjust `scripts/make-installer-art.ts` as well.

## App icon

`npm run icon:generate` creates `assets/icon.ico` and, on macOS, `assets/icon.icns` from `images/lumberjack_v4_dark_1024.png`. The packaged app loads its window icon from `images/`, so copy the new files there as well. On Windows, the taskbar also needs the AppUserModelId `de.moxbo.lumberjack`, which `src/main/main.ts` sets at startup. Set `LJ_DEBUG_ICON=1` to log how the icon path is resolved.

## Environment variables

| Variable | Effect |
| --- | --- |
| `LUMBERJACK_DISABLE_GPU=1` | Turns off hardware acceleration |
| `LUMBERJACK_DISABLE_V8_OPTS=1` | Ignores the configured memory limit |
| `LJ_DIAG=1` | Enables detailed diagnostics in packaged builds |
| `LJ_DEBUG_RENDERER=1` | Opens the developer tools in packaged builds |
| `LJ_DEBUG_ICON=1` | Logs icon resolution |

## Why Vite and Preact

In November 2025 we considered moving to [electron-react-boilerplate](https://github.com/electron-react-boilerplate/electron-react-boilerplate) and decided against it. Its webpack and React setup would have meant a rewrite without solving a concrete problem. Vite and esbuild keep the build small, and Preact covers what the interface needs. Individual ideas from other templates can still be adopted when they help.
