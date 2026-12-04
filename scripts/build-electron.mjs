import { copyFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { build } from "esbuild";

const packagedMain = "release/app/dist/main";
const mainExternals = ["electron", "electron-log/main"];

// Each entry has one CJS bundle; some need a second filename in the packaged layout.
const bundles = [
  {
    entry: "src/main/parsers.ts",
    external: ["electron-log/main", "adm-zip"],
    outputs: {
      parsers: ["src/main/parsers.cjs", `${packagedMain}/parsers.cjs`],
    },
  },
  {
    entry: "src/utils/settings.ts",
    outputs: { settings: ["src/utils/settings.cjs"] },
  },
  ...["main", "ipcHandlers"].map((name) => ({
    entry: `src/main/${name}.ts`,
    external: mainExternals,
    outputs: {
      main: [`${packagedMain}/${name}.js`],
      "main-local": [`dist-main/${name}.cjs`],
    },
  })),
  {
    entry: "preload.ts",
    external: ["electron"],
    outputs: { preload: ["release/app/dist/preload/preload.js"] },
  },
  {
    entry: "src/main/filterProcess.ts",
    outputs: {
      "filter-process": [
        "dist-main/filterProcess.cjs",
        `${packagedMain}/filterProcess.cjs`,
      ],
    },
  },
];

const group = process.argv[2];
if (group && !bundles.some(({ outputs }) => Object.hasOwn(outputs, group))) {
  throw new Error(`Unknown Electron build target: ${group}`);
}
for (const { entry, external, outputs } of bundles) {
  const paths = group ? outputs[group] : Object.values(outputs).flat();
  if (!paths) continue;
  const [outfile, ...copies] = paths;
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: "cjs",
    platform: "node",
    external,
  });
  for (const copy of copies) {
    await mkdir(dirname(copy), { recursive: true });
    await copyFile(outfile, copy);
  }
  console.log(`[build:electron] ${entry} -> ${paths.join(", ")}`);
}
