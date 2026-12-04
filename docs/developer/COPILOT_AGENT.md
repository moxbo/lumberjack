# Copilot Agent Leitfaden für Lumberjack

Ziel dieses Dokuments: Eine robuste, projektpassende Arbeitsanweisung für Copilot Agents (und Menschen), um Änderungen an diesem Electron/Vite/TypeScript‑Projekt sicher, reproduzierbar und zügig umzusetzen.

Referenz: Praktische Tipps von GitHub: https://gh.io/copilot-coding-agent-tips

Für konkrete Aufgaben: [Priorisierter Copilot-Umsetzungsplan mit Codebelegen und Abnahmekriterien](../../.github/prompts/lumberjack-umsetzungsplan.prompt.md).

---

## Projektüberblick (Stack & Struktur)

- Plattform: Electron + Vite + TypeScript
- Haupt-Einstiegspunkte
  - Main: `src/main/main.ts`
  - IPC: `src/main/ipcHandlers.ts`
  - Renderer: `index.html` → `src/main/util/main.tsx` → `src/renderer/App.tsx`
  - Preload: `preload.ts`
- Lokal startet `electron .` mit `dist-main/main.cjs`. Preload und Renderer liegen unter `release/app/dist/preload/preload.js` und `release/app/dist/renderer/index.html`. Im Dev-Modus ersetzt `VITE_DEV_SERVER_URL` nur die Renderer-URL.
- Im Paket ist `release/app/` das App-Verzeichnis. Das generierte Manifest startet `dist/main/main.js`; `resolvePreloadPath` und `createWindow` finden relativ dazu `dist/preload/preload.js` und `dist/renderer/index.html`. Parser und Filterprozess liegen unter `dist/main/`.

---

## Befehle (macOS/zsh)

- Setup
  - `npm install`
- Entwicklung (Vite + Electron Dev)
  - `npm run dev`
- Produktionsnah lokal starten (ohne Dev-Server)
  - `npm start` (führt `build:prod` aus und startet Electron)
- Typecheck
  - `npx tsc -p tsconfig.json --noEmit`
- Lint
  - `npm run lint`
  - `npm run lint:fix`
- Tests
  - `npm test`
- Packaging/Builds
  - Windows (portable x64): `npm run build:portable:x64`
  - Windows (NSIS/portable): `npm run build:x64`
  - macOS (dmg/zip, no-sign): `npm run build:mac:dmg`

`npm run build` erzeugt zuerst mit `prepack:app` das Release-Manifest und die Ressourcen und ruft dann `build:prod` auf. `build:prod` führt `build:electron` und `build:renderer` je einmal aus. Für Electron-Bundles allein `npm run build:electron` verwenden (ersetzt den früheren npm-Lifecycle-Hook `prebuild`). Die zusätzlichen lokalen und paketierten Dateinamen sind Kopien desselben CJS-Bundles.

---

## Arbeitsleitplanken für Agents

- Änderungsumfang
  - Erlaubt: `src/**`, `preload.ts`, `scripts/**`, kleine Ergänzungen in `package.json` (nur wenn notwendig und begründet), `docs/**`.
  - Tabu: `dist/**`, `dist-main/**`, `release/**`, Build-Artefakte, generierte Dateien.
  - Stil/Imports beibehalten; keine großflächigen Reformatierungen.
- Public API/Verhalten
  - Öffentliche IPC-Interfaces (`src/types/ipc.ts`) nicht brechen. Bei Änderungen: Typen + Handler + Aufrufer aktualisieren und Tests ergänzen.
  - Fenster/Start-Flow, Quit-Bestätigung und Single-Instance-Lock respektieren.
- Nebenläufigkeit/Robustheit
  - Renderer-Readiness beachten (siehe `isRendererReady`, `flushPendingAppends*`).
  - Netzwerk/TCP-Owner-Window‑Routing nicht versehentlich ändern.
- Sicherheit/Compliance
  - Keine Secrets ins Repo/Logs. Keine externen Netzaufrufe ohne explizite Freigabe.
- Reproduzierbarkeit
  - Vorhandene Skripte/Lockfiles nutzen. Keine unnötigen Versionssprünge.

---

## Qualitäts-Tore (müssen grün sein)

1. Build/Typecheck

- `npx tsc -p tsconfig.json --noEmit`
- `npm run build:prod`

2. Lint

- `npm run lint` (optional `npm run lint:fix`)

3. Tests

- `npm test`

4. Smoke-Test (manuell, kurz)

- Dev: `npm run dev` – es öffnet sich ein Fenster, `index.html` lädt ohne „did-fail-load“. Keine uncaught errors im Main-Log.
- Start: `npm start` – Fenster lädt `release/app/dist/renderer/index.html`, Menü funktioniert, keine Renderer-Fehler.

