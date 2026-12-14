/**
 * One Android device, driven with adb only: screenshots (screencap), the UI tree (the helper's
 * Dump, else uiautomator dump), touches and keys (input), apps (cmd package, am), and text
 * (input text, or the helper's clipboard for anything that isn't plain ASCII).
 *
 * Coordinates: everything the agent sees and sends is in the screenshot's pixels, the device's
 * pixels times [scale]. The agent can read a point off the image and tap it; nobody multiplies.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { UserError, deviceFailure, runAdb } from "./adb.js";
import { type App, type LauncherEntry, knownLabel, labelFromPackage, parseLauncherActivities } from "./apps.js";
import { labelFromArsc } from "./arsc.js";
import { scaleFor, shrinkPng } from "./image.js";
import { planTyping, shellQuote } from "./text.js";
import { type CompactScreen, compactScreen } from "./uitree.js";

/** The screenshot's long side, in pixels. 1024 keeps an image near 600 tokens and text readable. */
export const MAX_SIDE = clampInt(process.env.MODE_MCP_MAX_SIDE, 1024, 320, 4096);

/** Where the helper (android/Clip.java, android/Dump.java) lives on the device: the shell user can write here. */
const HELPER_REMOTE = "/data/local/tmp/mode-mcp-helper.dex";
/** Where screen dumps go on the device. */
const UI_XML_REMOTE = "/data/local/tmp/mode-mcp-ui.xml";
/** Labels are read only from resource tables this size or smaller (bigger ones are system apps we know). */
const MAX_ARSC_BYTES = 24 * 1024 * 1024;
/** Time to spend reading labels on one list_apps; the rest use their package name until next time. */
const LABEL_BUDGET_MS = 20_000;

export const KEYS = {
  back: "KEYCODE_BACK",
  home: "KEYCODE_HOME",
  enter: "KEYCODE_ENTER",
  recents: "KEYCODE_APP_SWITCH",
  delete: "KEYCODE_DEL",
  tab: "KEYCODE_TAB",
  escape: "KEYCODE_ESCAPE",
  wakeup: "KEYCODE_WAKEUP",
  notifications: "",
  quick_settings: "",
} as const;
export type KeyName = keyof typeof KEYS;

export interface PowerState {
  asleep: boolean;
  locked: boolean;
}

/** Parses the lines we grep from `dumpsys power` and `dumpsys window`. */
export function parsePowerState(out: string): PowerState {
  return {
    asleep: /mWakefulness=(Asleep|Dozing)/.test(out),
    locked: /(isKeyguardShowing|mShowingLockscreen|isStatusBarKeyguard|mDreamingLockscreen)=true/.test(out),
  };
}

/** "Physical size: 1440x3120" / "Override size: 1080x2340" -> the size in use. */
export function parseWmSize(out: string): { width: number; height: number } | null {
  const pick = /Override size:\s*(\d+)x(\d+)/.exec(out) ?? /Physical size:\s*(\d+)x(\d+)/.exec(out);
  return pick ? { width: +pick[1], height: +pick[2] } : null;
}

/** The app in front, from `dumpsys activity activities` or `dumpsys window` lines. */
export function parseFocus(out: string): { pkg: string; activity: string } | null {
  for (const key of ["topResumedActivity", "mResumedActivity", "mCurrentFocus", "mFocusedApp"]) {
    const line = out.split("\n").find((l) => l.includes(key));
    const m = line && / u\d+ ([\w.]+)\/([\w.$]+)/.exec(line);
    if (m) return { pkg: m[1], activity: m[2].startsWith(".") ? m[1] + m[2] : m[2] };
  }
  return null;
}

const LOCK_NOTE =
  "The phone is on its lock screen. If it has no PIN, swipe up to unlock (swipe with direction \"up\"). " +
  "If it asks for a PIN, pattern or password, ask the user to unlock it; never guess or type their PIN.";

export class Device {
  readonly serial: string;
  private size: { width: number; height: number } | null = null;
  private last: { screen: CompactScreen; scale: number } | null = null;
  private apps: { at: number; list: App[]; entries: LauncherEntry[] } | null = null;
  private helperReady = false;
  /** MODE_MCP_DUMP=uiautomator uses the stock command only (slower, but nothing of ours runs on the phone). */
  private helperDumpBroken = process.env.MODE_MCP_DUMP === "uiautomator";
  private queue: Promise<unknown> = Promise.resolve();

