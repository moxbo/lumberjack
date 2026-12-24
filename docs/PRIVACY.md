# Datenschutz / Privacy

[Deutsch](#deutsch) · [English](#english)

## Deutsch

Lumberjack erhebt keine Nutzungsdaten. Es gibt keine Telemetrie, keine Werbung und kein Benutzerkonto. Absturzberichte bleiben auf deinem Gerät.

### Was lokal gespeichert wird

| Daten | Ort | Dauer |
| --- | --- | --- |
| Geladene Log-Einträge | Datenbank im App-Ordner | Bis du die Logs leerst. Reste einer beendeten Sitzung löscht die App bei einem späteren Start. |
| Originale großer Nachrichten | Temporärer Ordner des Systems, komprimiert | Bis du die Logs leerst oder das Fenster schließt |
| Einstellungen, Filterprofile, Alert-Regeln und Suchverlauf | App-Ordner | Bis du sie löschst |
| Elasticsearch-Passwort | In den Einstellungen, verschlüsselt | Bis du es löschst |
| `Authorization`-Header für HTTP-Tail | In den Einstellungen, derzeit unverschlüsselt | Bis du ihn löschst |
| Eigenes Protokoll der App | Log-Ordner | Wird ab 5 MB rotiert |
| Absturzberichte | `Crashpad` im App-Ordner | Bis du sie löschst |

Wenn du unter **Einstellungen → Protokollierung** das Schreiben in eine Datei einschaltest, speichert Lumberjack empfangene Logs zusätzlich dort. Standardmäßig ist das aus.

Die Ordner:

| System | App-Ordner | Log-Ordner |
| --- | --- | --- |
| Windows | `%APPDATA%\Lumberjack` | `%APPDATA%\Lumberjack\logs` |
| macOS | `~/Library/Application Support/Lumberjack` | `~/Library/Logs/Lumberjack` |

Die portable Windows-Version legt ihre Einstellungen im Ordner `data` neben der EXE ab. Nach einem Absturz können temporäre Dateien zurückbleiben. Um alles zu entfernen, beende Lumberjack und lösche die genannten Ordner.

### Welche Verbindungen die App aufbaut

- **GitHub:** Installierte und portable Versionen suchen kurz nach dem Start nach Updates. GitHub sieht dabei technisch bedingt deine IP-Adresse. In den Einstellungen lässt sich diese Suche derzeit nicht abschalten; du kannst sie über eine Firewall blockieren.
- **Deine Log-Quellen:** HTTP-Adressen und Elasticsearch-Server ruft Lumberjack nur auf, wenn du sie einrichtest und startest. Dabei werden deine Suchanfragen und Zugangsdaten an diese Server gesendet.
- **TCP-Empfang:** Wenn du ihn startest, nimmt die App Logs aus dem Netzwerk an. Sie sendet darüber nichts.

### Fragen

Fragen beantworten wir in den [GitHub Issues](https://github.com/moxbo/lumberjack/issues). Issues sind öffentlich; veröffentliche dort keine vertraulichen Logs.

## English

Lumberjack collects no usage data. There is no telemetry, no advertising and no user account. Crash reports stay on your device.

### What is stored locally

| Data | Location | Kept until |
| --- | --- | --- |
| Loaded log entries | Database in the app folder | You clear the logs. The app removes leftovers from a closed session on a later start. |
| Originals of large messages | System temp folder, compressed | You clear the logs or close the window |
| Settings, filter profiles, alert rules and search history | App folder | You delete them |
| Elasticsearch password | In the settings, encrypted | You delete it |
| `Authorization` header for HTTP tail | In the settings, currently unencrypted | You delete it |
| The app's own log | Log folder | Rotated at 5 MB |
| Crash reports | `Crashpad` in the app folder | You delete them |

If you turn on writing to a file under **Settings → Logging**, Lumberjack also saves received logs there. This is off by default.

The folders:

| System | App folder | Log folder |
| --- | --- | --- |
| Windows | `%APPDATA%\Lumberjack` | `%APPDATA%\Lumberjack\logs` |
| macOS | `~/Library/Application Support/Lumberjack` | `~/Library/Logs/Lumberjack` |

The portable Windows version keeps its settings in a `data` folder next to the EXE. Temporary files can remain after a crash. To remove everything, quit Lumberjack and delete these folders.

### Connections the app makes

- **GitHub:** Installed and portable versions check for updates shortly after launch. For technical reasons, GitHub sees your IP address. The settings currently offer no way to turn this off; you can block it with a firewall.
- **Your log sources:** Lumberjack contacts HTTP addresses and Elasticsearch servers only when you set them up and start them. Your queries and credentials are sent to those servers.
- **TCP receiver:** Once you start it, the app accepts logs from the network. It sends nothing over this connection.

### Questions

Ask in [GitHub Issues](https://github.com/moxbo/lumberjack/issues). Issues are public, so do not post confidential logs there.
