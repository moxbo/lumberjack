# 🚀 Erste Schritte mit Lumberjack

Willkommen! Diese Seite führt dich in unter **5 Minuten** durch die wichtigsten
Funktionen von Lumberjack.

---

## 📦 Installation

Siehe Hauptseite: [../../README.md#-quick-start](../../README.md#-quick-start)
für die plattformspezifischen Schritte (Homebrew, DMG, Portable, Setup, AppImage).

---

## 🪵 Logs in Lumberjack laden

Du hast mehrere Wege, Logs zu sehen:

1. **Datei öffnen** – `Datei → Datei öffnen…` (oder `Ctrl/Cmd+O`)
2. **TCP-Streaming** – Konfiguriere deine App so, dass sie Logs an
   `localhost:4445` sendet. Beispiel-Konfigurationen für Logback / Log4j2 /
   Log4j 1.x findest du in der
   [Haupt-README](../../README.md#-tcp-log-streaming-configuration).
3. **HTTP-Tailing** – `Datei → HTTP URL tailen…`, ideal für Spring Boot
   Actuator (`/actuator/logfile`). Nur neue Bytes werden per
   `Range`-Request übertragen.
4. **Datei-Tail** – `Datei → Datei tailen…` für lokale Log-Dateien mit
   Live-Updates (inklusive Rotation).
5. **Elasticsearch** – Über die Elasticsearch-Suchmaske gezielt Indizes
   abfragen.

**HTTP Einmal laden und Poll:** Text, JSONL und JSON-Arrays werden während
des Downloads in kleinen Paketen verarbeitet, ohne feste Grenze für die
Gesamtgröße der Antwort. Pro Textzeile bzw. JSON-Array-Element gilt ein
Speicherlimit von 16 MiB. Ungültige oder abgebrochene JSON-Arrays werden als
Fehler gemeldet; bereits gespeicherte Pakete bleiben erhalten. Nach einem
Fehler mit bereits gespeicherten Einträgen stoppt der Poller, statt die
Antwort erneut einzulesen.

---

## Arbeitsbereich und Details

Die obere Leiste bündelt **Öffnen**, **Exportieren** und die Suche.
Weitere Aktionen erreichst du über die Schaltfläche mit den drei Punkten.
Aktive Filter erscheinen darunter als einzeln entfernbare Chips; die Zähler
zeigen weiterhin Gesamtmenge, gefilterte und ausgewählte Einträge.

Für **Eintragsaktionen** gibt es ein eigenes ⋯ neben der Anzahl ausgewählter
Einträge. Rechtsklick auf eine Zeile, `Umschalt+F10` oder die Kontextmenütaste
bei fokussierter Liste öffnen dasselbe Menü. Mit ↑/↓ und Enter wählst du eine
Aktion, mit Esc schließt du das Menü. Ein Rechtsklick **innerhalb** der Auswahl
behält alle ausgewählten Zeilen für Kopieren und Markieren; ein Rechtsklick
**außerhalb** wirkt nur auf die angeklickte Zeile. Bei genau einer Zeile kannst
du direkt nach ihrem Logger oder Thread filtern, sofern das Feld belegt ist.

Mit den beiden Layout-Schaltflächen stehen die Details **unten** oder **rechts**.
Die Wahl wird unabhängig vom Hell-/Dunkelmodus gespeichert. Bei schmalen Fenstern
erscheinen die Details automatisch unten; beim Verbreitern kehrt das gewählte
Layout zurück. Ziehe die Trennlinie zum Vergrößern oder fokussiere sie mit Tab
und verwende die Pfeiltasten.

Die Detailansicht bietet **Nachricht**, **Stacktrace** und **Kontext**.
Ohne Stacktrace bleibt der Tab sichtbar, ist aber nicht auswählbar. Ein
ausgelagerter Stacktrace lässt sich wie gewohnt öffnen und wird bei Bedarf geladen.
Unter **Erweitert** kannst du bei Bedarf den standardmäßig eingeklappten Bereich
**Rohdaten** öffnen. Die Vorschau zeigt gespeicherte Quelldaten oder die verfügbaren
Eintragsfelder und ist bei sehr großen Einträgen begrenzt; für vollständige Daten
verwende den Export. Nach dem Schließen öffnet eine erneute Zeilenauswahl die
Details wieder.

Die untere Statusleiste zeigt laufende Vorgänge und Verbindungen. Während
**Logs leeren** läuft, ist ein erneuter Löschauftrag gesperrt.
Nach Abschluss laufender Schreibvorgänge wechselt Lumberjack auf eine neue,
leere Datenbank. Die bisherige Datenbank wird anschließend im Hintergrund
freigegeben; deshalb kann die belegte Plattenkapazität verzögert sinken.
Schlägt das Vorbereiten der neuen Datenbank fehl, bleibt der bisherige Bestand
erhalten und die Aufnahme pausiert.

---

## 🔎 Filtern

Lumberjack hat eine Mini-Filter-Sprache:

Die **Suche oben** wird mit Enter übernommen und navigiert durch Treffer in der
bestehenden Liste; sie ist kein zusätzlicher Nachrichtenfilter. Ein neuer
Suchbegriff lässt die gefilterte Liste und deren Zähler stehen, während neue
Treffer ermittelt werden. Eine bereits abgeschlossene
Filterung wird bei unveränderten Filtern und Daten wiederverwendet.

In der **Suche** und den Filtern **Logger**, **Thread** und **Nachricht** gilt:
Enter übernimmt den getippten Text, auch wenn der Mauszeiger über einem
Verlaufsvorschlag steht. Einen Vorschlag übernimmst du per Klick oder mit ↑/↓
und Enter. Weitertippen oder Einfügen hebt die Vormerkung auf. Esc schließt
die offene Vorschlagsliste, ohne den Entwurf zu löschen. Ein weiteres Enter
in der unverändert bestätigten Suche springt zum nächsten Treffer.

Zeigen die Listenfilter keine Einträge, führt **Filter bearbeiten** zu den
einzelnen Kriterien. Entfernst du dort nur den Logger, bleiben etwa Mindestlevel
und Suchtext erhalten. **Filter und Suche zurücksetzen** löscht dagegen alle
Kriterien und den Suchtext. **Ab WARN anzeigen** in der Befehlspalette meint
dasselbe Mindestlevel wie in der Filterleiste: WARN, ERROR und FATAL.

Ein neuer Volltextsuchbegriff muss weiterhin die relevanten Nachrichten prüfen;
ein Volltextindex wird nicht aufgebaut.
Bei sehr großen Beständen helfen vorab gesetzte Level-, Logger-, Zeit- oder
Kontextfilter, die Suchmenge zu begrenzen.

| Operator | Bedeutung | Beispiel          |
|----------|-----------|-------------------|
| `&`      | UND       | `service&timeout` |
| `\|`     | ODER      | `error\|warn`     |
| `!`      | NICHT     | `QcStatus&!CB23`  |

**Filter-Profile** (`Filter → Profile`):

- Speichern, Suchen, Import/Export
- Undo nach versehentlichem Überschreiben

**MDC-/Diagnostic-Context-Filter:** Klicke auf einen MDC-Schlüssel in einer
Zeile, um nach diesem Wert zu filtern.

---

## 🔖 Bookmarks

- Eintrag markieren: `Ctrl/Cmd+D` oder Kontextmenü → *Bookmark*
- Übersicht: Bookmark-Popover in der Toolbar
- Bookmarks bleiben über Filteränderungen erhalten

---

## 🔔 Alert-Regeln

Unter `Einstellungen → Alerts` kannst du Regeln definieren (Level, Text, MDC),
die bei passenden Log-Einträgen eine native OS-Notification auslösen.

---

## 🌍 Sprache umschalten

`Einstellungen → Sprache` – Deutsch oder Englisch. Sowohl die Renderer-UI als
auch das Electron-Menü werden umgestellt.

---

## ⌨️ Wichtige Shortcuts

| Aktion                   | Shortcut                           |
|--------------------------|------------------------------------|
| Datei öffnen             | `Ctrl/Cmd+O`                       |
| Suchen                   | `Ctrl/Cmd+F`                       |
| Bookmark setzen          | `Ctrl/Cmd+D`                       |
| Nächster/Voriger Treffer | `F3` / `Shift+F3`                  |
| Auswahl löschen          | `Esc`                              |
| Listennavigation         | `↑` `↓` `Home` `End` `PgUp` `PgDn` |

---

## 🆘 Probleme?

→ [TROUBLESHOOTING_AND_FAQ.md](TROUBLESHOOTING_AND_FAQ.md)

→ Logs der App findest du unter:

| OS      | Pfad                                 |
|---------|--------------------------------------|
| Windows | `%APPDATA%\Lumberjack\logs\main.log` |
| macOS   | `~/Library/Logs/Lumberjack/main.log` |
| Linux   | `~/.config/Lumberjack/logs/main.log` |
