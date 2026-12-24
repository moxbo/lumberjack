# Third-party licenses

These packages ship with Lumberjack 1.3.0-beta.2, according to `license-checker --production`. All of them use permissive licenses. Electron itself is MIT-licensed; the licenses of its Chromium components are listed in `node_modules/electron/dist/LICENSES.chromium.html`.

| Package | Version | License |
| --- | --- | --- |
| [adm-zip](https://github.com/cthackers/adm-zip) | 0.6.1 | MIT |
| [argparse](https://github.com/nodeca/argparse) | 2.0.1 | Python-2.0 |
| [builder-util-runtime](https://github.com/electron-userland/electron-builder) | 9.7.0 | MIT |
| [debug](https://github.com/debug-js/debug) | 4.4.3 | MIT |
| [electron-log](https://github.com/megahertz/electron-log) | 5.4.4 | MIT |
| [electron-updater](https://github.com/electron-userland/electron-builder) | 6.8.11 | MIT |
| [fs-extra](https://github.com/jprichardson/node-fs-extra) | 10.1.0 | MIT |
| [graceful-fs](https://github.com/isaacs/node-graceful-fs) | 4.2.12 | BlueOak-1.0.0 |
| [js-yaml](https://github.com/nodeca/js-yaml) | 4.3.3 | MIT |
| [jsonfile](https://github.com/jprichardson/node-jsonfile) | 6.2.1 | MIT |
| [lazy-val](https://github.com/develar/lazy-val) | 1.0.5 | MIT |
| [lodash.escaperegexp](https://github.com/lodash/lodash) | 4.1.2 | MIT |
| [lodash.isequal](https://github.com/lodash/lodash) | 4.5.0 | MIT |
| [ms](https://github.com/vercel/ms) | 2.1.3 | MIT |
| [preact](https://github.com/preactjs/preact) | 11.3.0 | MIT |
| [sax](https://github.com/isaacs/sax-js) | 1.8.1 | BlueOak-1.0.0 |
| [semver](https://github.com/npm/node-semver) | 7.7.4 | ISC |
| [tiny-typed-emitter](https://github.com/binier/tiny-typed-emitter) | 2.1.0 | MIT |
| [universalify](https://github.com/RyanZim/universalify) | 2.0.1 | MIT |

The full license texts are in each package's folder under `node_modules`.

After changing production dependencies, run `npm run licenses`. It writes the current list to `docs/THIRD_PARTY_LICENSES.csv`; use it to update this table.
