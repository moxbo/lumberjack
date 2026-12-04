# Contributing to Lumberjack

Thank you for your interest in contributing to Lumberjack! This document describes how you can contribute to the project.

---

## 🚀 Quick Start

```bash
# Clone the repository
git clone https://github.com/moxbo/lumberjack.git
cd lumberjack

# Install dependencies
npm install

# Start development mode
npm run dev
```

### Dependency updates

Use the Node.js version range declared in `package.json`. Update dependencies
with `npx npm-check-updates --upgrade --reject typescript`, then run
`npm update` to refresh the lockfile, including transitive dependencies.
Check `overrides` as well. Retain TypeScript 6.0.x until the stable
`@typescript-eslint/parser` supports TypeScript 7; its current peer range is
`>=4.8.4 <6.1.0`. Do not bypass this constraint with `--force` or
`--legacy-peer-deps`. Commit both `package.json` and `package-lock.json`
together. `npm run prepack:app` regenerates the release manifest from the
root manifest; do not edit `release/app/package.json` manually.

For a review before upgrading, use the [ncu-review Copilot skill](.github/skills/ncu-review/SKILL.md).
Once the skill is on the default branch, assign an issue to Copilot with a prompt such as:
“Use ncu-review to report required migrations and identify workarounds we can remove. Do not modify files.”

---

## 📋 Contribution Workflow

### 1. Create or Find an Issue

- Check if an issue already exists
- For new features: Create an issue and wait for feedback
- For bugs: Create an issue with reproduction steps

### 2. Fork & Branch

```bash
# Create fork (via GitHub UI)
# Then:
git clone https://github.com/YOUR_USERNAME/lumberjack.git
cd lumberjack
git checkout -b feature/my-feature
# or
git checkout -b fix/my-bugfix
```

### 3. Develop

```bash
# Development mode
npm run dev

# Run tests
npm test

# Linting
npm run lint

# Formatting
npm run format
```

### 4. Commit & Push

```bash
git add .
git commit -m "feat: Description of the feature"
git push origin feature/my-feature
```

### 5. Pull Request

- Create PR against `main` branch
- Fill out the PR template
- Wait for CI checks

---

## 📝 Commit Conventions

