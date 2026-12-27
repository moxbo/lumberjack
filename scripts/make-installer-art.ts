/*
  Creates the images of the Windows installer and the macOS DMG in assets/.
  The sizes are fixed by NSIS (BMP) and by build.dmg.window in package.json.
*/
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp, { type Sharp } from "sharp";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const assets = path.join(root, "assets");
const logo = path.join(root, "images", "lumberjack_v4_dark_1024.png");
const FONT = "Segoe UI, Helvetica Neue, Helvetica, Arial, sans-serif";

/** Growth rings, the motif of the app icon. */
function rings(
  cx: number,
  cy: number,
  step: number,
  count: number,
  color: string,
  opacity: number,
): string {
  return Array.from({ length: count }, (_, i) => {
    const wobble = 1 + (i % 3) * 0.012;
    return `<ellipse cx="${cx}" cy="${cy}" rx="${(i + 1) * step * wobble}" ry="${(i + 1) * step}" fill="none" stroke="${color}" stroke-width="${i % 2 ? step * 0.12 : step * 0.3}" opacity="${opacity}"/>`;
  }).join("");
}

async function render(
  width: number,
  height: number,
  scale: number,
  svg: string,
  icon?: { x: number; y: number; size: number },
): Promise<Sharp> {
  const background = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}">${svg}</svg>`,
  );
  const layers = icon
    ? [
        {
          input: await sharp(logo)
            .resize(icon.size * scale, icon.size * scale)
            .toBuffer(),
          left: icon.x * scale,
          top: icon.y * scale,
        },
      ]
    : [];
  return sharp(background).composite(layers).flatten({ background: "#ffffff" });
}

/** NSIS only reads uncompressed BMP files, which sharp cannot write. */
async function writeBmp(name: string, image: Sharp): Promise<void> {
  const { data, info } = await image
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const stride = Math.ceil((info.width * 3) / 4) * 4;
  const bmp = Buffer.alloc(54 + stride * info.height);
  bmp.write("BM");
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(info.width, 18);
  bmp.writeInt32LE(info.height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(stride * info.height, 34);
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const from = (y * info.width + x) * 3;
      const to = 54 + (info.height - 1 - y) * stride + x * 3;
      bmp[to] = data[from + 2]!;
      bmp[to + 1] = data[from + 1]!;
      bmp[to + 2] = data[from]!;
    }
  }
  fs.writeFileSync(path.join(assets, name), bmp);
}

await writeBmp(
  "installerSidebar.bmp",
  await render(
    164,
    314,
    1,
    `<defs>
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#fbf3e7"/>
        <stop offset="1" stop-color="#e9cfa9"/>
      </linearGradient>
    </defs>
    <rect width="164" height="314" fill="url(#bg)"/>
    ${rings(150, 306, 17, 10, "#b07e4a", 0.28)}
    <text x="82" y="158" text-anchor="middle" font-family="${FONT}" font-size="21" font-weight="700" fill="#212830">Lumberjack</text>
    <text x="82" y="177" text-anchor="middle" font-family="${FONT}" font-size="11.5" fill="#7a4a21">Log Viewer</text>`,
    { x: 34, y: 34, size: 96 },
  ),
);

await writeBmp(
  "installerHeader.bmp",
  await render(150, 57, 1, `<rect width="150" height="57" fill="#ffffff"/>`, {
    x: 97,
    y: 5,
    size: 46,
  }),
);

for (const [suffix, scale] of [
  ["", 1],
  ["@2x", 2],
] as const) {
  const image = await render(
    600,
    380,
    scale,
    `<defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#fdf8f0"/>
        <stop offset="1" stop-color="#f0dcbf"/>
      </linearGradient>
    </defs>
    <rect width="600" height="380" fill="url(#bg)"/>
    ${rings(600, 380, 26, 9, "#b07e4a", 0.2)}
    <text x="300" y="66" text-anchor="middle" font-family="${FONT}" font-size="27" font-weight="700" fill="#212830">Lumberjack</text>
    <g fill="none" stroke="#b07e4a" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M262 200h74"/>
      <path d="M318 182l18 18-18 18"/>
    </g>`,
  );
  await image
    .png({ compressionLevel: 9 })
    .toFile(path.join(assets, `dmg-background${suffix}.png`));
}

console.log("Installer images written to", assets);
