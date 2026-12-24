# 🪓 Lumberjack

A fast, lightweight Electron-based log viewer with powerful filtering capabilities.

[![Version](https://img.shields.io/github/v/release/moxbo/lumberjack)](https://github.com/moxbo/lumberjack/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/electron-44.x-brightgreen.svg)](https://electronjs.org)
[![CI](https://github.com/moxbo/lumberjack/actions/workflows/ci.yml/badge.svg)](https://github.com/moxbo/lumberjack/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/moxbo/lumberjack/branch/main/graph/badge.svg)](https://codecov.io/gh/moxbo/lumberjack)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue.svg)](#-quick-start)

---

## 📸 Screenshots

### Main View
![Main View](images/screenshot/main.png)

### Filter in Action
![Filter](images/screenshot/filter.png)

### MDC/Diagnostic Context Filter
![DC Filter](images/screenshot/dc-filter.png)

### Elasticsearch Integration
![Elasticsearch](images/screenshot/elastic.png)

### Settings
![Settings](images/screenshot/settings.png)

---

## ✨ Features

- **Powerful Filters**: AND (`&`), OR (`|`), NOT (`!`) operators
- **Filter Profiles**: Save, search, import/export and undo filter sets
- **Fast Startup**: < 2 seconds cold start
- **Efficient Rendering**: 100,000+ log entries at 60 FPS
- **TCP Log Reception**: Real-time log streaming
- **HTTP Tailing**: Incremental Range-based polling of remote log endpoints
- **File Watcher Tail**: Live-tailing of local log files (with rotation handling)
- **Elasticsearch Integration**: Query and view logs from Elasticsearch
- **MDC/Diagnostic Context**: Filter by diagnostic context fields
- **Bookmarks**: Mark and quickly jump to important log entries
- **Alert Rules**: Define rules and get notified when logs match
- **Auto-Updater**: Automatic updates on installed builds (portable mode auto-detected)
- **Internationalization**: German and English UI (`de` / `en`)
- **Accessibility**: Aria-live announcements, reduced-motion support, keyboard-friendly dialogs
- **Cross-Platform**: Windows, macOS, Linux

---

## Log-level filtering

The level selector sets a **minimum severity**, not an exact level:

| Minimum level | Visible levels                       |
| ------------- | ------------------------------------ |
| All           | Every entry                          |
| TRACE         | TRACE, DEBUG, INFO, WARN, ERROR, FATAL |
| DEBUG         | DEBUG, INFO, WARN, ERROR, FATAL        |
| INFO          | INFO, WARN, ERROR, FATAL              |
| WARN          | WARN, ERROR, FATAL                    |
| ERROR         | ERROR, FATAL                          |
| FATAL         | FATAL                                |

**All** also includes entries with missing or non-standard levels. Other
choices include only the listed levels, regardless of letter case. Disabling
standard filters temporarily bypasses the threshold without clearing the
selection. Saved filter profiles use the same matrix.

**Time ranges apply only to Elasticsearch requests**, including subsequent pages.
They do not hide entries already in the workspace. An index can be queried by
`event.created`, for example, even if a hit's displayed log timestamp is outside
that range.

**Load related Elasticsearch logs** from an entry's context menu. With a trace
ID, Lumberjack loads all entries sharing it; without one, choose a window of
±5 to ±300 seconds around the entry's displayed timestamp. The last used index
and timestamp field apply (all indices if none); other search fields do not.
Results are appended up to the configured Elasticsearch result size, and active
list filters still apply.

**Elasticsearch does not duplicate loaded entries.** An Elasticsearch document is
loaded once, while separate documents remain separate even if their content is
equal. Between Elasticsearch and files, HTTP or TCP, the entry loaded first
stays and its counterpart is skipped, in whichever order they are loaded. Both
need the same time (to the millisecond) and complete message, and no known
logger, thread or trace ID may differ. Each entry replaces at most one
counterpart, so repeated events keep their count. Marks of skipped entries move
to the remaining one. Plain-text lines are kept as one message and therefore
match only documents containing the entire line.

**Statistics** shows the earliest and latest valid timestamps among the visible
entries, not the current wall clock. Incoming visible rows can extend either
end of that span. Hidden rows do not affect it; rows without a valid time still
count toward totals but not the time chart.

## Live intake limit

Live TCP reception, HTTP polling, HTTP tailing and file watching share a
**500,000-entry limit per window's log session** by default. Change it under
*Settings → Advanced → Live entry limit*. The workspace displays the current
live-entry count and its limit; duplicate entries that are not stored do not
consume additional capacity.

**Clear Logs** keeps live sources running. Entries still being stored are discarded
with the rest; entries arriving while clearing are added afterwards.

When the limit is reached, live sources stop and existing logs remain available
for searching and exporting. Nothing is automatically deleted. File imports,
one-shot HTTP loads and Elasticsearch searches are exempt. Raise the limit or
clear the logs to free capacity, then **restart the live sources manually**.
Messages arriving while intake is paused may be lost; this is not an archive or
a guarantee that upstream sources will buffer them. The entry limit is also not
a hard RAM limit, because message sizes differ.

When a watched file shrinks or is replaced at the same path, tailing restarts at
byte zero without joining partial lines from different files. Detecting a
same-size or larger replacement between polls requires a distinct file identity
from the filesystem. Lines written and rotated away between polls may be missed.

## Large messages

Large messages and payloads are retained **in full for the current log session**.
Only their display previews are shortened. Select **Full / Vollständig** in the
entry details to load the complete message; copying and exporting also use the
original rather than its preview.

File and HTTP imports distinguish messages by their full content, even when two
previews and lengths are identical. Exact duplicates from the same source are
still skipped; repeated raw TCP events are still kept.

Large originals are stored compressed on disk, while the list keeps lightweight
previews and references. **Clear Logs** and closing the window delete the
associated originals. Content discarded by older versions cannot be recovered;
reimport the source file or send those entries again.

## 📡 TCP Log-Streaming Configuration

Lumberjack can receive logs in real-time via TCP. Configure your application to send logs to Lumberjack:

### Logback (logback.xml)

Lumberjack expects **JSON-formatted logs** via TCP. Use the `LogstashTcpSocketAppender` with `LogstashEncoder`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<configuration>
    <!-- Console appender for local output -->
    <appender name="CONSOLE" class="ch.qos.logback.core.ConsoleAppender">
        <encoder>
            <pattern>%d{yyyy-MM-dd HH:mm:ss.SSS} [%thread] %-5level %logger{36} - %msg%n</pattern>
        </encoder>
    </appender>

    <!-- TCP Socket appender for Lumberjack (JSON format) -->
    <appender name="LUMBERJACK" class="net.logstash.logback.appender.LogstashTcpSocketAppender">
        <destination>localhost:4445</destination>
        <encoder class="net.logstash.logback.encoder.LogstashEncoder">
            <includeContext>false</includeContext>
        </encoder>
    </appender>

    <!-- Async wrapper for better performance (optional) -->
    <appender name="ASYNC_LUMBERJACK" class="ch.qos.logback.classic.AsyncAppender">
        <queueSize>500</queueSize>
        <discardingThreshold>0</discardingThreshold>
        <appender-ref ref="LUMBERJACK"/>
    </appender>

    <root level="INFO">
        <appender-ref ref="CONSOLE"/>
        <appender-ref ref="ASYNC_LUMBERJACK"/>
    </root>
</configuration>
```

> **Note:** You need the `logstash-logback-encoder` dependency in your project:
> ```xml
> <dependency>
>     <groupId>net.logstash.logback</groupId>
>     <artifactId>logstash-logback-encoder</artifactId>
>     <version>9.0</version>
> </dependency>
> ```

### Log4j2 (log4j2.xml)

```xml
<?xml version="1.0" encoding="UTF-8"?>
<Configuration status="WARN">
    <Appenders>
        <Console name="Console" target="SYSTEM_OUT">
            <PatternLayout pattern="%d{yyyy-MM-dd HH:mm:ss.SSS} [%t] %-5level %logger{36} - %msg%n"/>
        </Console>

        <!-- TCP Socket for Lumberjack -->
        <Socket name="Lumberjack" host="localhost" port="4445" protocol="TCP">
            <PatternLayout pattern="%d{yyyy-MM-dd HH:mm:ss.SSS} [%t] %-5level %logger{36} - %msg%n"/>
        </Socket>
    </Appenders>

    <Loggers>
        <Root level="info">
            <AppenderRef ref="Console"/>
            <AppenderRef ref="Lumberjack"/>
        </Root>
    </Loggers>
</Configuration>
```

### Log4j 1.x (log4j.properties)

```properties
# Console appender
log4j.appender.console=org.apache.log4j.ConsoleAppender
log4j.appender.console.layout=org.apache.log4j.PatternLayout
log4j.appender.console.layout.ConversionPattern=%d{yyyy-MM-dd HH:mm:ss.SSS} [%t] %-5p %c{1} - %m%n

# TCP Socket for Lumberjack
log4j.appender.lumberjack=org.apache.log4j.net.SocketAppender
log4j.appender.lumberjack.remoteHost=localhost
log4j.appender.lumberjack.port=4445
log4j.appender.lumberjack.reconnectionDelay=10000

# Root Logger
log4j.rootLogger=INFO, console, lumberjack
```

> 💡 **Tip**: Configure the TCP port in Lumberjack under *Settings → Connections → TCP* (default: 4445)

---

## 🌐 HTTP Tailing

Lumberjack can incrementally tail remote log endpoints (e.g. Spring Boot Actuator's
`/actuator/logfile`) using HTTP `Range` requests. Only new bytes since the last
poll are transferred — efficient even for large rolling log files.

**Configure** in Lumberjack: *File → Tail HTTP URL…*

- **URL**: e.g. `http://localhost:8080/actuator/logfile`
- **Interval**: seconds between requests (default: **5 seconds**, minimum: 1 second). Polling and tailing share the interval under *Settings → Connections → HTTP*.
- **Headers**: optional auth headers (e.g. `Authorization: Bearer …`)
- **Allow insecure SSL**: skip certificate validation (self-signed dev servers)

Rotation (file shrinks / `Content-Range` jumps backward) is detected
automatically and the offset is reset.

### Example: Spring Boot

```properties
# application.properties
logging.file.name=logs/app.log
management.endpoints.web.exposure.include=logfile
management.endpoint.logfile.external-file=logs/app.log
```

Then point Lumberjack at `http://localhost:8080/actuator/logfile`.

---

## 📁 File Tailing

Lumberjack can live-tail local log files (`fs.watchFile`-based polling, robust
across editors and rotation strategies).

**Configure** in Lumberjack: *File → Tail File…*

- Auto-detects file rotation (truncate / rename) and re-attaches.
- Works with JSON-per-line and plain-text patterns.
- Combine with filter profiles for focused live monitoring.

---

## 🔔 Alert Rules

Define rules that match incoming log entries (by level, message, MDC fields…)
and receive native OS notifications when they fire. Manage rules under
*Settings → Alerts*.

---

## 🔖 Bookmarks

Mark important entries with one click (or `Ctrl/Cmd+D`) and jump between them
via the bookmarks popover in the toolbar. Bookmarks survive filter changes.

---

## 🌍 Internationalization

Lumberjack ships with German (`de`) and English (`en`) translations.
Switch the UI language under *Settings → General → Language*. Both Electron menus and
renderer UI are localized.

Settings are grouped into **General**, **Appearance**, **Connections**,
**Logging**, and **Advanced**. General contains language and updates;
Advanced contains the memory limit and feature controls. The dialog uses
macOS-inspired controls, keyboard category navigation, visible focus indicators,
and system preferences for contrast and reduced motion. The existing
Save/Cancel flow remains unchanged; language, window permissions, and feature
controls retain their immediate-apply behavior.

---

### Filter Examples

```
error|warn           → Messages containing "error" OR "warn"
service&timeout      → Messages containing "service" AND "timeout"
QcStatus&!CB23       → "QcStatus", but NOT "CB23"
```

---

## 🚀 Quick Start

### Prerequisites
- Node.js >=22.22.1 for development (see `package.json`)
- npm

### Installation

#### macOS (Homebrew)

```bash
brew tap moxbo/tap
brew install --cask lumberjack
```

#### macOS / Windows / Linux (Manual)

Download the latest release from [GitHub Releases](https://github.com/moxbo/lumberjack/releases/latest):
- **macOS**: `Lumberjack-x.x.x-arm64.dmg` or `Lumberjack-x.x.x-x64.dmg`
- **Windows x64**: `Lumberjack-x.x.x-x64-setup.exe` for installation and in-app updates; `Lumberjack-x.x.x-x64-portable.exe` or `Lumberjack-x.x.x-x64-win.zip` to run without installing.
- **Linux**: `Lumberjack-x.x.x.AppImage`

### Development

```bash
# Install dependencies
npm install

# Start development mode
npm run dev

# Run tests
npm test
```

### Build

```bash
# Windows Portable
npm run build:portable:x64

# Windows Installer (NSIS)
npm run build:x64

# macOS DMG
npm run build:mac:dmg
```

Build artifacts are located in `release/build/`.

### Installation

> ⚠️ **Note:** On first launch, you may see a security warning because the app is not signed with an Apple Developer certificate.
>
> **macOS** (if you see "damaged or incomplete" message):
> ```bash
> # Open Terminal and run:
> xattr -cr /Applications/Lumberjack.app
> # Or for DMG files in the Downloads folder:
> xattr -cr ~/Downloads/Lumberjack*.dmg
> ```
> Alternatively: Right-click → "Open" → Confirm "Open"
>
> **Windows**: Click "More info" → "Run anyway"
>
> See [Troubleshooting](docs/user/TROUBLESHOOTING_AND_FAQ.md) for more details.

---

## 📦 Project Structure

```
lumberjack/
├── src/
│   ├── main/         # Electron Main Process
│   └── renderer/     # React/Preact UI
├── assets/           # Icons (ico, icns)
├── docs/             # Documentation
├── scripts/          # Build & Test Scripts
└── release/          # Build Output
```

---

## 📖 Documentation

Full documentation is available in the [`docs/`](docs/INDEX.md) folder:

| Topic | Document |
|-------|----------|
| **Overview** | [docs/INDEX.md](docs/INDEX.md) |
| **Deployment** | [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md) |
| **Troubleshooting** | [docs/user/TROUBLESHOOTING_AND_FAQ.md](docs/user/TROUBLESHOOTING_AND_FAQ.md) |
| **Performance** | [docs/developer/PERFORMANCE.md](docs/developer/PERFORMANCE.md) |
| **Architecture** | [docs/developer/ARCHITECTURE_DECISION.md](docs/developer/ARCHITECTURE_DECISION.md) |

---

## ⚡ Performance

**In the app:** Under **Settings → Advanced**, enable **Measure filter performance** and save. Filter your own logs, then return to the same panel to see the latest run, medians, or **Export measurements as JSON**. Recording is off by default. The last 100 completed runs are local to the window; disabling recording clears them. The report contains counts and timings, not logs, search terms or paths. [Metric definitions](docs/developer/PERFORMANCE.md#live-filter-measurements).

**For development:** Run `npm ci` and `npm run perf:board` for a reproducible synthetic filter benchmark, or launch **Filter performance board** under GitHub Actions. [Scenarios, PR opt-in and results](docs/developer/PERFORMANCE.md#opt-in-filter-performance-board).

- **Cold Start**: < 2 seconds
- **Warm Start**: < 0.3 seconds
- **Bundle Size**: 38 KB (12 KB gzipped)
- **Virtual Scrolling**: 100,000+ entries @ 60 FPS

### Production-Ready Features

- ✅ Adaptive Batch Processing
- ✅ Non-blocking File I/O
- ✅ Circuit Breaker Pattern
- ✅ Health Monitoring
- ✅ Rate Limiting

---

## 🔧 Troubleshooting

### Finding Logs

| OS | Path |
|----|------|
| Windows | `%APPDATA%\Lumberjack\logs\main.log` |
| macOS | `~/Library/Logs/Lumberjack/main.log` |
| Linux | `~/.config/Lumberjack/logs/main.log` |

### Common Issues

| Problem | Solution |
|---------|----------|
| Icon not visible | Run `npm run icon:generate`, then rebuild |
| App hangs | Check logs, run `npm run diagnose:memory` |
| Slow startup | See [Performance docs](docs/developer/PERFORMANCE.md) |

More information: [Troubleshooting Guide](docs/user/TROUBLESHOOTING_AND_FAQ.md)

---

## 🛠️ Development

### Available Scripts

```bash
npm run dev          # Development mode
npm run build        # Production build
npm test             # Run tests
npm run lint         # Check code
npm run lint:fix     # Auto-fix code issues
npm run format       # Format code
npm run icon:generate # Regenerate icons
npm run diagnose:memory # Memory diagnostics
```

### Release Workflow

The version is automatically determined from Git tags:

```bash
# 1. Create tag (version without "v" is used in the app)
git tag v1.0.5

# 2. Push
git push && git push --tags

# 3. Build (version is automatically taken from tag)
npm run build:portable:x64  # Windows
npm run build:mac:dmg       # macOS
```

**Version Logic:**
- **Exact tag on HEAD**: `v1.0.5` → Version `1.0.5`
- **Commits after tag**: `v1.0.5` + 3 commits → Version `1.0.5-dev.3`
- **Environment variable**: `RELEASE_VERSION=1.2.0` overrides all

### Architecture

- **Main Process**: Electron, TCP Server, File I/O
- **Renderer Process**: Preact, Virtual Scrolling
- **IPC**: Structured communication via contextBridge

---

## 📄 License

[MIT](LICENSE) © Moritz Bohm

---

## 🤝 Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

Quick guide:
1. Fork the repository
2. Create feature branch: `git checkout -b feature/amazing-feature`
3. Commit: `git commit -m 'Add amazing feature'`
4. Push: `git push origin feature/amazing-feature`
5. Open a Pull Request

---

## 🔒 Security

Found a security vulnerability? See [SECURITY.md](SECURITY.md).
