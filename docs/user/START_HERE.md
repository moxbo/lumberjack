# Erste Schritte mit Lumberjack

Die Installation ist in der [README](../../README.md#install) beschrieben. Diese Seite zeigt, wie du Logs lädst, durchsuchst und auswertest.

## Logs laden

| Quelle | So geht's |
| --- | --- |
| Datei | **Datei → Datei öffnen…** (`Strg/Cmd+O`) oder Datei ins Fenster ziehen. Unterstützt werden `.log`, `.json`, `.jsonl`, `.ndjson`, `.txt` und `.zip`. |
| Lokale Datei verfolgen | Befehlspalette öffnen (`Strg/Cmd+K`) und **Datei beobachten (Tail)** wählen |
| TCP | **Netzwerk → TCP starten**, danach die Anwendung an Port 4445 senden lassen ([Beispiele](../../README.md#logs-over-tcp)) |
| HTTP | Im Menü **Netzwerk** einmal laden, regelmäßig abfragen (Poll) oder mitlesen (Tail) |
| Elasticsearch | Verbindung unter **Einstellungen → Verbindungen → Elasticsearch** eintragen, dann die Elastic-Suche öffnen |

**HTTP einmal laden und Poll:** Lumberjack verarbeitet Text, JSONL und JSON-Arrays schon während des Downloads. Die Antwort darf beliebig groß sein, eine einzelne Zeile oder ein einzelnes Array-Element höchstens 16 MiB. Bricht die Übertragung ab, bleiben bereits gespeicherte Einträge erhalten. Der Poller stoppt dann, damit nichts doppelt eingelesen wird.

**Live-Limit:** Alle Live-Quellen eines Fensters teilen sich ein Limit von 500.000 Einträgen. Ist es erreicht, stoppen die Quellen. Erhöhe das Limit unter **Einstellungen → Erweitert** oder leere die Logs und starte die Quellen danach selbst neu.

## Der Arbeitsbereich

In der oberen Leiste findest du **Öffnen**, **Exportieren** und die Suche. Weitere Aktionen stehen hinter den drei Punkten. Aktive Filter erscheinen darunter als Chips, die du einzeln entfernen kannst.

### Aktionen für Einträge

Ein Rechtsklick auf eine Zeile öffnet das Menü mit den Eintragsaktionen. Du erreichst es auch über das ⋯ neben der Anzahl ausgewählter Einträge, mit `Umschalt+F10` oder mit der Kontextmenütaste.

Ein Rechtsklick **innerhalb** der Auswahl gilt für alle ausgewählten Zeilen, ein Rechtsklick **außerhalb** nur für die angeklickte Zeile. Bei genau einer Zeile kannst du direkt nach ihrem Logger oder Thread filtern.

### Details

Die Details stehen wahlweise unten oder rechts. In schmalen Fenstern rutschen sie automatisch nach unten. Die Trennlinie lässt sich ziehen oder mit Tab ansteuern und mit den Pfeiltasten verschieben.

Der Tab **Stacktrace** ist nur auswählbar, wenn der Eintrag einen enthält. Unter **Erweitert** findest du die **Rohdaten**. Bei sehr großen Einträgen ist diese Vorschau gekürzt; vollständige Daten liefert der Export.

### Logs leeren

**Logs leeren** entfernt alle Einträge, Live-Quellen laufen weiter. Der Speicherplatz auf der Festplatte wird erst kurz danach im Hintergrund frei.

## Suchen und filtern

Die **Suche oben** springt von Treffer zu Treffer und blendet nichts aus. Die **Filter** bestimmen, welche Einträge überhaupt in der Liste stehen.

| Eingabe | Findet |
| --- | --- |
| `error\|warn` | „error“ oder „warn“ |
| `service&timeout` oder `service timeout` | beide Begriffe |
| `QcStatus&!CB23` | „QcStatus“ ohne „CB23“ |
| `xml&(CB\|AGV)` | „xml“ zusammen mit „CB“ oder „AGV“ |
| `"connection refused"` | genau diese Wortfolge |
| `Tom\&Jerry` | ein echtes `&` |

Diese Syntax gilt für die Suche und den Nachrichtenfilter. Statt der Zeichen kannst du auch `AND`, `OR` und `NOT` in Großbuchstaben schreiben.

**Eingaben übernehmen:** Enter übernimmt genau das, was du getippt hast. Einen Vorschlag aus dem Verlauf wählst du per Klick oder mit ↑/↓ und Enter. Esc schließt die Vorschläge. Ein weiteres Enter in der unveränderten Suche springt zum nächsten Treffer.

**Mindestlevel:** Das Level ist eine Untergrenze. WARN zeigt also auch ERROR und FATAL.

**Keine Treffer?** **Filter bearbeiten** führt dich zu den einzelnen Kriterien. **Filter und Suche zurücksetzen** löscht alles auf einmal.

**Sehr viele Einträge?** Ein neuer Suchbegriff muss alle infrage kommenden Nachrichten prüfen. Setze zuerst Level, Logger oder Kontext, dann geht es schneller.

### Nach Kontextwerten filtern (MDC)

Öffne **DC-Filter…** und wähle einen Schlüssel, zum Beispiel `TraceID`. Mehrere Werte trennst du mit `|`. Ein leeres Feld steht für alle Werte. `F2` zeigt bekannte Werte an. Einzelne Zeilen lassen sich ausschalten, ohne sie zu löschen. In den Details übernimmt **+ Filter** einen Wert direkt.

### Filterprofile

Über **Profile** in der Filterleiste speicherst du die aktuellen Filter. Der Export kopiert alle Profile als JSON in die Zwischenablage. Zum Importieren fügst du dieses JSON wieder ein. Ein versehentlich gelöschtes Profil kannst du wiederherstellen.

## Markieren, benachrichtigen, auswerten

- **Lesezeichen:** Markiere Einträge über das Kontextmenü mit einer Farbe. Die Liste **Lesezeichen** führt dich zu ihnen zurück.
- **Alerts:** Lege über die Befehlspalette unter **Alerts…** Regeln an. Passt ein neuer Eintrag, meldet sich Lumberjack.
- **Statistik:** **Statistik anzeigen** in der Befehlspalette wertet die sichtbaren Einträge aus.
- **Export:** `Strg/Cmd+Umschalt+E` speichert die aktuelle Ansicht als HTML, TXT, JSON, NDJSON, CSV oder Markdown.

## Tastenkürzel

| Aktion | Kürzel |
| --- | --- |
| Datei öffnen | `Strg/Cmd+O` |
| Neues Fenster | `Strg/Cmd+N` |
| Ansicht exportieren | `Strg/Cmd+Umschalt+E` |
| Einstellungen | `Strg/Cmd+,` |
| Befehlspalette | `Strg/Cmd+K` |
| Suche | `Strg/Cmd+F` |
| Filterleiste ein- und ausblenden | `Strg/Cmd+Umschalt+F` |
| Hilfe | `F1` |

In der Liste:

| Aktion | Kürzel |
| --- | --- |
| Zeile wechseln | `↑` `↓` oder `k` `j` |
| Bereich auswählen | `Umschalt` und Pfeiltaste |
| Zum Anfang oder Ende | `Home` `End` oder `g` `G` |
| Nächster oder vorheriger Treffer | `n` oder `N` |
| Auswahl aufheben | `Esc` |

## Sprache

Unter **Einstellungen → Allgemein** wechselst du zwischen Deutsch und Englisch.

Falls etwas nicht klappt, hilft die Seite [Probleme lösen](TROUBLESHOOTING_AND_FAQ.md).