We use [Conventional Commits](https://www.conventionalcommits.org/):

| Prefix | Usage |
|--------|-------|
| `feat:` | New features |
| `fix:` | Bug fixes |
| `docs:` | Documentation |
| `style:` | Formatting (no code change) |
| `refactor:` | Code refactoring |
| `test:` | Add/modify tests |
| `chore:` | Maintenance, dependencies |

**Examples:**
```
feat: Add TCP listener for real-time logs
fix: Icon now displays correctly in taskbar
docs: Extend README with build instructions
```

> 💡 Commits following this convention are automatically picked up by
> [`git-cliff`](https://git-cliff.org) and grouped into `CHANGELOG.md`
> categories (Added / Fixed / Performance / Changed / …).
> See [Release Workflow](#-release-workflow) below.

---

## 🚢 Release Workflow

This project uses **[Keep a Changelog](https://keepachangelog.com)** + **[Semantic Versioning](https://semver.org)**.
`CHANGELOG.md` is the single source of truth. Pre-Releases (`-beta.N` / `-rc.N`)
get their own version entry; on the next stable release **all commits since the
last stable tag are aggregated** into the new stable entry — including changes
that were never part of any beta.

### Day-to-day

Just write Conventional Commits. The `## [Unreleased]` section in `CHANGELOG.md`
can be regenerated anytime to preview what the next release will contain:

```bash
npm run changelog:unreleased     # Preview Unreleased block (stdout)
npm run changelog:since-stable   # Preview all commits since last STABLE tag
                                  # (= what the next full release will contain)
```

### Cutting a Beta

```bash
# Einfach (empfohlen) — der Helper macht alles:
npm run release -- 1.0.16-beta.1

# Oder manuell:
# 1) Bump version (e.g. 1.0.16-beta.1) in package.json
# 2) Regenerate full CHANGELOG.md and commit
npm run changelog
git add CHANGELOG.md package.json
git commit -m "chore: release 1.0.16-beta.1 [skip ci]"
git tag -a v1.0.16-beta.1 -m "Release 1.0.16-beta.1"
git push origin main
git push origin v1.0.16-beta.1
```

### Cutting a Release Candidate (recommended before every Full Release)

```bash
npm run release -- 1.0.16-rc.1
```

Same as beta, but tagged `vX.Y.Z-rc.1`. The RC must contain exactly the code
intended for the stable release. If no blocker shows up, promote it.

### Cutting a Full / Stable Release

> 🟢 **Best Practice:** Don't release a stable version that contains commits
> not previously shipped in at least a beta or RC. The `scripts/release.sh`
> helper detects this and asks for confirmation.

```bash
# Einfach (empfohlen):
npm run release -- 1.0.16

# Oder manuell:
# 1) Bump version (e.g. 1.0.16) in package.json
# 2) Aggregate all commits since the last stable tag into the new entry
npm run changelog
git add CHANGELOG.md package.json
git commit -m "chore: release 1.0.16 [skip ci]"
git tag -a v1.0.16 -m "Release 1.0.16"
git push origin main
git push origin v1.0.16
```

> ⚠️ **Wichtig:** Tags **explizit** pushen (`git push origin <tag>`).
> `git push --follow-tags` pusht **keine** Tags, wenn der Branch bereits
> up-to-date ist — der Helper macht es richtig.

`npm run release:notes` emits a Markdown snippet suitable for the GitHub Release
body (no header, just the latest version's entries).

### Required Release Checks

Every tag-triggered or manual release requires successful CI and integration
checks before building release artifacts. Lint/format checks, the TypeScript
typecheck, unit tests with coverage on Ubuntu/Windows/macOS, the Electron smoke
test of the production build, and container integration tests
must all succeed. Failed, cancelled, or skipped required checks block both the
release build and publication; a prepared draft is not published.

To run the desktop gate locally, run `npm run build`, then
`npx --no-install playwright test tests/e2e/refactored-data-flow.spec.ts`
(prefix the latter with `xvfb-run -a` on headless Linux). The tests use a fresh
profile and verify file import, filtering, exported contents and settings persistence.

`npm run build` generates the release manifest/resources and calls `build:prod`
once. Use `npm run build:prod` when only runtime bundles are needed, or
`npm run build:electron` for the Electron bundles without the Vite renderer.

The release tag is resolved to an immutable commit SHA, shared by all checks,
release builds, and finalization. Existing tags are released unchanged. Successful
push/manual workflow runs from this repository are reused only for that exact SHA,
after verifying every required job. The latest matching run is authoritative:
pending runs are awaited for up to 40 minutes; failed, cancelled, or skipped checks
block the release rather than falling back to an older success. PR runs are not
reused because they may have tested a merge commit instead.

To handle simultaneous branch/tag pushes, discovery allows 30 seconds for runs to
appear. If no matching run exists, only the missing reusable workflow is executed.
API errors block the release. Manual pre-release promotions use the same gate
before publication, even though they reuse existing artifacts and skip the release
build.

### Windows release artifacts

The Windows job builds x64 NSIS and portable in one electron-builder invocation.
The standalone ZIP uses the same `win-unpacked` files but omits
`resources/app-update.yml` and the installer elevation helper. Keep the update
manifest in NSIS: its presence distinguishes an installed app from a ZIP build.
README screenshots are not runtime assets.

The workflow stages only versioned distribution files, blockmaps and the GitHub
updater manifests (`latest.yml` / `latest-mac.yml`, including for beta and RC).
Missing, empty or unexpected public assets block finalization; build diagnostics
such as `builder-debug.yml` do not belong on a release. Remove any such legacy
extras before promoting an older pre-release. Local `release:win` and
`release:mac` uploads target **drafts**, not public releases.

Before publication (including promotion), a fresh Windows runner downloads
the candidate setup and the most recent **lower stable version** from GitHub.
It checks the referenced EXE name, version, byte size, SHA-512 and blockmap,
then installs the predecessor in a path containing spaces, saves a setting in
the installed app, upgrades without passing the path again, checks the version
and saved setting in the new app, and silently uninstalls. A missing baseline
or a failed upload/check blocks publication rather than skipping the test.
Immediately before publication, the workflow confirms that the release and its
asset IDs and digests are unchanged since the installer check.
For signature enforcement, see the [Windows signing guide](docs/developer/CODE_SIGNING_GUIDE.md#windows-release-signing).

### Quick Reference

| Script                            | Purpose                                                  |
|-----------------------------------|----------------------------------------------------------|
| `npm run release -- X.Y.Z`        | **Helper:** Bump + CHANGELOG + Commit + Tag + Push       |
| `npm run changelog`               | Regenerate full `CHANGELOG.md`                           |
| `npm run changelog:unreleased`    | Preview `[Unreleased]` block                             |
| `npm run changelog:next`          | Preview next version block (uses `package.json` version) |
| `npm run changelog:since-stable`  | Aggregate commits since last **stable** tag              |
| `npm run release:notes`           | Markdown snippet for GitHub Release body                 |

---

## 🧪 Tests

### Run Unit Tests

```bash
npm test
```

### Run E2E Tests

```bash
npm run test:e2e
```

### Run Specific Test Suites

```bash
# Specific test
tsx ./scripts/test-msg-filter.ts
```

---

## 🎨 Code Style

- **TypeScript** for main and renderer process
- **Preact** for UI components
- **ESLint + Prettier** for formatting

With Preact 11, import `createPortal`, event types and `CSSProperties` from
`preact`; only JSX-specific types such as `JSX.Element` remain in `JSX`.
DOM refs must include `null`, for example `RefObject<HTMLInputElement | null>`.
Function components can accept `ref` as a prop without `forwardRef`.
Use explicit units for CSS lengths (`height: "32px"`); do not rely on
`preact/compat` to add `px`. Unitless values such as `opacity` and `zIndex`
remain numeric.
Use `onFocusIn` / `onFocusOut` for delegated focus handling; native `focus`
and `blur` events do not bubble without the compat event mapping.

### Automatic Formatting

```bash
npm run format       # Format all files
npm run lint:fix     # Auto-fix lint errors
```

### Pre-Commit Hooks

Husky automatically runs `lint-staged`:
- `.ts/.tsx` files: ESLint + Prettier
- `.json/.md/.css/.html`: Prettier

---

## 📁 Project Structure

```
lumberjack/
├── src/
│   ├── main/         # Electron Main Process
│   ├── renderer/     # Preact UI
│   ├── services/     # Business Logic
│   ├── types/        # TypeScript Definitions
│   └── utils/        # Utility Functions
├── scripts/          # Build & Test Scripts
├── tests/            # E2E Tests
└── docs/             # Documentation
```

---

## 🔧 Development Setup

### Prerequisites

- Node.js >=22.22.1 (see `package.json`)
- npm 9+
- Git

### IDE Recommendations

- **VS Code** or **WebStorm**
- Recommended Extensions:
  - ESLint
  - Prettier
  - TypeScript

---

## 📖 Helpful Documentation

| Document | Description |
|----------|-------------|
| [docs/INDEX.md](docs/INDEX.md) | Documentation overview |
| [docs/developer/ARCHITECTURE_DECISION.md](docs/developer/ARCHITECTURE_DECISION.md) | Architecture decisions |
| [docs/developer/PERFORMANCE.md](docs/developer/PERFORMANCE.md) | Performance optimizations |

---

## ❓ Questions?

- Issues: [GitHub Issues](https://github.com/moxbo/lumberjack/issues)
- Discussions: [GitHub Discussions](https://github.com/moxbo/lumberjack/discussions)

---

## 📄 License

By submitting a contribution, you agree that your contribution will be licensed under the [MIT License](LICENSE).

---

Thank you for your contributions! 🪓
