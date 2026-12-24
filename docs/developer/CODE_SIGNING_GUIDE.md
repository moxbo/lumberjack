# Code Signing

Signierte Builds zeigen dem Betriebssystem, von wem die App stammt und dass sie unverändert ist. Der Stand im Release-Workflow:

| Plattform | Heute | Was für signierte Releases fehlt |
| --- | --- | --- |
| Windows | Wird signiert, sobald die Secrets vorhanden sind | Ein Zertifikat als PFX-Datei |
| macOS | Nur Ad-hoc-Signatur, keine Notarisierung | Zertifikat, Secrets und eine Anpassung des Workflows |

## Windows release signing

1. Besorge ein Code-Signing-Zertifikat. Der Workflow erwartet eine exportierbare PFX-Datei. Seit Juni 2023 müssen Anbieter private Schlüssel allerdings auf geschützter Hardware ausgeben, also auf einem Token oder in einem Cloud-Dienst. Für solche Zertifikate muss der Workflow angepasst werden.
2. Wandle die Datei in Base64 um:

   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("certificate.pfx")) | Set-Clipboard
   ```

3. Lege unter **Settings → Secrets and variables → Actions** diese Secrets an:

   | Secret | Inhalt |
   | --- | --- |
   | `WIN_CSC_LINK` | Die PFX-Datei als Base64 |
   | `WIN_CSC_KEY_PASSWORD` | Das Passwort der PFX-Datei |

4. Setze die Repository-**Variable** `WINDOWS_SIGNING_REQUIRED` auf `true`. Dann bricht der Release auch ab, wenn ein Secret versehentlich fehlt. Ohne diese Variable entstehen in dem Fall unsignierte Builds.

Vor der Veröffentlichung prüft der Workflow die Signaturen des Setups und der installierten `Lumberjack.exe`. Beide müssen gültig sein und vom selben Herausgeber stammen. Die Vorversion im Upgrade-Test darf unsigniert sein.

Eine gültige Signatur verhindert SmartScreen-Warnungen nicht in jedem Fall. Windows bewertet zusätzlich, wie bekannt Datei und Herausgeber sind.

## macOS

Der Release-Workflow signiert die App ad hoc. Das reicht, damit sie auf Apple-Chips startet, ersetzt aber keine Apple-Signatur. Vorbereitet sind bereits:

- `scripts/afterSign.cjs` notarisiert die App, sobald `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` und `APPLE_TEAM_ID` gesetzt sind.
- `build/entitlements.mac.plist` enthält die nötigen Berechtigungen.
- In `package.json` ist die Hardened Runtime eingeschaltet.

Für signierte Releases sind diese Schritte nötig:

1. Tritt dem [Apple Developer Program](https://developer.apple.com/programs/) bei und erstelle ein Zertifikat vom Typ **Developer ID Application**.
2. Erstelle ein [app-spezifisches Passwort](https://support.apple.com/102654) für die Notarisierung.
3. Entferne `"identity": null` aus dem Abschnitt `build.mac` in `package.json`. Diese Einstellung schaltet die Signierung ab.
4. Übergib dem macOS-Build in `.github/workflows/build.yml` das Zertifikat als `CSC_LINK` und `CSC_KEY_PASSWORD` sowie die drei `APPLE_*`-Werte aus Secrets.
5. Entferne dort `CSC_IDENTITY_AUTO_DISCOVERY: "false"` für den macOS-Build, falls das Zertifikat aus dem Schlüsselbund kommt.

## Signatur prüfen

macOS:

```bash
codesign --verify --deep --strict /path/to/Lumberjack.app
spctl --assess --verbose=4 /path/to/Lumberjack.app
```

Windows (PowerShell):

```powershell
Get-AuthenticodeSignature "path\to\Lumberjack.exe"
```

Die npm-Skripte `build:*` suchen nicht nach Zertifikaten im Schlüsselbund. Lokale Builds bleiben deshalb unsigniert, solange kein Zertifikat in den Umgebungsvariablen steht.

Mehr dazu in der Dokumentation von [electron-builder](https://www.electron.build/docs/features/code-signing).
