---
description: "Priorisierte, einzeln beauftragbare Verbesserungen für Lumberjack mit Codebelegen und Abnahmekriterien."
---

# Lumberjack: Umsetzungsplan für Copilot

**Arbeitsstand (07.12.2026):** **K1–K3, Q1–Q2, R1–R4, B1, M1 und UX1–UX6** sind umgesetzt. Der Zeitraum der Elasticsearch-Suche bleibt auf die Serverabfrage beschränkt. Die optionalen Rust-Versuche und Funktionen sind weiterhin offen.

**Auftrag für Copilot:** Bearbeite genau die angegebene Paket-ID. Ist keine ID angegeben, beginne mit dem ersten noch offenen Paket. Prüfe den Befund am aktuellen Stand. Schreibe bei einem Fehler zuerst den Regressionstest; sichere bei einem Refactoring zuerst das bestehende Verhalten ab. Bei jeder UI-Änderung prüfen: Ist klar, worauf eine Aktion wirkt? Ist sie nur mit gültigem Ziel ausführbar? Bleibt sie ohne Rechtsklick auffindbar und bedienbar? Pro Paket ein reviewbarer PR. Nenne zum Schluss das erreichte Abnahmekriterium und offene Grenzen. Ist das Problem bereits gelöst, belege das, statt nochmals umzubauen.

## Grundlage der Empfehlungen

Stand: `5355412`, 28.11.2026. Inventarisiert wurden alle 454 versionierten Dateien; alle 354 JS-/TS-Dateien einschließlich Tests, Skripten, Deklarationen und generiertem CJS wurden strukturell ausgewertet. Die folgenden Befunde beruhen zusätzlich auf den genannten Implementierungen, Aufrufern und Tests. Das ist keine manuelle Prüfung jeder Zeile. Lokal: TypeScript ohne Emit und `npm run lint` erfolgreich; Vitest: 1.063 bestanden, ein Test übersprungen. Electron-E2E, Docker-Integration, Plattformpakete und Performance-Board wurden für diese Bestandsaufnahme nicht ausgeführt.

