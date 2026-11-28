// Renders every logo and icon the website and iPhone app use, from the
// original artwork in brand/. Run after changing any file there:
//   npm run brand
import sharp from "sharp";

const B = "brand";
const P = "public";
const XC = "ios/App/App/Assets.xcassets";
const DARK = [31, 36, 48]; // #1f2430, the site's text colour

// ---------- Header logo ----------
// The artwork's "Wee" and left swoosh are white, which vanish on the white
// header, so those (and only those) are recoloured to the site's dark grey.
// The hat, its highlights and everything orange are left untouched.
async function darkWordmark(src) {
  const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H } = info;
  const out = Buffer.from(data);
  const N = W * H;
  const grey = new Uint8Array(N);
  for (let p = 0; p < N; p++) {
    const i = p * 4;
    if (data[i + 3] < 8) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    grey[p] = Math.max(r, g, b) - Math.min(r, g, b) < 40 && Math.max(r, g, b) > 120 ? 1 : 0;
  }
  // Lettering sits below the hat; the left swoosh is left of it.
  const inZone = p => { const fx = (p % W) / W, fy = Math.floor(p / W) / H; return fy >= 0.53 || fx < 0.275 || (fx < 0.358 && fy < 0.354); };
  // Recolour whole white shapes (letters, swoosh) that lie almost entirely in that
  // zone, so the hat's white highlights are never touched even where they cross it.
  const seen = new Uint8Array(N);
  const stack = new Int32Array(N);
  for (let start = 0; start < N; start++) {
    if (!grey[start] || seen[start]) continue;
    const comp = [];
    let top = 0, inside = 0;
    stack[top++] = start; seen[start] = 1;
    while (top) {
      const p = stack[--top];
      comp.push(p);
      if (inZone(p)) inside++;
      const x = p % W;
      for (const q of [p - 1, p + 1, p - W, p + W]) {
        if (q < 0 || q >= N || seen[q] || !grey[q]) continue;
        if ((q === p - 1 && x === 0) || (q === p + 1 && x === W - 1)) continue;
        seen[q] = 1; stack[top++] = q;
      }
    }
    if (inside / comp.length > 0.9) {
      for (const p of comp) { out[p * 4] = DARK[0]; out[p * 4 + 1] = DARK[1]; out[p * 4 + 2] = DARK[2]; }
    }
  }
  return sharp(out, { raw: { width: W, height: H, channels: 4 } }).trim({ threshold: 10 }).png().toBuffer();
}

const wordmark = await darkWordmark(`${B}/WeeSubby_Print_Transparent.png`);
// Shown about 52px tall; 3x for sharp phone screens.
await sharp(wordmark).resize({ height: 156 }).png({ compressionLevel: 9 }).toFile(`${P}/logo-header.png`);

// ---------- Square icons (hat on black) ----------
const APPLE = `${B}/WeeSubby_Apple_1024.png`;
const square = (size, file) => sharp(APPLE).resize(size, size).removeAlpha().png().toFile(`${P}/${file}`);
await sharp(`${B}/WeeSubby_Favicon_32.png`).resize(32, 32).png().toFile(`${P}/favicon-32.png`);
await square(48, "favicon-48.png");
await square(180, "apple-touch-icon.png");
await square(192, "icon-192.png");
await sharp(`${B}/WeeSubby_GooglePlay_512.png`).resize(512, 512).removeAlpha().png().toFile(`${P}/icon-512.png`);

// Android "maskable" icons get cropped to a circle or squircle, so shrink the
// hat into the safe middle 80%.
for (const size of [192, 512]) {
  const inner = Math.round(size * 0.82);
  const hat = await sharp(APPLE).resize(inner, inner).toBuffer();
  await sharp({ create: { width: size, height: size, channels: 3, background: "#000000" } })
    .composite([{ input: hat, gravity: "center" }]).png().toFile(`${P}/icon-maskable-${size}.png`);
}

// ---------- Link preview (Facebook, texts): 1200x630 on black ----------
const preview = await sharp(`${B}/WeeSubby_Print_Black.png`).trim({ threshold: 20 }).resize({ height: 520, width: 1100, fit: "inside" }).toBuffer();
await sharp({ create: { width: 1200, height: 630, channels: 3, background: "#000000" } })
  .composite([{ input: preview, gravity: "center" }]).png().toFile(`${P}/og-image.png`);

// ---------- iPhone app ----------
// App Store icon: 1024x1024 and opaque (Apple rejects icons with transparency).
await sharp(APPLE).resize(1024, 1024).removeAlpha().png().toFile(`${XC}/AppIcon.appiconset/AppIcon-512@2x.png`);
// Launch screen: the header logo centred on white. Capacitor ships three copies.
const splashLogo = await sharp(wordmark).resize({ width: 1200 }).png().toBuffer();
const splash = await sharp({ create: { width: 2732, height: 2732, channels: 3, background: "#ffffff" } })
  .composite([{ input: splashLogo, gravity: "center" }]).png().toBuffer();
for (const name of ["splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"]) {
  await sharp(splash).toFile(`${XC}/Splash.imageset/${name}`);
}

console.log("Brand assets rendered: header logo, favicons, app icons, link preview, iOS icon and launch screen.");
