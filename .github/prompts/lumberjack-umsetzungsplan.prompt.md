---
description: "Offene, einzeln beauftragbare Verbesserungen für Lumberjack mit Abnahmekriterien."
---

# Lumberjack: Offene Aufgaben für Copilot

Bearbeite genau das genannte Paket. Ohne Angabe beginnst du mit **F1**.

1. Prüfe, ob der beschriebene Stand noch stimmt. Ist das Problem schon gelöst, belege das, statt erneut umzubauen.
2. Schreibe bei einem Fehler zuerst den Test, der ihn zeigt. Sichere vor einem Umbau das bestehende Verhalten ab.
3. Liefere pro Paket einen überschaubaren Pull Request.
4. Nenne zum Schluss, welche Abnahmekriterien erfüllt sind und was offen bleibt.

Leitplanken und Prüfbefehle stehen im [Leitfaden für Copilot](../../docs/developer/COPILOT_AGENT.md). Die Regeln für Snapshots, Suche und Bestätigungen beim Import stehen im [README der Hooks](../../src/hooks/README.md).

Nicht neu bauen: virtuelle Liste, seitenweise Suche im Worker, Nachladen großer Originale, Filterprofile, Lesezeichen, Alerts und Streaming-Export gibt es bereits.

## Funktionen

### F1 · Laufenden Export anzeigen und abbrechen

**Stand:** [`exportCurrentView`](../../src/utils/exportCurrentView.ts) akzeptiert ein `AbortSignal`, der Aufruf in [`App.tsx`](../../src/renderer/App.tsx) übergibt aber keines.

**Auftrag:** Zeige die bestätigten Bytes an und biete bis zum endgültigen Speichern „Abbrechen“ an. Nutze das vorhandene Exportprotokoll.

**Abnahme:**

- Ein Abbruch während des Schreibens lässt eine bestehende Zieldatei unverändert und keine `.part`-Datei zurück.
- Ein gewollter Abbruch zeigt weder Erfolg noch Fehler an.
- Alle sechs Formate verhalten sich gleich.

### F2 · Nach Service filtern

**Stand:** [Filterzustand](../../src/hooks/useFilterState.ts), [Profile](../../src/store/filterProfiles.ts) und [gespeicherte Einträge](../../src/store/paged/types.ts) kennen das Feld `service`. Der [Filter-Worker](../../src/workers/filterWorker.ts) wertet es nicht aus.

**Auftrag:** Normalisiere den Service beim Einlesen und biete ihn als Filterfeld mit sichtbarem Chip an.

**Abnahme:**

- Zwei Services mit gleichem Logger lassen sich trennen.
- Ohne Servicefilter bleiben Einträge ohne Service sichtbar.
- Ein gespeichertes Profil liefert im Worker und im Fallback dasselbe Ergebnis. Alte Profile funktionieren unverändert.

### F3 · Große JSON-Arrays schrittweise importieren

**Stand:** Zeilenweise Dateien werden gestreamt. `getStreamParseStrategy` in [`parsers.ts`](../../src/main/parsers.ts) schließt JSON-Arrays und ZIP-Dateien davon aus; sie werden vollständig geladen.

**Auftrag:** Streame JSON-Arrays. ZIP-Dateien sind ein eigenes Thema.

**Abnahme:**

- Mehrzeilige Objekte, Klammern in Strings, Escapes und Unicode ergeben dieselben Einträge in derselben Reihenfolge.
- Die erste Charge erscheint vor dem Dateiende.
- Ein Abbruch schließt die Datei. Fehler nach bereits gelieferten Chargen werden angezeigt.
- Spitzenspeicher und Zeit bis zur ersten sichtbaren Zeile sind vorher und nachher mit derselben Datei gemessen.

## Aufräumen bei Gelegenheit

[`index.html`](../../index.html) startet den Renderer aus `src/main/util/main.tsx`, und die Styles liegen in `src/main/styles.css`. Verschiebe beides nach `src/renderer/`, wenn der Einstieg ohnehin geändert wird. Die Reihenfolge der CSS-Regeln muss gleich bleiben.

## Rust: erst messen, dann entscheiden

Bisher gibt es keinen Rust-Code. Ein Rust-Parser könnte Rechenarbeit beschleunigen, macht den Installer aber nicht kleiner. Tauri könnte den Installer verkleinern, beschleunigt aber nicht automatisch die Suche. Oberfläche, IPC, Einstellungen, Updates und Netzwerkverbindungen bleiben bei RS1 und RS3 in TypeScript.

### RS1 · Große Dateien einlesen

Setzt F3 voraus, sonst schreibt der Vergleich den Vorteil des Streamings fälschlich Rust zu.

**Auftrag:** Importiere dasselbe große JSON-Array mit dem TypeScript-Streaming aus F3 und mit einem Rust-Prototyp. Beide müssen Zeit, Level und MDC wie `toEntry` normalisieren und denselben Importpfad nutzen. NDJSON dient als Kontrolle.

**Entscheidung:** Lege das Erfolgskriterium vorher fest, zum Beispiel 20 % kürzere Gesamtzeit im Median. Miss in der gebauten App die Zeit bis zur ersten sichtbaren Zeile, bis zum vollständig durchsuchbaren Import und den Spitzenspeicher aller Prozesse. Übernimm Rust nur bei identischem Verhalten und einem wiederholbaren Vorteil auf Windows x64 und macOS arm64. Ein teilweise bestätigter Import darf nicht automatisch neu starten.

### RS3 · Text auf einer Nachrichtenseite suchen

**Auftrag:** Erprobe `findMessageTerm` aus [`messageSearchIndex.ts`](../../src/store/paged/messageSearchIndex.ts) und den Scan in `MessagePageQuery.match` aus [`messageSearch.ts`](../../src/workers/messageSearch.ts) als WebAssembly im bestehenden Worker. Übergib pro Aufruf eine Seite mit bis zu 2.000 Nachrichten, nicht einzelne Einträge.

**Entscheidung:** Treffer und Reihenfolge müssen mit TypeScript übereinstimmen, auch bei leeren Nachrichten und Unicode. Ein Begriff, der erst über die Grenze zweier Nachrichten entsteht, ist kein Treffer. Vergleiche mit `npm run perf:board` erste Suchen, Suchen ohne Treffer und Wiederholungen. Ein schnellerer Einzelscan reicht nicht, wenn in der App kein Vorteil bleibt.

### RS2 · Tauri statt Electron

Nur sinnvoll, wenn Installationsgröße, Kaltstart oder Speicher im Leerlauf das eigentliche Ziel sind.

**Auftrag:** Baue einen Prototyp mit derselben Preact-Oberfläche: Datei öffnen, importieren, suchen, exportieren. Vergleiche Installationsgröße, Zeit bis zur bedienbaren Liste und Speicher aller Prozesse mit Electron auf denselben Geräten.

**Entscheidung:** Benenne neben den Messwerten die offenen Unterschiede: WebViews der Systeme, Ersatz für Preload und IPC, mehrere Fenster, Live-Quellen, Übernahme von Einstellungen und Zugangsdaten, Windows-Pakete und Updates. Electron bleibt auslieferbar, bis ein sicherer Umstieg samt Rückweg feststeht.
