# Probleme lösen

[English version](TROUBLESHOOTING_EN.md)

- [Sicherheitswarnung beim ersten Start](#sicherheitswarnung-beim-ersten-start)
- [Aufnahme angehalten: „Log storage failed“](#aufnahme-angehalten-log-storage-failed)
- [Live-Quellen](#live-quellen)
- [Langsam oder zu viel Speicher](#langsam-oder-zu-viel-speicher)
- [Abstürze und Startprobleme](#abstürze-und-startprobleme)
- [App-Log und Absturzberichte](#app-log-und-absturzberichte)
- [Einen Fehler melden](#einen-fehler-melden)

## Sicherheitswarnung beim ersten Start

Die macOS-Version ist nicht von Apple notarisiert, und Windows-Versionen sind möglicherweise nicht signiert. Das System kann den Herausgeber dann nicht prüfen. Umgehe die Warnung nur bei Dateien von der offiziellen [Release-Seite](https://github.com/moxbo/lumberjack/releases).

**macOS: „kann nicht geöffnet werden“**

1. Versuche einmal, die App zu öffnen, und schließe die Meldung.
2. Öffne **Systemeinstellungen → Datenschutz & Sicherheit**.
3. Klicke unten auf **Dennoch öffnen**.

**macOS: „ist beschädigt“**

macOS hat die heruntergeladene Datei unter Quarantäne gestellt. Dieser Befehl hebt das auf:

```bash
xattr -cr /Applications/Lumberjack.app
```

**Windows: „Der Computer wurde durch Windows geschützt“**

Klicke auf **Weitere Informationen** und dann auf **Trotzdem ausführen**.

## Aufnahme angehalten: „Log storage failed“

Lumberjack konnte Einträge nicht speichern, meist weil der Platz auf der Festplatte fehlt. Die Aufnahme pausiert. Bereits gespeicherte Einträge kannst du in der Regel weiter ansehen und exportieren.

1. Exportiere, was du noch brauchst.
2. Schaffe Speicherplatz.
3. Wähle **Logs leeren**. Damit löschst du den bisherigen Bestand.
4. Starte die Quelle neu oder wiederhole den Import.

Nach einem Importfehler ist möglicherweise nur ein Teil der Datei gespeichert.

## Live-Quellen

**Der TCP-Server startet nicht (`EADDRINUSE`).** Ein anderes Programm belegt den Port. Beende es oder ändere den Port unter **Einstellungen → Verbindungen → TCP**. So findest du das Programm:

```bash
lsof -i :4445                    # macOS
netstat -ano | findstr :4445     # Windows
```

**Es kommen keine TCP-Logs an.** Prüfe, ob der Server läuft, ob Adresse und Port in deiner Anwendung stimmen und ob eine Firewall blockiert. Aktive Filter können neue Einträge ebenfalls verbergen.

**TCP-Einträge haben kein Level und keine Zeit.** Die Anwendung sendet reinen Text statt JSON. Passende Konfigurationen für Logback und Log4j 2 stehen in der [README](../../README.md#logs-over-tcp).

**Neue TCP-Verbindungen werden abgewiesen.** Lumberjack nimmt höchstens 16 Verbindungen gleichzeitig an.

**Eine Quelle hat angehalten.** Meist ist das Live-Limit erreicht oder ein Fehler aufgetreten. Behebe die Ursache und starte die Quelle selbst neu. In der Zwischenzeit gesendete Einträge können fehlen.

**HTTP bricht nach 30 Sekunden ab.** So lange wartet Lumberjack auf eine Antwort oder auf weitere Daten. Die Gesamtdauer des Downloads ist nicht begrenzt.

**HTTP-Tail lädt jedes Mal die ganze Datei.** Der Server unterstützt keine `Range`-Anfragen. Neue Zeilen erscheinen trotzdem richtig, es entsteht nur mehr Netzwerkverkehr.

## Langsam oder zu viel Speicher

- **Große JSON- und ZIP-Dateien** liest Lumberjack vollständig in den Speicher. Wandle große JSON-Arrays nach Möglichkeit in NDJSON um, also ein Objekt pro Zeile. Solche Dateien verarbeitet die App stückweise.
- **Speicherlimit:** Unter **Einstellungen → Erweitert → Speicherlimit** sind 512 bis 8192 MB möglich, Standard sind 4096 MB. Die Änderung gilt nach einem Neustart.
- **Live-Limit:** Ein niedrigeres Limit für Live-Einträge hält den Bestand klein. Es begrenzt die Anzahl der Einträge, nicht den Speicher.
- **Filterdauer messen:** Unter **Einstellungen → Erweitert** kannst du **Filterleistung messen** einschalten und die Werte exportieren. Der Export enthält keine Loginhalte.

## Abstürze und Startprobleme

**Schwarzes oder flackerndes Fenster:** Häufig liegt es am Grafiktreiber oder an einer virtuellen Maschine. Starte Lumberjack ohne Hardwarebeschleunigung.

macOS:

```bash
LUMBERJACK_DISABLE_GPU=1 /Applications/Lumberjack.app/Contents/MacOS/Lumberjack
```

Windows (PowerShell, im Programmordner):

```powershell
$env:LUMBERJACK_DISABLE_GPU = "1"; .\Lumberjack.exe
```

**Langsamer Start:** Im App-Log steht `[PERF] Window ready-to-show` mit der Startdauer. Unter Windows bremst oft der Virenscanner. Die portable Version startet langsamer als die installierte, weil sie sich zuerst entpackt.

**Absturz während einer Installation unter Windows:** Installationsprogramme, etwa das von Node.js, können Dateien sperren. Im App-Log steht dann möglicherweise `[installer-conflict]`. Das ist nur eine Vermutung der App und kein Beweis. Beende Lumberjack, schließe die Installation ab und starte die App neu. Lumberjack selbst braucht kein installiertes Node.js.

## App-Log und Absturzberichte

| System | App-Log | Absturzberichte |
| --- | --- | --- |
| Windows | `%APPDATA%\Lumberjack\logs\main.log` | `%APPDATA%\Lumberjack\Crashpad` |
| macOS | `~/Library/Logs/Lumberjack/main.log` | `~/Library/Application Support/Lumberjack/Crashpad` |

Weitere Instanzen der App schreiben in `main-<pid>.log` im selben Ordner.

Diese Kennungen helfen bei der Suche:

| Kennung | Thema |
| --- | --- |
| `[tcp]` | TCP-Verbindungen |
| `[http:poll]` | HTTP-Abfragen |
| `[memory]` | Speicherlimit und Auslastung |
| `[diag]` | Start, Beenden und Abstürze |
| `[PERF]` | Startdauer |

Wer das Repository ausgecheckt hat, kann mit `npm run diagnose:memory` das App-Log automatisch auswerten.

## Einen Fehler melden

Öffne ein [Issue](https://github.com/moxbo/lumberjack/issues/new/choose) und nenne:

- Version von Lumberjack und Betriebssystem
- was du getan hast und was stattdessen passiert ist
- Art und ungefähre Größe der Logs
- die passenden Zeilen aus dem App-Log

Entferne vorher vertrauliche Inhalte, denn Issues sind öffentlich. Sicherheitslücken meldest du bitte wie in [SECURITY.md](../../SECURITY.md) beschrieben.