  constructor(serial: string) {
    this.serial = serial;
  }

  /** Runs [fn] after every earlier call on this device: uiautomator and input don't like company. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  // ---- adb plumbing -------------------------------------------------------------------------

  /** `adb shell <cmd>`: [cmd] is one string for the device's shell; quote arguments with shellQuote. */
  async shell(cmd: string, timeoutMs = 20_000): Promise<{ out: string; err: string; code: number }> {
    const r = await runAdb(["-s", this.serial, "shell", cmd], timeoutMs);
    const failure = r.code !== 0 ? deviceFailure(this.serial, r.stderr) : null;
    if (failure) throw failure;
    return { out: r.stdout.toString("utf8"), err: r.stderr, code: r.code };
  }

  /** Like shell, but fails when the command does. */
  async run(cmd: string, what: string, timeoutMs = 20_000): Promise<string> {
    const r = await this.shell(cmd, timeoutMs);
    const text = (r.out + r.err).trim();
    if (r.code !== 0 || /^(Exception|Error:|java\.)/m.test(text)) {
      throw new UserError(`Couldn't ${what}: ${firstLine(text) || `exit code ${r.code}`}`);
    }
    return r.out;
  }

  /** `adb exec-out <cmd>`: raw bytes, no line-ending changes. */
  async execOut(cmd: string, timeoutMs = 20_000): Promise<Buffer> {
    const r = await runAdb(["-s", this.serial, "exec-out", cmd], timeoutMs);
    if (r.code !== 0) {
      throw deviceFailure(this.serial, r.stderr) ?? new UserError(`adb exec-out failed: ${firstLine(r.stderr) || r.code}`);
    }
    return r.stdout;
  }

  // ---- geometry -----------------------------------------------------------------------------

  async screenSize(): Promise<{ width: number; height: number }> {
    if (this.size) return this.size;
    const size = parseWmSize(await this.run("wm size", "read the screen size"));
    if (!size) throw new UserError("Couldn't read the screen size (wm size gave nothing).");
    this.size = size;
    return size;
  }

  /** Screenshot pixels per device pixel. */
  async scale(): Promise<number> {
    const { width, height } = await this.screenSize();
    return scaleFor(Math.max(width, height), MAX_SIDE);
  }

