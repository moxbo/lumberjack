# Contributing to Lumberjack

Bug reports, ideas and pull requests are welcome. For larger features, please open an issue first so we can agree on the approach.

## Set up the project

You need Git and Node.js 22.22.1 or later, including npm.

```bash
git clone https://github.com/moxbo/lumberjack.git
cd lumberjack
npm install
npm run dev
```

The [architecture overview](docs/developer/ARCHITECTURE.md) explains how the app is put together. If you change log storage, search or live sources, also read the [renderer hooks guide](src/hooks/README.md).

## Make a change

1. Create a branch, for example `feature/my-feature` or `fix/my-bug`.
2. Add tests for new behavior and fixed bugs.
3. Run `npm run lint` and `npm test`.
4. Open a pull request against `main` and fill in the template.

A pre-commit hook runs ESLint and Prettier on staged TypeScript files and Prettier on JSON, CSS and HTML. Markdown files are not formatted automatically.

### Commit messages

We use [Conventional Commits](https://www.conventionalcommits.org/), because the changelog is generated from them:

```text
feat(filters): save filter profiles
fix(tcp): keep the last line when a client disconnects
docs: describe the HTTP tail
```

Common types are `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `ci` and `chore`. `chore` commits do not appear in the changelog.

### Code conventions

With Preact 11, import `createPortal`, event types and `CSSProperties` from `preact`. Only JSX-specific types such as `JSX.Element` remain in `JSX`.

- DOM refs must include `null`, for example `RefObject<HTMLInputElement | null>`.
- Function components accept `ref` as a prop without `forwardRef`.
- Give CSS lengths a unit (`height: "32px"`). `opacity`, `zIndex` and similar values stay numeric.
- Use `onFocusIn` and `onFocusOut` for delegated focus handling. Native `focus` and `blur` events do not bubble.

## Tests

| Command | What it covers |
| --- | --- |
| `npm test` | Unit tests |
| `npm run test:coverage` | Unit tests with coverage report |
| `npm run test:integration` | Elasticsearch and OpenSearch in containers; needs Docker |
| `npm run test:smoke` | Script-based checks for parsers, filters and services |
| `npm run test:e2e` | Builds the app and runs the Electron tests; needs a display |
| `npx tsc -p tsconfig.json --noEmit` | Type check |

To run a single test file, use `npx vitest run src/utils/__tests__/msgFilter.test.ts` or `npx playwright test tests/e2e/settings.spec.ts`. Playwright tests need a current build, so run `npm run build:prod` first.

CI also runs the desktop test below against the built app. It uses a temporary profile and checks import, filters, exported files and saved settings:

```bash
npm run build
npx --no-install playwright test tests/e2e/refactored-data-flow.spec.ts
```

On Linux without a display, prefix the second command with `xvfb-run -a`. Performance measurements are described in [PERFORMANCE.md](docs/developer/PERFORMANCE.md).

## Builds

| Command | Result |
| --- | --- |
| `npm run build:x64` | Windows installer |
| `npm run build:portable:x64` | Windows portable EXE |
| `npm run build:mac:dmg` | macOS DMG and ZIP |
| `npm run build` | Runtime files and release manifest, without packaging |
| `npm run build:prod` | Runtime files only |
| `npm run build:electron` | Electron bundles without the renderer |

Packages end up in `release/build/`. Their version comes from `RELEASE_VERSION`, otherwise from the Git tag on the current commit. After a stable tag, builds are named `<version>-dev.<commits>`; in all other cases the version in `package.json` applies.

## Dependency updates

```bash
npx npm-check-updates --upgrade --reject typescript
npm update
```

Commit `package.json` and `package-lock.json` together and check `overrides` as well. TypeScript stays on 6.0.x until `@typescript-eslint/parser` supports TypeScript 7; do not bypass this with `--force` or `--legacy-peer-deps`. Never edit `release/app/package.json` by hand, because `npm run prepack:app` generates it.

To review updates before installing them, use the [ncu-review Copilot skill](.github/skills/ncu-review/SKILL.md).

## Releases

Releases follow [Semantic Versioning](https://semver.org). The helper script does all the work:

```bash
npm run release -- 1.4.0-beta.1   # beta
npm run release -- 1.4.0-rc.1     # release candidate
npm run release -- 1.4.0          # stable
```

It checks the working tree, updates the version and `CHANGELOG.md`, creates commit and tag, and pushes both after you confirm. The pushed tag starts the release workflow.

Publish a release candidate before each stable version and leave the code unchanged in between. The script warns you if a stable release contains commits that no beta or release candidate included.

Beta and RC versions get their own changelog entry. A stable entry collects **all** changes since the last stable version.

| Command | Purpose |
| --- | --- |
| `npm run changelog:since-stable` | Preview the changes for the next stable release |
| `npm run changelog:unreleased` | Preview the changes since the last tag |
| `npm run changelog:next -- v1.4.0` | The same preview under a version heading |
| `npm run release:notes` | Print the notes of the latest version |

### Required checks

The release workflow builds and publishes only if CI and the integration tests passed for the exact commit of the tag. This covers linting, type check, unit tests on Ubuntu, Windows and macOS, the desktop test and the container tests.

- Successful push or manual runs for the same commit are reused. Pull request runs are not, because they may have tested a merge commit.
- The latest run counts. The workflow waits up to 40 minutes for a running one. A failed, cancelled or skipped check stops the release, even if an older run succeeded.
- If no run appears within 30 seconds, the workflow starts the missing one itself.
- API errors stop the release.
- Promoting an existing pre-release goes through the same checks but reuses its files.

If a check fails, the prepared draft stays unpublished.

### Windows packages

The workflow builds installer and portable EXE from the same application files. The ZIP leaves out `resources/app-update.yml` and the installer's elevation helper. That update file is how the app recognizes an installed version, so it must stay in the installer.

Before publication, a fresh Windows machine downloads the new installer and the previous stable version. It verifies name, version, size, checksum and blockmap. Then it installs the old version, saves a setting, upgrades, checks that version and setting are correct, repeats the upgrade the way the app does it (without any click, followed by a restart), and uninstalls. Without a previous version to compare, or if any step fails, nothing is published.

Only versioned packages, blockmaps and the update manifests (`latest.yml`, `latest-mac.yml`) may be part of a release. Remove files such as `builder-debug.yml` before promoting an older pre-release.

`npm run release:win` and `npm run release:mac` upload local builds to a **draft**, not to a public release. Signing is described in the [code signing guide](docs/developer/CODE_SIGNING_GUIDE.md#windows-release-signing).

## License

By contributing, you agree that your work is licensed under the [MIT License](LICENSE).