Abschluss: Kurzer Delta-Report (Welche Dateien? Warum? Ergebnis) + Mapping Anforderung → Done/Deferred.

---

## Typische Edit-Punkte (Wegweiser)

- IPC hinzufügen/ändern
  - Typen: `src/types/ipc.ts`
  - Main-Handler: `src/main/ipcHandlers.ts` (Registrierung über `registerIpcHandlers` in `main.ts`)
  - Renderer-Aufrufer: üblicherweise in `src/renderer/**`
- Menü/Window-Logik
  - Menüvorlagen/Status: `buildMenu`, `updateMenu` in `src/main/main.ts`
  - Fenstererzeugung und Preload: `createWindow` in `src/main/main.ts`
- Netzwerk/Logs
  - `src/services/NetworkService.ts` (Status, TCP, HTTP)
  - Log-Routing: `sendAppend` in `src/main/main.ts`
- Einstellungen
  - `src/services/SettingsService.ts` (Laden/Speichern, Pfade, Limits)

---

## Edge Cases, die Agents beachten sollten

- Renderer noch nicht bereit → Puffer/Flush-Mechanismen (keine direkten Sends ohne Guard).
- TCP-Logs nur an das Owner-Window routen; sonst in main übernehmen (bestehendes Verhalten).
- Icon-Auflösung (Windows/macOS): Nur Pfade außerhalb von `app.asar` funktionieren zur Laufzeit verlässlich.
- macOS: Fenster-Schließen beendet die App nicht; Quit-Flow erfolgt über `before-quit` mit Bestätigung.

---

## Do/Don’t (Kurz)

- Do
  - Kleine, gezielte Diffs; nach jedem Edit: Build/Typecheck + (kurzer) Testlauf.
  - Bestehende Patterns (Logging, Guards, Services) übernehmen.
  - Annahmen kurz dokumentieren, konservative Defaults.
- Don’t
  - Dist/Release anfassen, große Rewrites, riskante Refactorings ohne Tests.
  - API-Brüche ohne umfassende Aktualisierung von Typen/Handlern und Aufrufern.

---

## Agent‑Workflow (empfohlener Ablauf)

1. Plan (2–4 Schritte), Erfolgskriterien und Scope notieren.
2. Kontext laden: `package.json`, `src/main/main.ts`, `src/main/ipcHandlers.ts`, relevante Renderer‑Dateien, `src/types/ipc.ts`, Services.
3. Umsetzung mit minimalen Diffs. Nur betroffene Dateien anfassen.
4. Validierung
   - `npx tsc -p tsconfig.json --noEmit`
   - `npm run lint`
   - `npm test`
   - `npm run start` oder `npm run dev` (Smoke)
5. Ergebnisbericht (kurz, präzise) + Next Steps (falls sinnvoll).

---

## Prompt‑Template (zum Kopieren & Anpassen)

System/Repo-Briefing

- Projekt: Electron + Vite + TypeScript. Main unter `src/main/main.ts`, Renderer unter `src/renderer/**`, Preload aus `preload.ts` → `release/app/dist/preload/preload.js`.
- Nutze nur vorhandene Skripte. Keine Netzwerkaufrufe. Keine dist/release‑Edits.

Ziel(e)

- [konkret beschreiben]

Erfolgskriterien

- Typecheck grün, Lint grün, `npm test` grün.
- App startet (`npm run start` oder `npm run dev`), `index.html` lädt ohne Fehler, Menü/IPC wie spezifiziert.

Leitplanken

- Kleine, gezielte Diffs; Stil/Imports beibehalten; keine Reformatierung großer Blöcke.
- Erlaube Änderungen in: `src/**`, `preload.ts`, `scripts/**`, `docs/**`.

Edge Cases

- Renderer-Readiness berücksichtigen, Quit‑Flow respektieren, TCP‑Owner‑Routing nicht brechen.

Kommandos

```bash
npm install
npx tsc -p tsconfig.json --noEmit
npm run lint
npm test
npm run start   # oder: npm run dev
```

Reporting (am Ende ausgeben)

- Geänderte Dateien + kurze Begründung.
- Qualitäts-Tore: Build/Typecheck, Lint, Tests, Smoke → PASS/FAIL mit kurzer Notiz.
- Mapping: Anforderung → Done/Deferred (mit Grund).

---

## Nützliche Referenzen

- Copilot Agent Tipps: https://gh.io/copilot-coding-agent-tips
- Electron: https://www.electronjs.org/docs/latest
- Vite: https://vitejs.dev/guide/
- esbuild: https://esbuild.github.io/
