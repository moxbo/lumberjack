---
description: "Priorisierte, einzeln beauftragbare Verbesserungen für Lumberjack mit Codebelegen und Abnahmekriterien."
---

# Lumberjack: Umsetzungsplan für Copilot

**Arbeitsstand (04.12.2026):** **K1** und **K2** sind umgesetzt: Deduplizierung berücksichtigt den vollständigen Nachrichtentext; der Datei-Watcher erkennt ersetzte Dateien anhand ihrer Identität. Die ursprünglichen Befunde stehen unten zum Vergleich. Als Nächstes **K3** (Einstellungswerte) und **Q1** (CI) unabhängig bearbeiten. [Rust](#architekturentscheidung-rust) zuerst für große Dateiimporte (RS1), danach für die seitenweise Nachrichtensuche (RS3) prüfen. Beides geht ohne Wechsel von Electron zu Tauri.

**Auftrag für Copilot:** Bearbeite genau die angegebene Paket-ID, beispielsweise „Setze K3 um“. Ist keine ID angegeben, beginne mit dem ersten noch offenen Paket. Prüfe den Befund am aktuellen Stand. Schreibe bei einem Fehler zuerst den Regressionstest; sichere bei einem Refactoring zuerst das bestehende Verhalten ab. Pro Paket ein reviewbarer PR. Nenne zum Schluss das erreichte Abnahmekriterium und offene Grenzen. Ist das Problem bereits gelöst, belege das, statt nochmals umzubauen.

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

**Befund:** Der [Main-Service](../../src/services/SettingsService.ts#L20-L60) startet mit TCP-Port `4445` und HTTP-Pollintervall `5` Sekunden. Das [Formular](../../src/utils/settingsForm.ts#L19-L30) setzt bei fehlenden Werten **beides auf `5000`**; der [Formulartest](../../src/utils/__tests__/settingsForm.test.ts#L5-L19) schreibt das sogar fest. Daneben existiert ein [Settings-Schema](../../src/utils/settings.ts#L21-L55) mit anderen Namen und Grenzen. Das betrifft insbesondere leere oder unvollständige Einstellungen, nicht jede bestehende Installation.

**Auftrag:** Die produktiven Defaults in ein prozessunabhängiges Modul ziehen. Formular, Main und tatsächlich verwendete Schema-/Migrationspfade daraus ableiten. Im Code Sekunden und Millisekunden benennen (`intervalSec`/`intervalMs`) und nur an der Transportgrenze umrechnen. Gültige gespeicherte Werte nicht überschreiben.

**Abnahme:** Frisches Profil, fehlendes einzelnes Feld und Laden → Speichern ohne Änderung ergeben im Main und im Formular dieselben Werte (`4445`, `5 s`). Ein explizit gespeichertes Intervall und ein benutzerdefinierter Port überstehen den Rundlauf unverändert.

### Q1 · In PRs den kompilierten Desktop-Pfad prüfen

**Befund:** Die [reguläre CI](../../.github/workflows/ci.yml#L21-L73) prüft Format, ESLint, Vitest auf drei Betriebssystemen und den Build. Ein expliziter Typecheck und ein normaler Electron-E2E-Lauf fehlen dort. [`test:e2e`](../../package.json#L21-L34) baut nur `prebuild`, nicht den Renderer; vorhandene lokale Artefakte können diesen Unterschied verdecken.

**Auftrag und Abnahme:** `tsc -p tsconfig.json --noEmit` in die bestehende CI aufnehmen. Nach **einem** vollständigen `build:prod` einen kleinen Playwright-Test ausführen, der tatsächlich importiert, filtert und die exportierte Datei prüft – [dieser Test existiert bereits](../../tests/e2e/refactored-data-flow.spec.ts). Auf Linux unter Xvfb und mit der vorhandenen isolierten Electron-Fixture laufen lassen. Der Lauf muss aus einem frischen Checkout ohne `dist*` gelingen und bei kaputtem Preload fehlschlagen. Docker-Integration und Performance-Board bleiben getrennt. Bei neuen Pflichtjobs die [Namensliste der Release-Prüfung](../../scripts/release-checks.mjs#L17-L30) mitpflegen.

## Priorität 2 – Lesbarkeit an konkreten Schnittstellen verbessern

| Paket | Befund und begrenzter Auftrag | Abnahme |
| --- | --- | --- |
| **R1 · Menüvertrag** | [`MenuCommand`](../../src/types/ipc.ts#L332-L344) kennt `show-help` und `toggle-follow` nicht. [Main](../../src/main/main.ts#L1005-L1029) akzeptiert beliebige Strings; der [Renderer](../../src/renderer/App.tsx#L1838-L1951) umgeht den Typ mit `as any`. Sender, Warteschlange, Preload und Empfänger an dieselbe Union binden; den `switch` vollständig typisieren. | Hilfe und Follow über das native Menü testen. Ein neu hinzugefügter, aber nicht behandelter Befehl fällt beim Typecheck auf. Keine Umbenennung bestehender IPC-Nachrichten. |
| **R2 · Dateiimport aus `App` lösen** | [`App`](../../src/renderer/App.tsx#L180) umfasst als einzelne Funktion 3.205 Zeilen. Zuerst **nur** den [Import-Lebenszyklus](../../src/renderer/App.tsx#L678-L817) mit Session, Listenern, Fortschritt und Abbruch in `useLogImport` kapseln. Dateidialog und pfadbasierter Drop verwenden denselben Einstieg; Filter und Layout bleiben unberührt. | Der Main-Prozess erhält die Bestätigung erst nach Persistenz, beim letzten Chunk erst nach Abschluss des Suchindex. Nach Clear, Abbruch oder Unmount keine veralteten Einträge und keine verbleibenden Listener. |
| **R3 · IPC nach Fachgebiet aufteilen** | [`registerIpcHandlers`](../../src/main/ipcHandlers.ts#L346-L371) ist eine Funktion mit 2.479 Zeilen und mehreren optionalen Positionsargumenten. Als ersten Schnitt ausschließlich die [Settings-Handler samt Serialisierung](../../src/main/ipcHandlers.ts#L839-L952) in `registerSettingsIpc` mit benannten Abhängigkeiten überführen. Nicht zugleich Fenstererzeugung, Shutdown und Netzwerk umschreiben. | Registrierte Channels und Antworten bleiben identisch. [`settingsIpc.test.ts`](../../src/main/__tests__/settingsIpc.test.ts) bleibt insbesondere bei überlappenden Schlüsselbund- und Logging-Operationen grün. |
| **R4 · Filterbegriffe und -typen klären** | `FilterOptions` und `FilterStats` stehen praktisch gleich im [Hook](../../src/hooks/useFilterWorker.ts#L42-L70) und im [Worker](../../src/workers/filterWorker.ts#L26-L54); es gibt weitere Statistiktypen in Renderer und Utility-Prozess. Gemeinsamen Kern extrahieren, prozessspezifische Zusatzfelder ausdrücklich lassen. In der Renderer-Anbindung Eintrags-IDs (`filteredIdx`) von sichtbaren Zeilenpositionen (`searchMatchIndices`) namentlich unterscheiden. | Gleiche Ergebnis-IDs, Reihenfolge und Statistik im paginierten Worker und im Fallback. Tests für Navigation, verspätete Einträge, Abbruch und Clear mit neuer Datenbank weiterverwenden. Keine Änderung des Worker-Protokolls nur für das Refactoring. |
| **Q2 · Verständliche Namen für Screenreader** | [`MarksNavigation`](../../src/renderer/components/MarksNavigation.tsx#L82-L88) und [`StatusSection`](../../src/renderer/components/StatusSection.tsx#L137-L143) verwenden `toolbar.noBookmarks` bzw. `toolbar.statusRegion`. Beide Schlüssel fehlen in DE **und** EN. [`translate`](../../src/locales/i18nCore.ts#L22-L36) liefert dann den Schlüssel; `t(key) \|\| Ersatztext` greift nicht. [Zwei A11y-Tests](../../tests/e2e/accessibility.spec.ts#L30-L90) warnen nur und akzeptieren sogar null geprüfte Elemente. | Passende Katalogeinträge verwenden. In beiden Sprachen den echten zugänglichen Namen der Statusregion und den Leertext der Lesezeichen prüfen. Bei fehlendem Namen muss der Test fehlschlagen; reine DE/EN-Schlüsselparität reicht nicht. |
| **B1 · Buildpfad entwirren** | Bei [`npm run build`](../../package.json#L10-L20) läuft `prebuild` als npm-Lifecycle-Hook und über `build:prod` ein zweites Mal. Bündelung explizit einmal pro Ziel ausführen. Gleichzeitig die betroffenen Pfade im [Copilot-Leitfaden](../../docs/developer/COPILOT_AGENT.md#L12-L23) korrigieren: Das Preload-Bundle heißt im aktuellen Build `dist/preload/preload.js` unter `release/app`, nicht `preload.cjs` im Root. | Auf frischem Checkout enthält das Buildprotokoll jeden vorgesehenen Bündelschritt nur einmal. Lokaler und paketierter Einstieg finden ihre Artefakte. Die aus TS erzeugten CJS-Dateien und das Release-Manifest nicht von Hand pflegen. |

Ein weiterer kleiner, rein mechanischer PR ist sinnvoll, **wenn der Einstiegspunkt ohnehin geändert wird**: [`index.html`](../../index.html#L37-L40) startet den Renderer aus [`src/main/util/main.tsx`](../../src/main/util/main.tsx#L1-L8), einschließlich der Renderer-Styles aus `src/main/`. Einstieg und Styles unter `src/renderer/` zusammenführen, ohne dabei CSS-Regeln umzusortieren. So beschreibt der Pfad die tatsächliche Prozessgrenze; Splash-Screen und Workspace-Layout bleiben unverändert.

## Performance – erst messen, dann entscheiden

**M1 · Statistikdialog für große Ansichten.** Nur bei geöffnetem Dialog baut [`filteredStatsEntries`](../../src/renderer/App.tsx#L2090-L2101) ein Set aller sichtbaren IDs, läuft über den gesamten Bestand und erzeugt neue Zeilenobjekte. Der [Dialog](../../src/renderer/components/StatsDialog.tsx#L31-L44) durchläuft diese für Zusammenfassung, Histogramm, Top-Logger und Zeitverteilung erneut. Das ist ein belegter Aufwand, aber noch keine gemessene Verzögerung.

Öffnen und Aktualisieren bei Live-Appends mit 50.000 und 500.000 Einträgen messen – einmal mit allen, einmal mit wenigen sichtbaren Treffern. Dann über die sichtbaren IDs und den vorhandenen Metadaten-Lookup aggregieren, ohne vollständige Payloads oder ein zweites Zeilenarray zu laden. Zeit-Buckets dürfen einen zweiten begrenzten Durchlauf nutzen. **Abnahme:** identische Ergebnisse auch bei leeren Ansichten und ungültigen Zeitstempeln; Median der Öffnungszeit und längster UI-Task vorher/nachher auf demselben Rechner. Das [bestehende Board](../../tests/performance/scenario.ts#L1-L15) misst **Suche**, nicht Statistik: dessen Verfahren wiederverwenden, die Ergebnisse nicht verwechseln.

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
