// Renders every logo and icon the website and iPhone app use, from the
// original artwork in brand/. Run after changing any file there:
//   npm run brand
import sharp from "sharp";

const B = "brand";
const P = "public";
const XC = "ios/App/App/Assets.xcassets";

// ---------- Header logo ----------
// The logo as designed (transparent, white "Wee"), shown on the navy header band.
const NAVY = "#0f1f3d";
const wordmark = await sharp(`${B}/WeeSubby_Print_Transparent.png`).trim({ threshold: 10 }).png().toBuffer();
// Shown about 56px tall; 3x for sharp phone screens.
await sharp(wordmark).resize({ height: 168 }).png({ compressionLevel: 9 }).toFile(`${P}/logo-header.png`);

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
// Uses the navy App Store artwork, which matches the navy header and launch screen.
await sharp(`${B}/WeeSubby_Navy_Apple_1024.png`).resize(1024, 1024).removeAlpha().png().toFile(`${XC}/AppIcon.appiconset/AppIcon-512@2x.png`);
// Launch screen: the logo centred on navy, like the website header. Capacitor ships three copies.
const splashLogo = await sharp(wordmark).resize({ width: 1200 }).png().toBuffer();
const splash = await sharp({ create: { width: 2732, height: 2732, channels: 3, background: NAVY } })
  .composite([{ input: splashLogo, gravity: "center" }]).png().toBuffer();
for (const name of ["splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"]) {
  await sharp(splash).toFile(`${XC}/Splash.imageset/${name}`);
}

console.log("Brand assets rendered: header logo, favicons, app icons, link preview, iOS icon and launch screen.");
