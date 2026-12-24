# Troubleshooting

[Deutsche Fassung](TROUBLESHOOTING_AND_FAQ.md)

- [Security warning on first launch](#security-warning-on-first-launch)
- [Intake stopped: "Log storage failed"](#intake-stopped-log-storage-failed)
- [Live sources](#live-sources)
- [Slow or using too much memory](#slow-or-using-too-much-memory)
- [Crashes and startup problems](#crashes-and-startup-problems)
- [App log and crash reports](#app-log-and-crash-reports)
- [Report a bug](#report-a-bug)

## Security warning on first launch

The macOS version is not notarized by Apple, and Windows versions may be unsigned. The system then cannot verify the publisher. Only bypass the warning for files from the official [releases page](https://github.com/moxbo/lumberjack/releases).

**macOS: the app cannot be opened**

1. Try to open the app once and close the message.
2. Open **System Settings → Privacy & Security**.
3. Click **Open Anyway** near the bottom.

**macOS: the app "is damaged"**

macOS has quarantined the downloaded file. This command removes the quarantine:

```bash
xattr -cr /Applications/Lumberjack.app
```

**Windows: "Windows protected your PC"**

Click **More info**, then **Run anyway**.

## Intake stopped: "Log storage failed"

Lumberjack could not save entries, usually because the disk is full. Intake pauses. You can normally still view and export the entries that were already saved.

1. Export what you still need.
2. Free up disk space.
3. Choose **Clear Logs**. This deletes the existing entries.
4. Restart the source or repeat the import.

After a failed import, only part of the file may have been saved.

## Live sources

**The TCP server does not start (`EADDRINUSE`).** Another program is using the port. Close it or change the port under **Settings → Connections → TCP**. To find the program:

```bash
lsof -i :4445                    # macOS
netstat -ano | findstr :4445     # Windows
```

**No TCP logs arrive.** Check that the server is running, that your application uses the right address and port, and that no firewall is in the way. Active filters can also hide new entries.

**TCP entries have no level or time.** The application sends plain text instead of JSON. The [README](../../README.md#logs-over-tcp) has working configurations for Logback and Log4j 2.

**New TCP connections are rejected.** Lumberjack accepts at most 16 connections at the same time.

**A source has stopped.** Usually it reached the live entry limit or ran into an error. Fix the cause and restart the source yourself. Entries sent in the meantime may be missing.

**HTTP stops after 30 seconds.** That is how long Lumberjack waits for a response or for more data. The total download time is not limited.

**HTTP tail downloads the whole file every time.** The server does not support `Range` requests. New lines still appear correctly; it only causes more network traffic.

## Slow or using too much memory

- **Large JSON and ZIP files** are read into memory completely. If possible, convert large JSON arrays to NDJSON, with one object per line. Lumberjack processes such files piece by piece.
- **Memory limit:** Under **Settings → Advanced → Memory Limit** you can choose 512 to 8192 MB. The default is 4096 MB. The change takes effect after a restart.
- **Live entry limit:** A lower limit keeps the number of live entries small. It counts entries, not memory.
- **Measure filters:** Turn on **Measure filter performance** under **Settings → Advanced** and export the results. The export contains no log contents.

## Crashes and startup problems

**Black or flickering window:** The cause is often the graphics driver or a virtual machine. Start Lumberjack without hardware acceleration.

macOS:

```bash
LUMBERJACK_DISABLE_GPU=1 /Applications/Lumberjack.app/Contents/MacOS/Lumberjack
```

Windows (PowerShell, in the program folder):

```powershell
$env:LUMBERJACK_DISABLE_GPU = "1"; .\Lumberjack.exe
```

**Slow start:** The app log shows the startup time as `[PERF] Window ready-to-show`. On Windows, antivirus software is a common cause. The portable version starts more slowly than the installed one because it has to unpack itself first.

**Crash during an installation on Windows:** Installers, such as the one for Node.js, can lock files. The app log may then contain `[installer-conflict]`. This is only a guess by the app, not proof. Quit Lumberjack, finish the installation and start the app again. Lumberjack itself does not need Node.js to be installed.

## App log and crash reports

| System | App log | Crash reports |
| --- | --- | --- |
| Windows | `%APPDATA%\Lumberjack\logs\main.log` | `%APPDATA%\Lumberjack\Crashpad` |
| macOS | `~/Library/Logs/Lumberjack/main.log` | `~/Library/Application Support/Lumberjack/Crashpad` |

Additional app instances write to `main-<pid>.log` in the same folder.

These tags help you search the log:

| Tag | Topic |
| --- | --- |
| `[tcp]` | TCP connections |
| `[http:poll]` | HTTP polling |
| `[memory]` | Memory limit and usage |
| `[diag]` | Startup, shutdown and crashes |
| `[PERF]` | Startup time |

If you have checked out the repository, `npm run diagnose:memory` analyzes the app log for you.

## Report a bug

Open an [issue](https://github.com/moxbo/lumberjack/issues/new/choose) and include:

- the Lumberjack version and your operating system
- what you did and what happened instead
- the type and approximate size of the logs
- the relevant lines from the app log

Remove confidential data first, because issues are public. Please report security vulnerabilities as described in [SECURITY.md](../../SECURITY.md).
