import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type App, formatApps, knownLabel, labelFromPackage, looksLikePackage, parseLauncherActivities, resolveApp } from "../src/apps.js";

describe("parsing the launcher's apps", () => {
  const entries = parseLauncherActivities(readFileSync(new URL("./fixtures/launcher-activities.txt", import.meta.url), "utf8"));

  it("finds each app once, with its launch component", () => {
    expect(entries.map((e) => e.pkg)).toEqual([
      "com.android.camera2",
      "com.android.chrome",
      "com.android.settings",
      "com.android.vending",
      "com.google.android.apps.docs",
    ]);
    expect(entries[0].component).toBe("com.android.camera2/com.android.camera.CameraLauncher");
    expect(entries[2].component).toBe("com.android.settings/.Settings");
  });

  it("takes the activity's label resource, else the app's, and the APK path", () => {
    const camera = entries[0];
    expect(camera.labelRes).toBe(0x7f0f0019);
    expect(camera.sourceDir).toBe("/product/app/Camera2/Camera2.apk");
    // Chrome's launcher activity has no label of its own: the app's is used.
    const chrome = entries[1];
    expect(chrome.labelRes).toBe(0x7f1403f6);
    expect(chrome.sourceDir).toMatch(/com\.android\.chrome-.*\/base\.apk$/);
    // Settings' activity has its own label, different from the application's.
    expect(entries[2].labelRes).toBe(0x7f141bd8);
    expect(entries.every((e) => e.inlineLabel === undefined)).toBe(true);
  });

  it("keeps a label written into the manifest", () => {
    const out = `1 activities found:
  Activity #0:
    ActivityInfo:
      name=com.example.Main
      packageName=com.example
      labelRes=0x0 nonLocalizedLabel=Example Notes icon=0x0 banner=0x0
      ApplicationInfo:
        packageName=com.example
        labelRes=0x0 nonLocalizedLabel=null icon=0x7f0d0001 banner=0x0
        sourceDir=/data/app/com.example/base.apk
`;
    const [e] = parseLauncherActivities(out);
    expect(e.inlineLabel).toBe("Example Notes");
    expect(e.component).toBe("com.example/.Main");
  });

  it("answers nothing for output with no activities", () => {
    expect(parseLauncherActivities("No activities found")).toEqual([]);
  });
});

describe("names from packages", () => {
  it("makes a readable name", () => {
    expect(labelFromPackage("com.spotify.music")).toBe("Spotify Music");
    expect(labelFromPackage("com.whatsapp")).toBe("Whatsapp");
    expect(labelFromPackage("in.swiggy.android")).toBe("Swiggy");
    expect(labelFromPackage("com.google.android.apps.maps")).toBe("Maps");
  });

  it("knows the apps whose package doesn't say their name", () => {
    expect(knownLabel("com.android.vending")).toBe("Play Store");
    expect(knownLabel("com.google.android.gm")).toBe("Gmail");
    expect(knownLabel("com.example.nothing")).toBeUndefined();
  });

  it("tells a package name from a label", () => {
    expect(looksLikePackage("com.android.settings")).toBe(true);
    expect(looksLikePackage("Play Store")).toBe(false);
    expect(looksLikePackage("Settings")).toBe(false);
  });
});

describe("resolving what the agent asked for", () => {
  const app = (label: string, pkg: string, labelSource: App["labelSource"] = "apk"): App => ({ label, pkg, labelSource });
  const apps: App[] = [
    app("Settings", "com.android.settings"),
    app("Play Store", "com.android.vending"),
    app("YouTube", "com.google.android.youtube"),
    app("YouTube Music", "com.google.android.apps.youtube.music"),
    app("Clock", "com.google.android.deskclock"),
    app("Gmail", "com.google.android.gm"),
    app("Google", "com.google.android.googlequicksearchbox"),
    app("Phone", "com.google.android.dialer"),
    app("Café Coffee Day", "com.ccd.app"),
    app("Maps", "com.google.android.apps.maps"),
    app("Messages", "com.google.android.apps.messaging"),
    app("Messenger", "com.facebook.orca"),
  ];
  const pick = (q: string, list = apps) => {
    const r = resolveApp(q, list);
    return r.kind === "found" ? r.app.pkg : r.kind;
  };

  it("matches a name exactly, ignoring case and spacing", () => {
    expect(pick("settings")).toBe("com.android.settings");
    expect(pick("  YouTube ")).toBe("com.google.android.youtube");
    expect(pick("playstore")).toBe("com.android.vending");
  });

  it("matches a package name", () => {
    expect(pick("com.google.android.gm")).toBe("com.google.android.gm");
  });

  it("prefers the exact name over a longer one that starts with it", () => {
    expect(pick("YouTube")).toBe("com.google.android.youtube");
    expect(pick("Messages")).toBe("com.google.android.apps.messaging");
  });

  it("ignores accents", () => {
    expect(pick("cafe coffee day")).toBe("com.ccd.app");
  });

  it("finds apps by a well-known name when the label is only a guess", () => {
    const guessed = [app("Vending", "com.android.vending", "package"), app("Gm", "com.google.android.gm", "package")];
    expect(pick("Play Store", guessed)).toBe("com.android.vending");
    expect(pick("Gmail", guessed)).toBe("com.google.android.gm");
  });

  it("finds an app by the start of its name or a word in it", () => {
    expect(pick("Café")).toBe("com.ccd.app");
    expect(pick("coffee")).toBe("com.ccd.app");
  });

  it("uses the package when the name doesn't help", () => {
    expect(pick("deskclock")).toBe("com.google.android.deskclock");
    expect(pick("dialer")).toBe("com.google.android.dialer");
  });

  it("says when a name could be several apps", () => {
    const r = resolveApp("Mess", apps);
    expect(r.kind).toBe("ambiguous");
    if (r.kind === "ambiguous") expect(r.candidates.map((c) => c.label).sort()).toEqual(["Messages", "Messenger"]);
  });

  it("says when nothing matches, with close names", () => {
    const r = resolveApp("Youtub Musik", apps);
    expect(r.kind === "found" ? r.app.label : r.kind).not.toBe("Settings");
    const none = resolveApp("Spotify", apps);
    expect(none.kind).toBe("none");
    expect(resolveApp("", apps).kind).toBe("none");
  });

  it("formats the list sorted by name", () => {
    expect(formatApps([app("b", "x.b"), app("A", "x.a")])).toBe("A — x.a\nb — x.b");
  });
});
