# Leitfaden für Copilot

Diese Seite richtet sich an Coding-Agents, die an Lumberjack arbeiten. Sie ergänzt [CONTRIBUTING.md](../../CONTRIBUTING.md) und die [Architekturübersicht](ARCHITECTURE.md). Offene Aufgaben stehen im [Umsetzungsplan](../../.github/prompts/lumberjack-umsetzungsplan.prompt.md).

## Vor der Änderung

- Lies die betroffenen Dateien und ihre Tests. Bei Datenhaltung, Suche oder Live-Aufnahme gehört das [README der Hooks](../../src/hooks/README.md) dazu.
- Halte die Änderung klein. Formatiere keine unbeteiligten Dateien um.
- Bearbeite keine generierten Dateien: `dist-main/`, `release/`, `src/main/parsers.cjs`, `src/utils/settings.cjs` und `CHANGELOG.md`.

## Wo was hingehört

| Thema | Datei |
| --- | --- |
| IPC-Typen | `src/types/ipc.ts` |
| IPC-Handler | `src/main/ipcHandlers.ts`, für Einstellungen `src/main/settingsIpc.ts` |
| Bridge zum Renderer | `preload.ts` |
| Menü und Fenster | `src/main/main.ts` |
| TCP und HTTP | `src/services/NetworkService.ts` |
| Einstellungen | `src/services/SettingsService.ts`, Vorgaben in `src/constants/settings.ts` |
| Oberfläche | `src/renderer/` und `src/hooks/` |
| Übersetzungen | `src/locales/de.json` und `src/locales/en.json` |

Ändert sich ein IPC-Vertrag, passe Typen, Handler, Preload und alle Aufrufer gemeinsam an.

## Worauf du achten musst

- **Renderer noch nicht bereit:** Schicke Einträge nur über die vorhandenen Warteschlangen, nie direkt an ein Fenster.
- **Bestätigungen:** Eine Quelle darf erst weiterlesen, wenn der Renderer die Einträge gespeichert hat. Wiederhole fehlgeschlagene Pakete nicht automatisch.
- **Zuständiges Fenster:** Live-Logs gehören dem Fenster, das die Quelle gestartet hat.
- **Beenden:** Unter macOS läuft die App nach dem Schließen des Fensters weiter. Die Rückfrage beim Beenden muss erhalten bleiben.
- **Texte:** Neue Oberflächentexte brauchen eine deutsche und eine englische Fassung.
- **Geheimnisse:** Zugangsdaten dürfen weder ins Repository noch ins Log.

## Vor dem Abschluss

```bash
npx tsc -p tsconfig.json --noEmit
npm run lint
npm test
```

Berührt die Änderung Main, Preload und Renderer, teste zusätzlich die gebaute App:

```bash
npm run build
npx --no-install playwright test tests/e2e/refactored-data-flow.spec.ts
```

Nenne am Ende die geänderten Dateien, die Ergebnisse der Prüfungen und alles, was offen geblieben ist.
