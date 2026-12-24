# Security

## Supported versions

Security fixes go into the [latest release](https://github.com/moxbo/lumberjack/releases/latest). Older versions do not receive separate updates.

## Report a vulnerability

Please do not describe vulnerabilities in public issues.

1. Open the repository's [Security tab](https://github.com/moxbo/lumberjack/security) and choose **Report a vulnerability**.
2. If that button is not available, open an issue that only asks for a private contact. Leave out all technical details.

Helpful information for the report:

- the affected version and operating system
- steps to reproduce the problem, with a proof of concept if you have one
- what an attacker could achieve
- the affected code, if you know it

You will be credited in the disclosure if you wish.

## What to know when using Lumberjack

**TCP receiver:** The TCP server is off until you start it. It then listens on all network interfaces, without encryption or authentication. Anyone who can reach the port can send log entries. Use it only on trusted networks or restrict the port with a firewall.

**Certificate checks:** HTTP sources and Elasticsearch can skip certificate validation. This makes the connection vulnerable to interception, so use it only for test systems.

**Credentials:** The Elasticsearch password is encrypted with the operating system's credential protection. If the system offers none, Lumberjack uses AES-256-GCM with a key derived from a local path. That fallback does not protect against someone who can read your files. The `Authorization` header of an HTTP tail is currently saved unencrypted in `settings.json`, so prefer short-lived tokens with read-only access.

**Log contents:** Logs often contain personal or confidential data. Lumberjack stores loaded entries on disk while you work with them. The [privacy policy](docs/PRIVACY.md) explains where and for how long.

**Downloads:** Install only files from [GitHub Releases](https://github.com/moxbo/lumberjack/releases). macOS builds are not notarized, and Windows builds may be unsigned.

**Telemetry:** Lumberjack sends no usage data or crash reports.
