// WeeSubby Pro bought inside the iPhone app, through Apple (StoreKit) via RevenueCat.
// Only used when isNativeApp is true. The plugin is loaded on demand so the
// website bundle doesn't include it.
//
// The contractor's Supabase user id is their RevenueCat app user id, so the
// revenuecat-webhook function knows whose plan to switch to Pro.

// RevenueCat's public Apple SDK key. Public by design (it ships inside the app);
// it can only read prices and start purchases, never change anything server-side.
const REVENUECAT_APPLE_KEY = "appl_hDbJOUCdyybuvGqUECUTSpbvnby";

// Where Apple lets people cancel or change App Store subscriptions.
export const APPLE_MANAGE_SUBSCRIPTIONS_URL = "https://apps.apple.com/account/subscriptions";

let configuredFor = null; // the user id RevenueCat is logged in as (null = nobody / anonymous)
let ready = null;         // promise of the wrapped plugin

// RevenueCat calls run one at a time, so signing in and loading prices at the
// same moment can't both try to set RevenueCat up.
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn);
  queue = run.catch(() => {});
  return run;
}

async function plugin() {
  ready ||= (async () => {
    const [{ Capacitor }, { Purchases }] = await Promise.all([
      import("@capacitor/core"),
      import("@revenuecat/purchases-capacitor"),
    ]);
    if (!Capacitor.isPluginAvailable("Purchases")) {
      throw new Error("In-app purchases aren't available in this version of the app. Update WeeSubby from the App Store.");
    }
    // Wrapped on purpose: the plugin is a Proxy that answers "then" (see nativePush.js).
    return { P: Purchases };
  })().catch(err => { ready = null; throw err; });
  return ready;
}

// Signs RevenueCat in as this WeeSubby user (configuring it the first time).
// userId null: just make sure RevenueCat is set up, so prices can be shown to
// people who haven't signed in yet. Nothing can be bought until they sign in.
function signedIn(userId) {
  return serial(async () => {
    const { P } = await plugin();
    const { isConfigured } = await P.isConfigured();
    if (!isConfigured) {
      await P.configure(userId ? { apiKey: REVENUECAT_APPLE_KEY, appUserID: userId } : { apiKey: REVENUECAT_APPLE_KEY });
      configuredFor = userId;
    } else if (userId && configuredFor !== userId) {
      await P.logIn({ appUserID: userId });
      configuredFor = userId;
    }
    return { P }; // wrapped: the plugin is a Proxy that answers "then" (see plugin())
  });
}

// Called when the WeeSubby user changes, so purchases are never credited to the
// wrong account. userId null = signed out.
export async function syncPurchasesUser(userId) {
  try {
    if (userId) { await signedIn(userId); return; }
    await serial(async () => {
      if (!configuredFor) return;
      const { P } = await plugin();
      configuredFor = null;
      await P.logOut();
    });
  } catch (err) {
    console.error("RevenueCat sign-in sync failed:", err);
  }
}

// Apple's prices for this person's country (userId may be null when signed out), e.g.
// { monthly: { pkg, price: "$49.99" }, yearly: { pkg, price: "$399.99" } }.
// Either can be null if it isn't set up in App Store Connect / RevenueCat yet.
export async function loadAppleProOffer(userId) {
  // Never leave the Pricing page waiting forever: give up after 20 seconds with a reason.
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("Timed out waiting for the App Store prices.")), 20000);
  });
  try {
    return await Promise.race([readOffer(userId), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function readOffer(userId) {
  const { P } = await signedIn(userId);
  const { current, all: offerings } = await P.getOfferings();
  if (!current) {
    const names = Object.keys(offerings || {});
    return { monthly: null, yearly: null, reason: names.length ? `No current offering (found: ${names.join(", ")}).` : "RevenueCat returned no offerings: the App Store products couldn't be loaded." };
  }
  const all = current.availablePackages || [];
  const monthly = current.monthly || all.find(p => p.packageType === "MONTHLY") || null;
  const yearly = current.annual || all.find(p => p.packageType === "ANNUAL") || null;
  const wrap = pkg => (pkg ? { pkg, price: pkg.product.priceString } : null);
  const reason = monthly || yearly ? null : `Offering "${current.identifier}" has no App Store packages (${all.length} found).`;
  return { monthly: wrap(monthly), yearly: wrap(yearly), reason };
}

// A short, readable reason from a RevenueCat / StoreKit error, for troubleshooting.
export function purchasesErrorText(err) {
  const parts = [err?.readableErrorCode || err?.code, err?.message, err?.underlyingErrorMessage]
    .filter(Boolean).map(String);
  return [...new Set(parts)].join(" · ") || String(err);
}

const cancelled = err => err?.userCancelled === true || String(err?.code) === "1" || /cancel/i.test(err?.message || "");

// Shows Apple's purchase sheet. Returns "purchased" or "cancelled"; throws on errors.
export async function buyApplePro(userId, pkg) {
  if (!userId) throw new Error("Sign in to subscribe.");
  const { P } = await signedIn(userId);
  try {
    await P.purchasePackage({ aPackage: pkg });
    return "purchased";
  } catch (err) {
    if (cancelled(err)) return "cancelled";
    throw new Error(err?.message || "Apple couldn't complete the purchase. Please try again.");
  }
}

// "Restore Purchases": re-links an App Store subscription already bought with this
// Apple ID. Returns true if an active subscription was found.
export async function restoreApplePurchases(userId) {
  if (!userId) throw new Error("Sign in to restore purchases.");
  const { P } = await signedIn(userId);
  const { customerInfo } = await P.restorePurchases();
  return Object.keys(customerInfo?.entitlements?.active || {}).length > 0;
}