  /** From the agent's coordinates to the device's pixels. */
  async toDevice(x: number, y: number): Promise<{ x: number; y: number }> {
    const s = await this.scale();
    const { width, height } = await this.screenSize();
    const long = Math.max(width, height);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x / s > long || y / s > long) {
      throw new UserError(
        `(${x}, ${y}) is off the screen. Coordinates are the screenshot's pixels: ` +
          `0–${Math.round(width * s) - 1} across and 0–${Math.round(height * s) - 1} down in portrait.`,
      );
    }
    return { x: Math.round(x / s), y: Math.round(y / s) };
  }

  // ---- state --------------------------------------------------------------------------------

  async power(): Promise<PowerState> {
    const r = await this.shell(
      "dumpsys power | grep mWakefulness=; dumpsys window | grep -E 'isKeyguardShowing|mShowingLockscreen|isStatusBarKeyguard|mDreamingLockscreen'",
      10_000,
    );
    return parsePowerState(r.out);
  }

  /** Wakes a sleeping screen (Wake, unlike Power, never turns it off). Notes for the agent. */
  async wakeAndCheck(): Promise<string[]> {
    const notes: string[] = [];
    let state = await this.power();
    if (state.asleep) {
      await this.shell("input keyevent KEYCODE_WAKEUP");
      await sleep(600);
      state = await this.power();
      notes.push("The screen was off, so I woke it.");
    }
    if (state.locked) notes.push(LOCK_NOTE);
    return notes;
  }

  // ---- looking ------------------------------------------------------------------------------

  async screenshot(): Promise<{ png: Buffer; width: number; height: number; notes: string[] }> {
    const notes = await this.wakeAndCheck();
    const raw = await this.execOut("screencap -p", 20_000);
    if (raw.length < 8 || raw[0] !== 0x89 || raw[1] !== 0x50) {
      throw new UserError(`The phone didn't return a screenshot (${firstLine(raw.toString("utf8")) || "empty"}).`);
    }
    const shot = shrinkPng(raw, await this.scale());
    if (shot.blank) {
      notes.push(
        "The screenshot is black. The app may block screenshots (banking and password apps do), " +
          "or the screen is off. The screen tool can still read most apps' text.",
      );
    }
    return { png: shot.png, width: shot.width, height: shot.height, notes };
  }

  /**
   * The UI tree as XML. First with the helper's Dump (the phone's own uiautomator classes, but a
   * 300 ms idle wait instead of a full second, and a dump even if the screen never settles); if
   * that can't run on this phone, with `uiautomator dump`, which fails on screens that keep changing.
   * [busy]: the screen was still changing when it was read.
   */
  async dumpXml(): Promise<{ xml: string; busy: boolean }> {
    if (!this.helperDumpBroken) {
      try {
        await this.ensureHelper();
        const out = (
          await this.execOut(
            "mkdir -p /data/local/tmp/dalvik-cache && " +
              `ANDROID_DATA=/data/local/tmp CLASSPATH=/system/framework/uiautomator.jar:${HELPER_REMOTE} ` +
              `app_process / app.heymode.mcp.Dump ${UI_XML_REMOTE} && cat ${UI_XML_REMOTE}`,
            30_000,
          )
        ).toString("utf8");
        const at = out.indexOf("<?xml");
        if (out.startsWith("ok") && at >= 0) return { xml: out.slice(at), busy: out.startsWith("ok busy") };
        this.helperDumpBroken = true; // this phone's uiautomator classes differ: use the command from now on
      } catch (e) {
        if (e instanceof UserError && /isn't connected|offline|Allow/.test(e.message)) throw e;
        this.helperDumpBroken = true;
      }
    }
    let lastError = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) await sleep(700);
      // /dev/tty writes the XML straight to us; some phones refuse it, so fall back to a file.
      const cmd =
        attempt === 0 ? "uiautomator dump /dev/tty" : `uiautomator dump ${UI_XML_REMOTE} >/dev/null && cat ${UI_XML_REMOTE}`;
      const out = (await this.execOut(cmd, 30_000)).toString("utf8");
      if (out.includes("<hierarchy")) return { xml: out, busy: false };
      lastError = out.trim();
    }
    if (/idle state/i.test(lastError)) {
      throw new UserError(
        "The screen keeps changing (a video, animation or live map), so Android can't read its layout. " +
          "Use screenshot instead, or pause what's playing and try again.",
      );
    }
    throw new UserError(`Android couldn't read the screen's layout (${firstLine(lastError) || "no output"}). Use screenshot instead.`);
  }

  /** Copies the helper to the phone once per session. */
  private async ensureHelper() {
    if (this.helperReady) return;
    const r = await runAdb(["-s", this.serial, "push", helperPath(), HELPER_REMOTE], 20_000);
    if (r.code !== 0) {
      throw deviceFailure(this.serial, r.stderr) ?? new UserError(`Couldn't copy Mode MCP's helper to the phone: ${firstLine(r.stderr)}`);
    }
    this.helperReady = true;
  }

  async screen(): Promise<{ screen: CompactScreen; scale: number; notes: string[] }> {
    const notes = await this.wakeAndCheck();
    const { xml, busy } = await this.dumpXml();
    const screen = compactScreen(xml);
    const scale = await this.scale();
    if (busy) notes.push("The screen was still changing (an animation, a clock or a video), so this is a snapshot.");
    this.last = { screen, scale };
    return { screen, scale, notes };
  }

  /** The element numbered [n] in the last screen. */
  element(n: number) {
    if (!this.last) throw new UserError("There are no element numbers yet: call screen first (or tap by text or x/y).");
    const e = this.last.screen.elements.find((x) => x.n === n);
    if (!e) {
      throw new UserError(`There's no element [${n}] in the last screen (it had ${this.last.screen.elements.length}). Call screen again.`);
    }
    return e;
  }

  /** Forget element numbers: the screen has probably changed. */
  forgetScreen() {
    this.last = null;
  }

  lastScreen() {
    return this.last;
  }

  // ---- touching -----------------------------------------------------------------------------

  async tapDevice(x: number, y: number) {
    await this.run(`input tap ${x} ${y}`, "tap");
  }

  async longPressDevice(x: number, y: number, ms: number) {
    await this.run(`input swipe ${x} ${y} ${x} ${y} ${ms}`, "long-press", 10_000 + ms);
  }

  async swipeDevice(x1: number, y1: number, x2: number, y2: number, ms: number) {
    await this.run(`input swipe ${x1} ${y1} ${x2} ${y2} ${ms}`, "swipe", 10_000 + ms);
  }

  // ---- keys and text ------------------------------------------------------------------------

  async press(key: KeyName, times = 1) {
    if (key === "notifications") return void (await this.run("cmd statusbar expand-notifications", "open the notifications"));
    if (key === "quick_settings") return void (await this.run("cmd statusbar expand-settings", "open quick settings"));
    const code = KEYS[key];
    await this.run(`input keyevent ${Array(Math.max(1, times)).fill(code).join(" ")}`, `press ${key}`);
  }

  /** Empties the focused field: select all, then delete. */
  async clearField() {
    const r = await this.shell("input keycombination KEYCODE_CTRL_LEFT KEYCODE_A && input keyevent KEYCODE_DEL");
    if (r.code !== 0 || /Error|Exception|Unknown/i.test(r.out + r.err)) {
      // Older Androids have no keycombination: go to the end and delete backwards.
      await this.run(`input keyevent KEYCODE_MOVE_END ${Array(80).fill("KEYCODE_DEL").join(" ")}`, "clear the field");
    }
  }

  /** Types into the focused field. Returns how it typed, for the agent. */
  async type(text: string): Promise<"keys" | "clipboard"> {
    const steps = planTyping(text);
    let how: "keys" | "clipboard" = "keys";
    for (const step of steps) {
      if (step.kind === "text") await this.run(`input text ${step.arg}`, "type");
      else if (step.kind === "key") await this.run(`input keyevent KEYCODE_${step.key}`, "type");
      else {
        await this.paste(step.text);
        how = "clipboard";
      }
    }
    return how;
  }

  /** Puts [text] on the clipboard with the helper, then pastes it into the focused field. */
  async paste(text: string) {
    await this.ensureHelper();
    const b64 = Buffer.from(text, "utf8").toString("base64");
    const r = await this.shell(`CLASSPATH=${HELPER_REMOTE} app_process / app.heymode.mcp.Clip ${b64}`, 20_000);
    if (!r.out.includes("ok")) {
      throw new UserError(
        `Couldn't put the text on the phone's clipboard (${firstLine(r.out + r.err) || "no answer"}), so text with ` +
          `accents, other scripts or emoji can't be typed on this phone. Plain ASCII text still works.`,
      );
    }
    await this.run("input keyevent KEYCODE_PASTE", "paste");
  }

  // ---- apps ---------------------------------------------------------------------------------

  async currentApp(): Promise<{ pkg: string; activity: string } | null> {
    const r = await this.shell(
      "dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity'; dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'",
      10_000,
    );
    return parseFocus(r.out);
  }

  /** The apps on the launcher, with names. Cached for a minute; [fresh] reads them again. */
  async listApps(fresh = false): Promise<App[]> {
    if (!fresh && this.apps && Date.now() - this.apps.at < 60_000) return this.apps.list;
    const out = await this.run(
      "cmd package query-activities -a android.intent.action.MAIN -c android.intent.category.LAUNCHER",
      "list the apps",
      30_000,
    );
    const entries = parseLauncherActivities(out);
    const labels = await this.readLabels(entries);
    const list: App[] = entries.map((e) => {
      const fromApk = e.inlineLabel ?? labels.get(e.pkg);
      if (fromApk) return { pkg: e.pkg, label: fromApk, component: e.component, labelSource: "apk" };
      const known = knownLabel(e.pkg);
      if (known) return { pkg: e.pkg, label: known, component: e.component, labelSource: "known" };
      return { pkg: e.pkg, label: labelFromPackage(e.pkg), component: e.component, labelSource: "package" };
    });
    this.apps = { at: Date.now(), list, entries };
    return list;
  }

  /** A name for [pkg] without asking the phone, when we already know it. */
  nameOf(pkg: string): string | undefined {
    return this.apps?.list.find((a) => a.pkg === pkg)?.label ?? knownLabel(pkg);
  }

  /**
   * Labels from each APK's resources.arsc, streamed with `unzip -p` on the phone. Cached on disk
   * by device, APK path and resource id (an update moves the APK, so the cache never goes stale).
   */
  private async readLabels(entries: LauncherEntry[]): Promise<Map<string, string>> {
    const cache = loadLabelCache();
    const labels = new Map<string, string>();
    const todo: LauncherEntry[] = [];
    for (const e of entries) {
      if (e.inlineLabel || !e.labelRes || !e.sourceDir) continue;
      const hit = cache[cacheKey(this.serial, e)];
      if (hit !== undefined) {
        if (hit) labels.set(e.pkg, hit);
      } else todo.push(e);
    }
    if (todo.length === 0) return labels;

    // One call for every table's size, so big ones are skipped without being read.
    const sizes = new Map<string, number>();
    const listing = todo
      .map((e) => `s=$(unzip -l ${shellQuote(e.sourceDir!)} resources.arsc 2>/dev/null | grep ' resources.arsc$'); echo ${shellQuote(e.sourceDir!)}"|$s"`)
      .join("; ");
    const r = await this.shell(listing, 30_000).catch(() => null);
    for (const line of r?.out.split("\n") ?? []) {
      const [path, rest] = line.split("|");
      const n = /^\s*(\d+)/.exec(rest ?? "");
      if (path && n) sizes.set(path.trim(), +n[1]);
    }

    const started = Date.now();
    let changed = false;
    const queue = todo.filter((e) => (sizes.get(e.sourceDir!) ?? Infinity) <= MAX_ARSC_BYTES);
    // Tables too big to read are remembered as unreadable, so we don't ask again.
    for (const e of todo) {
      if (!queue.includes(e)) {
        cache[cacheKey(this.serial, e)] = "";
        changed = true;
      }
    }
    const worker = async () => {
      for (let e = queue.shift(); e; e = queue.shift()) {
        if (Date.now() - started > LABEL_BUDGET_MS) return;
        const arsc = await this.execOut(`unzip -p ${shellQuote(e.sourceDir!)} resources.arsc`, 30_000).catch(() => null);
        const label = arsc && arsc.length > 0 ? labelFromArsc(arsc, e.labelRes) : null;
        cache[cacheKey(this.serial, e)] = label ?? "";
        changed = true;
        if (label) labels.set(e.pkg, label);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (changed) saveLabelCache(cache);
    return labels;
  }

  async launch(app: App, fresh: boolean) {
    if (fresh) await this.run(`am force-stop ${shellQuote(app.pkg)}`, `stop ${app.label}`);
    if (app.component) {
      // The launcher's own intent and flags (NEW_TASK | RESET_TASK_IF_NEEDED): an app already open comes back as it was.
      const r = await this.shell(
        `am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -f 0x10200000 -n ${shellQuote(app.component)}`,
        30_000,
      );
      if (r.code === 0 && !/Error|Exception/.test(r.out + r.err)) return;
    }
    // No launcher entry we know: ask the package manager to start whatever the app launches with.
    const out = await this.run(`monkey -p ${shellQuote(app.pkg)} -c android.intent.category.LAUNCHER 1`, `open ${app.label}`, 30_000);
    if (/No activities found|aborted/i.test(out)) throw new UserError(`${app.label} (${app.pkg}) has nothing to open from the launcher.`);
  }

  /** Whether a package is installed at all (it may have no launcher icon). */
  async isInstalled(pkg: string): Promise<boolean> {
    const r = await this.shell(`pm path ${shellQuote(pkg)}`, 10_000);
    return r.out.includes("package:");
  }
}

function cacheKey(serial: string, e: LauncherEntry): string {
  return `${serial}|${e.sourceDir}|${e.labelRes.toString(16)}`;
}

function cacheFile(): string {
  const base =
    process.env.XDG_CACHE_HOME ||
    (process.platform === "win32" && process.env.LOCALAPPDATA ? process.env.LOCALAPPDATA : join(homedir(), ".cache"));
  return join(base, "mode-mcp", "labels.json");
}

function loadLabelCache(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(cacheFile(), "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

function saveLabelCache(cache: Record<string, string>) {
  try {
    mkdirSync(dirname(cacheFile()), { recursive: true });
    writeFileSync(cacheFile(), JSON.stringify(cache));
  } catch {
    // A cache we can't write just means reading labels again next time.
  }
}

/** The helper ships next to dist/ in the package: <package>/assets/mode-mcp-helper.dex. */
function helperPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "assets", "mode-mcp-helper.dex");
}

export function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function firstLine(s: string): string {
  return s.trim().split("\n")[0]?.trim().slice(0, 300) ?? "";
}

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = raw ? parseInt(raw, 10) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}