**Beibehalten:** Die Liste ist bereits virtualisiert, die Suche läuft seitenweise im Worker, und große Originale werden für Detailansicht, Kopie und Export bei Bedarf geladen. Filterprofile, Bookmarks, Alerts und Streaming-Export existieren. Nicht neu bauen. Beim Umbau sind insbesondere [unveränderliche Snapshots und Import-Bestätigungen](../../src/hooks/README.md) sowie der [atomare Abschluss eines Exports](../../src/main/ExportFileService.ts#L129-L162) zu erhalten.

## Priorität 1 – Korrektheit und verlässliche Rückmeldung

### K1 · Verschiedene lange Nachrichten nicht als Duplikate verwerfen

**Befund:** [`signatureMessage`](../../src/utils/signature.ts#L11-L21) berücksichtigt oberhalb von 10.240 Zeichen nur Präfix und Länge. Im lokalen Vergleich lieferten zwei gleich lange Nachrichten mit demselben 12-KiB-Präfix, demselben Zeitstempel, Logger und Dateipfad, aber unterschiedlichem letzten Zeichen dieselbe Signatur. [`useEntryManagement`](../../src/hooks/useEntryManagement.ts#L245-L290) verwirft den zweiten Treffer bereits innerhalb der Charge. Ein längerer Hash des gleichen Präfixes löst das nicht.

**Auftrag:** Die Identität für die Deduplizierung aus dem vollständigen Nachrichteninhalt ableiten, für ausgelagerte Originale spätestens vor dem Kürzen im Main-Prozess. Einen kompakten Inhaltsfingerabdruck weiterreichen, nicht das Original zur Liste zurückholen. Die Kompatibilität der Markierungsschlüssel getrennt davon behandeln; eine zufällige `_payloadRef` ist keine Inhaltsidentität.

**Abnahme:** Beim Import bleiben beide verschiedenen Nachrichten sichtbar und vollständig exportierbar; ein echtes Duplikat derselben Quelle erscheint weiterhin nur einmal. Beide Fälle innerhalb einer Charge und über zwei Chargen testen, auch mit ausgelagertem Original. Bestehende Regeln für TCP, Elasticsearch-Dokumente und alte Markierungen bleiben durch Tests abgedeckt.

### K2 · Dateiwechsel beim Live-Tailing erkennen

**Befund:** [`WatchManager.process`](../../src/main/FileWatcher.ts#L162-L185) setzt den Offset nur zurück, wenn die Größe sinkt. Im lokalen Versuch wurde `first\n` durch eine andere Datei mit `other\nnew\n` am selben Pfad ersetzt. Der Watcher meldete `first, new, end` statt `first, other, new, end`; kein Rotationsereignis. Der [bisherige Rotationstest](../../src/main/__tests__/FileWatcher.test.ts#L184-L210) kürzt dagegen dieselbe Datei.

**Auftrag:** Dateiidentität und Kürzung unterscheiden, z. B. anhand von `dev`/`ino`, wo diese verlässlich sind. Bei einem Wechsel Offset, unvollständige Zeile und UTF-8-Decoder gemeinsam zurücksetzen. Eine bloße Änderung der `mtime` ist kein Wechsel.

**Abnahme:** Ersatz durch gleich große und größere Dateien liefert die neue erste Zeile genau einmal. Normales Anhängen, Kürzen, unvollständige UTF-8-Zeichen und Stoppen während einer ausstehenden Zustellung funktionieren weiterhin. Positive Signale abwarten statt ausschließlich feste Wartezeiten zu testen.

### K3 · Einen verbindlichen Satz von Einstellungswerten und Einheiten verwenden

**Umgesetzt:** [Main, Formular und Schema teilen sich die Vorgaben](../../src/constants/settings.ts): TCP `4445`, HTTP-Intervall `5 s`. Nur der alte Schlüssel `httpInterval` wird von Millisekunden auf Sekunden umgerechnet (mindestens eine Sekunde); ein vorhandenes `httpPollInterval` bleibt in Sekunden. [Rundlauftests](../../src/services/__tests__/SettingsService.test.ts) prüfen frische, unvollständige und migrierte Profile sowie eigene Werte beim erneuten Öffnen.

### Q1 · In PRs den kompilierten Desktop-Pfad prüfen

**Umgesetzt:** Die [reguläre CI](../../.github/workflows/ci.yml) prüft die Typen und führt nach einem `build:prod` unter Xvfb den [Desktop-Test](../../tests/e2e/refactored-data-flow.spec.ts) in einem isolierten Profil aus. Er prüft die gebaute Oberfläche samt Preload-Bridge, Import, Filter, tatsächliche Exportdateien und gespeicherte Einstellungen. Die Namen der Release-Pflichtjobs bleiben unverändert.

## Priorität 2 – Lesbarkeit an konkreten Schnittstellen verbessern

| Paket | Befund und begrenzter Auftrag | Abnahme |
| --- | --- | --- |
| **R1 · Menüvertrag (umgesetzt)** | Sender, Fenster-Warteschlange, Preload und Renderer verwenden [`MenuCommand`](../../src/types/ipc.ts#L332-L357). `open-settings` akzeptiert nur gültige Einstellungs-Tabs; der Renderer muss jeden Befehl behandeln. | Der [Desktop-Test](../../tests/e2e/refactored-data-flow.spec.ts) öffnet Hilfe und schaltet Follow über das native Menü ein und aus. Ein unbehandelter neuer Befehl scheitert beim Typecheck. Der Kanal bleibt `menu:cmd`. |
| **R2 · Dateiimport aus `App` lösen (umgesetzt)** | [`useLogImport`](../../src/hooks/useLogImport.ts) bündelt Dateidialog, Drop, Fortschritt und Abbruch. | [Lifecycle-Tests](../../src/hooks/__tests__/useLogImport.test.ts) prüfen Bestätigungen nach Persistenz bzw. Suchindex-Abschluss, verspätete Antworten und das Entfernen der Listener. |
| **R3 · Settings-IPC ausgliedern (umgesetzt)** | [`registerSettingsIpc`](../../src/main/settingsIpc.ts) registriert die drei `settings:*`-Handler mit benannten Abhängigkeiten und eigener Warteschlange. Die übrigen Handler bleiben im Main-Modul. | [IPC-Tests](../../src/main/__tests__/settingsIpc.test.ts) sichern Antwortformen, Fehler, native UI-Aktualisierungen sowie überlappende Schlüsselbund-, Logging- und Speichervorgänge ab. |
| **R4 · Filterbegriffe und -typen klären (umgesetzt)** | [Gemeinsamer Vertrag](../../src/types/filter.ts) für die Filteroptionen und Zähler; Navigationssuche und Utility-Timing bleiben getrennt. Hook und Renderer unterscheiden Eintrags-IDs von sichtbaren Positionen. | Die [Level-Matrix](../../src/workers/__tests__/filterLevelMatrix.test.ts) und [Fortschrittstests](../../src/hooks/__tests__/useFilterWorkerProgress.test.ts) decken Ergebnisse, Statistik und Abbruch ab. Die IPC- und Worker-Feldnamen sind unverändert. |
| **Q2 · Verständliche Namen für Screenreader (umgesetzt)** | Die Statusregion, Suche und Lesezeichen sind in beiden Sprachen benannt. Eine bereits geöffnete Lesezeichenliste zeigt beim Herausfiltern der letzten Markierung einen lokalisierten Leertext. | Die [A11y-Tests](../../tests/e2e/accessibility.spec.ts) prüfen deutsche und englische Namen über Rollen und öffnen bzw. schließen die Liste per Tastatur. |
| **B1 · Buildpfad entwirren (umgesetzt)** | [`build:prod`](../../package.json#L10-L20) ruft Electron- und Renderer-Build explizit auf. Der [Electron-Bundler](../../scripts/build-electron.mjs) erzeugt jede Quelle einmal und kopiert identische Bundles an ihre weiteren Zielpfade. | Lokale und paketierte Einstiegspunkte sowie die generierten Artefakte sind im [Copilot-Leitfaden](../../docs/developer/COPILOT_AGENT.md#L11-L23) dokumentiert. |

Ein weiterer kleiner, rein mechanischer PR ist sinnvoll, **wenn der Einstiegspunkt ohnehin geändert wird**: [`index.html`](../../index.html#L37-L40) startet den Renderer aus [`src/main/util/main.tsx`](../../src/main/util/main.tsx#L1-L8), einschließlich der Renderer-Styles aus `src/main/`. Einstieg und Styles unter `src/renderer/` zusammenführen, ohne dabei CSS-Regeln umzusortieren. So beschreibt der Pfad die tatsächliche Prozessgrenze; Splash-Screen und Workspace-Layout bleiben unverändert.

## Performance – erst messen, dann entscheiden

**M1 · Statistikdialog für große Ansichten (umgesetzt).** Der [Dialog](../../src/renderer/components/StatsDialog.tsx) aggregiert die [Metadaten der sichtbaren IDs](../../src/utils/analytics.ts) statt den Gesamtbestand zu kopieren. Beim chronologisch sortierten Snapshot reicht ein Durchlauf; stimmen die Zeitgrenzen an den Enden nicht, werden nur die Zeit-Buckets neu berechnet. Der geschlossene Dialog rechnet nicht. Fehlende/ungültige Zeitstempel verändern weder Spannweite noch Buckets.

**Messung:** `npm run perf:stats` ([Statistik-Szenario](../../tests/performance/stats.board.spec.ts)), vorher `1360355`, nachher M1, jeweils auf demselben macOS-arm64-Rechner mit Electron 45.5.0 im Vordergrund. Pro Ansicht drei Öffnungen und drei einzelne Live-Appends. Zeiten in ms bis zum ersten Frame mit der richtigen Anzahl (Median); bei „längster Task“ jeweils der größte beobachtete Überlapp mit einem Renderer-Long-Task (ab 50 ms, 0 = keiner). Der Append-Wert enthält auch Persistenz, Publikation und ggf. Filterung, nicht nur die Statistikrechnung.

| Ausgangsbestand / Ansicht | Öffnen vorher → nachher | Längster Task Öffnen | Live-Update vorher → nachher | Längster Task Live |
|---|---:|---:|---:|---:|
| 50.000 / alle | 21,9 → 12,0 | 0 → 0 | 74,9 → 64,4 | 0 → 0 |
| 50.000 / nur ERROR (1 von 1.000) | 9,2 → 10,9 | 0 → 0 | 97,9 → 96,1 | 0 → 0 |
| 500.000 / alle | 206,8 → 92,8 | 205,9 → 187,0 | 481,2 → 375,4 | 234,0 → 124,0 |
| 500.000 / nur ERROR (1 von 1.000) | 30,8 → 8,8 | 0 → 0 | 339,9 → 298,2 | 60,0 → 0 |

Die kleine, stark gefilterte Ansicht zeigte beim Öffnen keinen Gewinn. Die 500.000er-Vollansicht erzeugt weiterhin Long Tasks. Dies sind lokale Vergleichswerte, kein CI-Zeitlimit.

## Bedienbarkeit im Log-Arbeitsplatz

Die folgenden Pakete sind umgesetzt. Die Bedienwege sind im [Benutzerleitfaden](../../docs/user/START_HERE.md#arbeitsbereich-und-details) beschrieben.

### UX6 · Enter übernimmt die eigene Eingabe, nicht den ersten Verlaufsvorschlag

**Umgesetzt:** [Suche und Textfilter teilen eine Verlaufseingabe](../../src/renderer/components/HistoryInput.tsx). Hover wählt nichts aus; Pfeiltaste + Enter oder Klick übernimmt genau einen Vorschlag. Tippen und Einfügen verwerfen die Vormerkung. Escape schließt die offene Liste, ohne die Eingabe zu löschen. Die [vier Electron-Fälle](../../tests/e2e/history-inputs.spec.ts) prüfen Eingabewert **und** die tatsächlichen Suchtreffer bzw. gefilterten Zeilen.

### UX1 · „Stacktrace“ nur bei vorhandenem Stacktrace anwählen

**Umgesetzt:** Der [Inspektor](../../src/renderer/components/DetailPanel.tsx) deaktiviert den Tab mit sichtbarem Hinweis und überspringt ihn bei der Tastaturnavigation. Beim Wechsel zu einer Zeile ohne Stacktrace erscheint „Nachricht“, der Listenfokus bleibt erhalten. Ein ausgelagerter Stacktrace bleibt über `_hasStack` erreichbar, ohne vorab das Original zu laden ([Desktop-Test](../../tests/e2e/stacktrace.spec.ts)).

### UX2 · Eintragsaktionen auch ohne Rechtsklick erreichen

**Umgesetzt:** Rechtsklick, ⋯ neben der Auswahl und `Shift+F10`/Kontextmenütaste öffnen [dasselbe Menü](../../src/renderer/components/ContextMenu.tsx). Pfeiltasten, Home/End und Enter bedienen die Aktionen; Escape gibt den Fokus zurück. Farben sind in DE/EN benannt; das Menü bleibt im Fenster ([Desktop-Test](../../tests/e2e/entry-actions.spec.ts)).

### UX3 · Im Kontextmenü zwischen „dieser Eintrag“ und „Auswahl“ unterscheiden

**Umgesetzt:** [Eintragsaktionen](../../src/hooks/useContextMenuActions.ts) erhalten die Mehrfachauswahl beim Rechtsklick auf ein Mitglied und benennen ihre Größe. Logger- und Threadfilter stehen nur für einen belegten Einzelwert bereit. Entfernen ist nur bei einer Markierung aktiv, auch importierte Farben lassen sich entfernen. Eine unklare Trace-ID wird erst auf Wunsch geprüft; „Weitere Farbe…“ bündelt die seltenen Farboptionen. Der Export bleibt eine Aktion der gesamten sichtbaren Ansicht.

### UX4 · Bei null Filtertreffern gezielt ein Kriterium lockern

**Umgesetzt:** „Filter bearbeiten“ führt von der leeren Trefferliste zu den [einzeln benannten Filterchips](../../src/renderer/components/ActiveFilterChips.tsx). Nur der ausdrücklich benannte Gesamtreset verwirft auch die Suche. Der [Desktop-Test](../../tests/e2e/empty-filter-recovery.spec.ts) entfernt einen falschen Logger, behält Mindestlevel und Suchtext und unterscheidet eine erfolglose Treffer-Navigation von einer leeren Liste.

### UX5 · Mindestlevel in Filterleiste und Befehlspalette gleich benennen

**Umgesetzt:** Die [Befehlspalette](../../src/hooks/useCommands.tsx) benennt INFO, WARN und ERROR als Schwellen. „Ab WARN anzeigen“ bzw. „Show WARN and above“ lässt WARN, ERROR und FATAL sichtbar, ohne die Filterlogik zu ändern ([DE/EN-Desktop-Test](../../tests/e2e/log-level-filter.spec.ts)).

## Architekturentscheidung: Rust

Im geprüften Stand gibt es weder ein Cargo-Projekt noch Rust-Produktivcode. Der [Rust/WASM-Parser in der Dokumentation](../../docs/developer/V8_SNAPSHOT_CONFIG.md#L320-L334) ist eine Idee, kein begonnener Port. Die Wahl hängt vom Ziel ab: Ein Rust-Parser kann Rechenarbeit beschleunigen, entfernt aber Chromium nicht aus dem Installer. Ein Wechsel zu Tauri kann dagegen die mitgelieferte Laufzeit verkleinern, beschleunigt aber nicht automatisch die Suche.

**Bleibt für RS1 und RS3 in TypeScript:** Preact-Oberfläche und `App.tsx`, IPC-Steuerung, Einstellungen, Auto-Update sowie TCP-/HTTP-Verbindungsverwaltung. Hier sind kleinere Module mit klarer Zuständigkeit sinnvoller als ein Sprachwechsel.

### RS1 · Große Logdateien einlesen und normalisieren (erster Rust-Kandidat)

**Erster Copilot-Auftrag:** Dieselbe große JSON-Array-Datei mit TypeScript-Streaming aus F3 und einem Rust-Streaming-Prototyp importieren. Beide erkennen vollständige Datensätze, normalisieren wie [`toEntry`](../../src/main/parsers.ts#L146) Zeitstempel, Level und MDC und liefern begrenzte Chargen an denselben bestehenden Importpfad. [NDJSON streamt bereits](../../src/main/parsers.ts#L427-L492) und dient als Kontrollfall. Der [heutige Array-Parser](../../src/main/parsers.ts#L525-L549) liest das ganze Dokument: Ein Vergleich nur mit ihm würde den Vorteil von Streaming fälschlich Rust zuschreiben. ZIP bleibt ein separater Folgefall.

**Abnahme und Entscheidung:** Im gebauten Electron die Zeit bis zur ersten sichtbaren Zeile, die Zeit bis zum vollständig durchsuchbaren Import und den Spitzen-RAM aller beteiligten Prozesse vergleichen. Parserzeit, Datenkopien, IPC und IndexedDB getrennt erfassen. Dieselben [Parser-Testfälle](../../src/main/__tests__/streamParsers.test.ts) für Unicode an Chunkgrenzen, fehlerhafte Eingaben, große Originale, Reihenfolge und Abbruch verwenden. Ein bereits teilweise bestätigter Import darf nicht automatisch neu starten. Vorher das Erfolgskriterium festlegen (z. B. 20 % kürzere Gesamtzeit im Median). Rust nur bei identischem Verhalten und reproduzierbarem Vorteil auf Windows x64 und macOS arm64 übernehmen; sonst bleibt die TypeScript-Variante.

**Inhaltsfingerabdruck (K1):** Den Fehler bei langen Nachrichten sofort und unabhängig von Rust beheben. Nur wenn RS1 übernommen wird, den Fingerabdruck beim Einlesen der vollständigen Nachricht vor dem Kürzen mitberechnen. Kein eigenes Rust-Paket nur fürs Hashing; Rust und TypeScript müssen für dieselbe Nachricht denselben Schlüssel liefern, ohne alte Markierungen zu verlieren.

### RS3 · Literale auf einer Nachrichtenseite suchen (zweiter Rust-Kandidat)

**Auftrag:** Nur [`findMessageTerm`](../../src/store/paged/messageSearchIndex.ts#L180) und den Scan in [`MessagePageQuery.match`](../../src/workers/messageSearch.ts#L72) als Rust/WASM im **bestehenden Such-Worker** erproben. Pro Aufruf eine Seite mit bis zu 2.000 Nachrichten samt Zeilengrenzen übergeben und eine kompakte Treffermaske zurückliefern – kein Sprachwechsel pro Eintrag. Filtergrammatik, JavaScript-Regex-Modus, vorhandener Treffer-Cache und Rückfall auf den Projektionsscan bleiben unverändert.

**Abnahme und Entscheidung:** Identische Treffer und Reihenfolge wie in TypeScript, auch bei leeren Nachrichten und Unicode mit UTF-16-Offsets. Ein Suchbegriff, der erst durch das Aneinanderhängen zweier Nachrichten entsteht, darf keinen Treffer liefern. Dafür die [bestehenden Suchtests](../../src/workers/__tests__/messageSearch.test.ts) verwenden. Mit dem [Performance-Board](../../tests/performance/scenario.ts#L1-L6) Erstsuchen, Suchen ohne Treffer und Wiederholungen mit warmem Cache vergleichen: Zeit bis zum ersten sichtbaren Ergebnis, bis zur vollständigen Liste und längster UI-Task. Ein schnellerer isolierter Scan rechtfertigt keinen Port, wenn nach den Kopierkosten in der App kein Vorteil bleibt.

### RS2 · Soll Electron als Desktop-Laufzeit entfallen?

Unabhängig von RS1 und RS3, nur wenn Installationsgröße, Kaltstart oder Leerlauf-RAM das eigentliche Ziel sind. Einen Tauri-Prototyp mit **derselben Preact-Oberfläche** bauen: Datei öffnen → importieren → suchen → exportieren. Installierte Größe, Kaltstart bis zur bedienbaren Liste und Speicherbedarf aller App-Prozesse auf denselben Geräten gegen Electron messen. Ein vollständiger Rust-UI-Neubau wäre nochmals ein anderes Projekt und ist für diesen Vergleich nicht nötig.

**Entscheidung:** Neben den Messwerten die offenen Unterschiede benennen: Verhalten der System-WebViews, Preload/IPC-Ersatz, Mehrfensterbetrieb, TCP/HTTP-Tails, Übernahme von Einstellungen und Zugangsdaten, Windows-Portable/NSIS und Updates. Erst bei erfülltem Produktziel und tragfähigem Upgrade-/Rückweg die Migration freigeben; anschließend Funktion für Funktion übertragen. Electron bleibt bis dahin auslieferbar.

## Priorität 3 – optionale Funktionen

| Paket | Nutzen und vorhandener Ansatz | Abnahme |
| --- | --- | --- |
| **F1 · Laufenden Export anzeigen und abbrechen** | [`exportCurrentView`](../../src/utils/exportCurrentView.ts#L18-L36) akzeptiert bereits ein `AbortSignal`; der [Aufrufer](../../src/renderer/App.tsx#L2219-L2257) reicht keines durch. Bestätigte Bytes anzeigen und bis zum finalen Commit „Abbrechen“ anbieten. Kein zweites Exportprotokoll bauen. | Abbruch während eines ausstehenden Schreibvorgangs: bestehende Zieldatei unverändert, keine `.part`-Datei, kein Erfolgstoast und keine Fehlermeldung für einen gewollten Abbruch. Alle sechs Formate nutzen denselben Pfad. |
| **F2 · Nach Service filtern** | [`FilterState`](../../src/hooks/useFilterState.ts#L7-L22), [Profile](../../src/store/filterProfiles.ts#L27-L40) und [Projektionen](../../src/store/paged/types.ts#L152-L166) führen `service`; der [Standardfilter](../../src/workers/filterWorker.ts#L504-L517) wertet ihn nicht aus. Nach R4 den Service beim Parsen normalisieren und als Feld mit sichtbarem Filterchip anbieten. | Zwei Services bei gleichem Logger lassen sich trennen; Einträge ohne Service bleiben bei leerem Filter sichtbar. Gespeichertes Profil liefert nach erneutem Laden dasselbe Ergebnis in Worker und Fallback; alte Profile ohne Feld bleiben unverändert. |
| **F3 · Große JSON-Arrays schrittweise importieren** | [Die Strategie](../../src/main/parsers.ts#L398-L424) streamt bereits zeilenorientierte Dateien, **nicht** JSON-Arrays oder ZIPs. [JSON-Arrays](../../src/main/parsers.ts#L525-L549) werden komplett geparst, bevor die IPC-Chargen etwas daran ändern können. Zuerst nur Arrays bearbeiten; ZIP ist ein eigenes Format und kein Nebenprodukt dieses Tickets. | Mehrzeilige Objekte, Strings mit Klammern/Escapes und Unicode liefern dieselbe Reihenfolge und denselben Inhalt wie bisher. Erste Charge vor Dateiende, Abbruch schließt den Reader, Fehler hinter bereits gelieferten Chargen werden sichtbar. Spitzen-RSS und Zeit bis zur ersten sichtbaren Zeile mit demselben großen Import vergleichen. |

Für die TypeScript-/Electron-Pakete reichen die vorhandenen Werkzeuge: betroffene Vitest-Suites gezielt ausführen, `npm run lint` und `tsc -p tsconfig.json --noEmit` nutzen. Bei Änderungen über die Main-/Preload-/Renderer-Grenze zusätzlich den **gebauten** Electron-Pfad testen. Ein Refactoring ist abgeschlossen, wenn die Zuständigkeit klarer und das beobachtbare Verhalten belegt ist – nicht allein, weil eine Datei kürzer wurde.
