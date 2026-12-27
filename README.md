# Lumberjack

Lumberjack is a desktop log viewer for Windows and macOS. It opens log files, follows live sources and keeps large datasets searchable.

[![Version](https://img.shields.io/github/v/release/moxbo/lumberjack)](https://github.com/moxbo/lumberjack/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![CI](https://github.com/moxbo/lumberjack/actions/workflows/ci.yml/badge.svg)](https://github.com/moxbo/lumberjack/actions/workflows/ci.yml)

![Main view](images/screenshot/main.png)

<details>
<summary>More screenshots</summary>

**Filters**

![Filters](images/screenshot/filter.png)

**Diagnostic context filter**

![Diagnostic context filter](images/screenshot/dc-filter.png)

**Elasticsearch search**

![Elasticsearch search](images/screenshot/elastic.png)

**Settings**

![Settings](images/screenshot/settings.png)

</details>

## What it does

- Opens `.log`, `.json`, `.jsonl`, `.ndjson`, `.txt` and `.zip` files
- Receives logs over TCP, polls or tails HTTP endpoints and follows local files
- Searches Elasticsearch and loads logs related to an entry
- Filters by level, logger, thread, message and diagnostic context (MDC), and saves filter sets as profiles
- Marks entries in color, raises alerts for matching entries and shows statistics for the current view
- Exports the current view as HTML, TXT, JSON, NDJSON, CSV or Markdown
- Runs in English and German

## Install

Download a build from [GitHub Releases](https://github.com/moxbo/lumberjack/releases/latest):

| Platform | File | Notes |
| --- | --- | --- |
| Windows x64 | `Lumberjack-<version>-x64-setup.exe` | Installer with in-app updates |
| Windows x64 | `Lumberjack-<version>-x64-portable.exe` | Runs without installation, but unpacks itself on every start; download updates manually |
| Windows x64 | `Lumberjack-<version>-x64-win.zip` | Same, as an archive; starts faster because you unpack it only once |
| macOS arm64 | `Lumberjack-<version>-arm64.dmg` or `.zip` | Apple silicon only |

There are no prebuilt packages for Linux or Intel Macs.

### Security warning on first launch

The macOS builds are not notarized, and Windows builds may be unsigned. Your system may therefore warn you the first time you start the app.

- **macOS:** Try to open the app once, then choose **System Settings → Privacy & Security → Open Anyway**. If macOS says the app is damaged, run `xattr -cr /Applications/Lumberjack.app`.
- **Windows:** Choose **More info → Run anyway**.

Only do this for files from the official releases page.

## Filtering and search

The message filter and the search field share the same syntax:

| Input | Finds |
| --- | --- |
| `error\|warn` | "error" or "warn" |
| `service&timeout` or `service timeout` | both terms |
| `QcStatus&!CB23` | "QcStatus" without "CB23" |
| `xml&(CB\|AGV)` | "xml" together with "CB" or "AGV" |
| `"connection refused"` | the exact phrase |
| `Tom\&Jerry` | a literal `&` |

`AND`, `OR` and `NOT` work as well, in capitals. You can switch the search to case-sensitive or regex mode.

The **search field** jumps between matches in the current list. **Filters** decide which entries are in that list.

### Log levels

The level selector sets a **minimum severity**, not an exact level: TRACE < DEBUG < INFO < WARN < ERROR < FATAL. WARN, for example, also shows ERROR and FATAL. Only **All** includes entries with missing or non-standard levels. Turning off the standard filters bypasses the level without clearing your selection.

### Statistics

**Statistics** covers the visible entries only. The time span runs from their earliest to their latest valid timestamp. Entries without a valid time count toward the totals but do not appear in the time chart.

## Live sources

### Logs over TCP

Start the TCP server from the **Network** menu. The default port is 4445; change it under **Settings → Connections → TCP**. Lumberjack expects one JSON object per line. Other lines are kept as plain messages without level, logger or timestamp.

> [!WARNING]
> The TCP port listens on all network interfaces, without encryption or authentication. Run it only on networks you trust, or restrict access with a firewall.

**Logback** needs [`logstash-logback-encoder`](https://github.com/logfellow/logstash-logback-encoder):

```xml
<configuration>
    <appender name="LUMBERJACK" class="net.logstash.logback.appender.LogstashTcpSocketAppender">
        <destination>localhost:4445</destination>
        <encoder class="net.logstash.logback.encoder.LogstashEncoder">
            <includeContext>false</includeContext>
        </encoder>
    </appender>

    <root level="INFO">
        <appender-ref ref="LUMBERJACK"/>
    </root>
</configuration>
```

The appender already sends asynchronously, so you do not need an `AsyncAppender` around it.

**Log4j 2** needs `log4j-layout-template-json` in the same version as `log4j-core`:

```xml
<Configuration status="WARN">
    <Appenders>
        <Socket name="Lumberjack" host="localhost" port="4445" protocol="TCP">
            <JsonTemplateLayout eventTemplateUri="classpath:LogstashJsonEventLayoutV1.json"/>
        </Socket>
    </Appenders>

    <Loggers>
        <Root level="info">
            <AppenderRef ref="Lumberjack"/>
        </Root>
    </Loggers>
</Configuration>
```

Log4j 1.x is not supported over TCP because its `SocketAppender` sends serialized Java objects. Follow its log file instead.

### HTTP

The **Network** menu offers three ways to read a URL:

- **Load HTTP once** fetches the content a single time.
- **Start HTTP polling** fetches it repeatedly and skips entries it already knows.
- **Start HTTP tail** requests only new bytes through HTTP `Range`. If the server ignores `Range`, Lumberjack downloads the whole file each time and shows a warning.

Polling and tailing run every 5 seconds by default; the minimum is 1 second. The tail dialog accepts an `Authorization` header and can skip certificate checks for test servers.

For Spring Boot, expose the log file endpoint and tail `http://localhost:8080/actuator/logfile`:

```properties
logging.file.name=logs/app.log
management.endpoints.web.exposure.include=logfile
```

### Local files

Open the command palette (`Ctrl/Cmd+K`) and choose **Tail File**. Lumberjack loads the file and then follows it. If the file shrinks or is replaced, it starts again at the beginning. Lines that are written and rotated away between two checks can be missed.

### Live entry limit

All live sources in a window share a limit of 500,000 entries. Change it under **Settings → Advanced → Live Entry Limit**. File imports, one-time HTTP loads and Elasticsearch searches do not count.

When the limit is reached, live sources stop. Existing entries stay searchable and nothing is deleted. Raise the limit or clear the logs, then **restart the sources yourself**. Messages sent in the meantime may be lost. The limit counts entries, not memory, because messages differ in size.

**Clear Logs** keeps live sources running.

## Elasticsearch

Enter the connection under **Settings → Connections → Elasticsearch**, then open the search from the workspace. The selected **time range applies only to the Elasticsearch request**. It does not hide entries that are already loaded. This lets you query by `event.created`, for example, even if the log timestamp is outside that range.

To load logs around an entry, use its context menu. If the entry has a trace ID, Lumberjack loads all entries with the same ID. Otherwise, choose a window from ±5 to ±300 seconds. The last used index and timestamp field apply; other search fields do not.

**Duplicates:** Each Elasticsearch document is loaded once. If the same event was already loaded from a file, HTTP or TCP, only the first copy stays. Two entries count as the same event when their time (to the millisecond) and complete message match, and no known logger, thread or trace ID differs. Marks move to the remaining entry. Plain-text lines only match documents that contain the entire line.

## Large messages

The list shows a shortened preview of large messages. Select **Full** in the details to load everything. Copying and exporting always use the complete message.

Originals are stored compressed on disk and removed when you clear the logs or close the window.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| "Log storage failed" and intake stops | Export what you need, free disk space, then choose **Clear Logs** and restart the source |
| Port 4445 is already in use | Close the other program or change the port under **Settings → Connections → TCP** |
| Black or flickering window | Start the app with the environment variable `LUMBERJACK_DISABLE_GPU=1` |
| The app runs out of memory | Raise **Settings → Advanced → Memory Limit** and restart |

The app writes its own log to:

| OS | Path |
| --- | --- |
| Windows | `%APPDATA%\Lumberjack\logs\main.log` |
| macOS | `~/Library/Logs/Lumberjack/main.log` |

Additional app instances write to `main-<pid>.log` in the same folder. The [troubleshooting guide](docs/user/TROUBLESHOOTING_EN.md) has more detail.

## Development

You need Node.js 22.22.1 or later.

```bash
npm install
npm run dev
npm test
```

[CONTRIBUTING.md](CONTRIBUTING.md) covers tests, builds and releases. The [documentation overview](docs/README.md) lists everything else, including the architecture and performance measurements.

## Security and license

Report vulnerabilities as described in [SECURITY.md](SECURITY.md). Lumberjack collects no usage data; see the [privacy policy](docs/PRIVACY.md).

[MIT](LICENSE) © Moritz Bohm
