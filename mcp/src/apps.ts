/**
 * Apps: what's on the launcher, what each is called, and which one the agent means.
 *
 * `cmd package query-activities` lists every launcher entry with its package, activity,
 * label resource and APK path. Labels come from the APK (see arsc.ts) when they can be read
 * cheaply; otherwise from a short table of well-known apps, then from the package name.
 */
import { fold } from "./uitree.js";

export interface LauncherEntry {
  pkg: string;
  /** "pkg/.Activity", for `am start -n`. */
  component: string;
  /** The activity's own label resource, else the app's. 0 when there is none. */
  labelRes: number;
  /** A label written straight into the manifest, when the app has one. */
  inlineLabel?: string;
  sourceDir?: string;
}

export interface App {
  pkg: string;
  label: string;
  component?: string;
  /** Where the label came from: the APK, a well-known name, or a guess from the package. */
  labelSource: "apk" | "known" | "package";
}

/**
 * Parses `cmd package query-activities -a android.intent.action.MAIN -c android.intent.category.LAUNCHER`
 * (the long form, not --brief). One block per "Activity #N:"; inside it an ActivityInfo and then an
 * ApplicationInfo, each with packageName, labelRes, nonLocalizedLabel; sourceDir is the app's.
 */
export function parseLauncherActivities(out: string): LauncherEntry[] {
  const entries: LauncherEntry[] = [];
  const blocks = out.split(/^\s*Activity #\d+:\s*$/m).slice(1);
  for (const block of blocks) {
    const appAt = block.search(/^\s*ApplicationInfo:\s*$/m);
    const activityPart = appAt >= 0 ? block.slice(0, appAt) : block;
    const appPart = appAt >= 0 ? block.slice(appAt) : "";
    const name = /^\s*name=(\S+)/m.exec(activityPart)?.[1];
    const pkg = /^\s*packageName=(\S+)/m.exec(activityPart)?.[1] ?? /^\s*packageName=(\S+)/m.exec(appPart)?.[1];
    if (!pkg || !name) continue;
    const label = (part: string) => {
      const m = /labelRes=0x([0-9a-fA-F]+)\s+nonLocalizedLabel=(.*?)\s+icon=/m.exec(part);
      if (!m) return { res: 0, inline: undefined };
      const inline = m[2] === "null" ? undefined : m[2].trim() || undefined;
      return { res: parseInt(m[1], 16), inline };
    };
    const own = label(activityPart);
    const app = label(appPart);
    const labelRes = own.res || app.res;
    const inlineLabel = own.inline ?? (own.res ? undefined : app.inline);
    const sourceDir = /^\s*sourceDir=(\S+)/m.exec(appPart)?.[1];
    const cls = name.startsWith(pkg + ".") ? name.slice(pkg.length) : name;
    if (entries.some((e) => e.pkg === pkg)) continue; // one entry per app: the first is the main one
    entries.push({ pkg, component: `${pkg}/${cls}`, labelRes, inlineLabel, sourceDir });
  }
  return entries;
}

/** Well-known apps whose package doesn't say their name. Label -> packages, most likely first. */
export const KNOWN_APPS: Record<string, string[]> = {
  "Play Store": ["com.android.vending"],
  Gmail: ["com.google.android.gm"],
  Google: ["com.google.android.googlequicksearchbox"],
  Phone: ["com.google.android.dialer", "com.samsung.android.dialer", "com.android.dialer", "com.oplus.dialer", "com.android.contacts"],
  Messages: ["com.google.android.apps.messaging", "com.samsung.android.messaging", "com.android.mms"],
  Files: ["com.google.android.apps.nbu.files", "com.google.android.documentsui", "com.android.documentsui", "com.sec.android.app.myfiles"],
  Clock: ["com.google.android.deskclock", "com.android.deskclock", "com.sec.android.app.clockpackage"],
  Calculator: ["com.google.android.calculator", "com.android.calculator2", "com.sec.android.app.popupcalculator"],
  Camera: ["com.android.camera2", "com.google.android.GoogleCamera", "com.sec.android.app.camera", "com.oplus.camera"],
  Gallery: ["com.sec.android.gallery3d", "com.miui.gallery", "com.coloros.gallery3d", "com.android.gallery3d"],
  Drive: ["com.google.android.apps.docs"],
  "Google Pay": ["com.google.android.apps.nbu.paisa.user", "com.google.android.apps.walletnfcrel"],
  Wallet: ["com.google.android.apps.walletnfcrel"],
  "YouTube Music": ["com.google.android.apps.youtube.music"],
  Meet: ["com.google.android.apps.tachyon", "com.google.android.apps.meetings"],
  Keep: ["com.google.android.keep"],
  Gemini: ["com.google.android.apps.bard"],
  X: ["com.twitter.android"],
  Twitter: ["com.twitter.android"],
  Threads: ["com.instagram.barcelona"],
  Facebook: ["com.facebook.katana"],
  Messenger: ["com.facebook.orca"],
  Teams: ["com.microsoft.teams"],
  Outlook: ["com.microsoft.office.outlook"],
  Amazon: ["in.amazon.mShop.android.shopping", "com.amazon.mShop.android.shopping"],
  "Prime Video": ["com.amazon.avod.thirdpartyclient"],
  Netflix: ["com.netflix.mediaclient"],
  Contacts: ["com.google.android.contacts", "com.samsung.android.app.contacts", "com.android.contacts"],
  Settings: ["com.android.settings"],
};

const PACKAGE_NOISE = new Set([
  "com", "org", "net", "in", "io", "app", "apps", "android", "google", "co", "www", "mobile", "client", "main",
  "launcher", "activity", "free", "pro", "lite", "user", "sec", "samsung", "oplus", "coloros", "miui", "huawei",
]);

/** A readable name from a package: "com.spotify.music" -> "Spotify Music"; "com.whatsapp" -> "Whatsapp". */
export function labelFromPackage(pkg: string): string {
  const parts = pkg.split(".").filter((p) => p && !PACKAGE_NOISE.has(p.toLowerCase()));
  const words = (parts.length ? parts : [pkg.split(".").pop() ?? pkg]).slice(-2);
  return words
    .map((w) => w.replace(/[_-]+/g, " "))
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/** The well-known label for a package, if it's in the table. */
export function knownLabel(pkg: string): string | undefined {
  for (const [label, pkgs] of Object.entries(KNOWN_APPS)) if (pkgs.includes(pkg)) return label;
  return undefined;
}

export function looksLikePackage(name: string): boolean {
  return /^[a-zA-Z][\w]*(\.[a-zA-Z0-9_]+)+$/.test(name.trim());
}

export type Resolution =
  | { kind: "found"; app: App; how: string }
  | { kind: "ambiguous"; candidates: App[] }
  | { kind: "none"; suggestions: App[] };

/**
 * Which installed app the agent means by [query]: a package name, a label, a well-known name,
 * or a word from the package. Case, accents and punctuation are ignored. Ties between apps at
 * the best score are ambiguous, unless one is an exact label match.
 */
export function resolveApp(query: string, apps: App[]): Resolution {
  const raw = query.trim();
  const q = norm(raw);
  if (!q) return { kind: "none", suggestions: [] };
  const exactPkg = apps.find((a) => a.pkg.toLowerCase() === raw.toLowerCase());
  if (exactPkg) return { kind: "found", app: exactPkg, how: "package name" };

  const knownPkgs = Object.entries(KNOWN_APPS)
    .filter(([label]) => norm(label) === q)
    .flatMap(([, pkgs]) => pkgs);

  const scored = apps.map((app) => {
    const label = norm(app.label);
    const words = fold(app.label).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(norm);
    const segments = app.pkg.toLowerCase().split(".").map(norm);
    let score = 0;
    let how = "";
    const hit = (s: number, h: string) => {
      if (s > score) {
        score = s;
        how = h;
      }
    };
    if (label === q) hit(100, "name");
    const known = knownPkgs.indexOf(app.pkg);
    if (known >= 0) hit(95 - known, "well-known name");
    if (label.startsWith(q)) hit(80, "name starts with it");
    if (words.includes(q)) hit(75, "word in the name");
    if (segments.includes(q)) hit(72, "part of the package name");
    if (q.length >= 3 && label.includes(q)) hit(60, "name contains it");
    if (q.length >= 4 && segments.some((s) => s.includes(q))) hit(50, "package name contains it");
    if (q.length >= 4 && q.includes(label) && label.length >= 4) hit(40, "name is part of it");
    return { app, score, how };
  });

  const ranked = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score || a.app.label.localeCompare(b.app.label));
  if (ranked.length === 0) {
    return { kind: "none", suggestions: closest(q, apps) };
  }
  const best = ranked[0];
  const tied = ranked.filter((r) => r.score === best.score);
  if (tied.length > 1 && best.score < 100) return { kind: "ambiguous", candidates: tied.map((t) => t.app) };
  return { kind: "found", app: best.app, how: best.how };
}

/** Lowercase, no accents, letters and digits only: "Wi‑Fi Calling" -> "wificalling". */
export function norm(s: string): string {
  return fold(s).replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Up to five apps that share the most letters with the query, as a hint when nothing matched. */
function closest(q: string, apps: App[]): App[] {
  const grams = (s: string) => new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)));
  const qg = grams(q);
  if (qg.size === 0) return [];
  return apps
    .map((app) => {
      const g = grams(norm(app.label));
      let shared = 0;
      qg.forEach((x) => g.has(x) && shared++);
      return { app, s: shared / qg.size };
    })
    .filter((x) => x.s >= 0.34)
    .sort((a, b) => b.s - a.s)
    .slice(0, 5)
    .map((x) => x.app);
}

/** One line per app, sorted by name: `Play Store — com.android.vending`. */
export function formatApps(apps: App[]): string {
  return [...apps]
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }))
    .map((a) => `${a.label} — ${a.pkg}`)
    .join("\n");
}
