/**
 * adb: finding it, running it, and choosing the device. Every failure a person can fix
 * becomes a UserError whose message says what to do; the server shows it to the agent as is.
 */
import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, join } from "node:path";

/** A failure the person (or the agent) can fix. The message is shown as is. */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserError";
  }
}

export const ADB_MISSING = [
  "adb isn't installed, or Mode MCP can't find it. It comes with Google's Android platform-tools.",
  "Install it:",
  "  macOS:   brew install --cask android-platform-tools",
  "  Windows: winget install Google.PlatformTools",
  "  Linux:   sudo apt install adb   (or your distribution's android-tools package)",
  "  Or download: https://developer.android.com/tools/releases/platform-tools",
  "Then restart your MCP client. If adb is somewhere unusual, set ADB_PATH to its full path.",
].join("\n");

export const NO_DEVICE = [
  "No Android phone or emulator is connected.",
  "To use your phone: on the phone, open Settings › About phone and tap Build number seven times,",
  "then turn on Settings › System › Developer options › USB debugging. Plug it in with a USB cable,",
  "unlock it, and tap Allow when it asks to allow USB debugging.",
  "Or start an emulator from Android Studio's Device Manager (or `emulator -avd <name>`).",
].join("\n");

export interface DeviceInfo {
  serial: string;
  /** "device" when ready; else "unauthorized", "offline", "no permissions", "recovery", ... */
  state: string;
  model?: string;
  product?: string;
  transport?: string;
  usb?: string;
}

/** Parses `adb devices -l`. */
export function parseDevices(out: string): DeviceInfo[] {
  const devices: DeviceInfo[] = [];
  for (const raw of out.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*") || line.startsWith("adb ")) continue;
    const m = /^(\S+)\s+(no permissions|\S+)(.*)$/.exec(line);
    if (!m) continue;
    const info: DeviceInfo = { serial: m[1], state: m[2] };
    for (const [, k, v] of m[3].matchAll(/(\w+):(\S+)/g)) {
      if (k === "model") info.model = v.replace(/_/g, " ");
      else if (k === "product") info.product = v;
      else if (k === "transport_id") info.transport = v;
      else if (k === "usb") info.usb = v;
    }
    devices.push(info);
  }
  return devices;
}

export function describeDevice(d: DeviceInfo): string {
  const kind = d.serial.startsWith("emulator-") ? "emulator" : d.serial.includes(":") ? "Wi-Fi" : "USB";
  return `${d.serial} (${[d.model, kind].filter(Boolean).join(", ")})`;
}

/** What to do about a device that isn't ready. */
export function stateError(d: DeviceInfo): UserError {
  const name = describeDevice(d);
  switch (d.state) {
    case "unauthorized":
      return new UserError(
        `${name} hasn't allowed this computer yet. Unlock the phone and tap Allow on "Allow USB debugging?"` +
          ` (tick "Always allow from this computer"). No prompt? Unplug the cable and plug it back in, or turn` +
          ` USB debugging off and on again in Developer options.`,
      );
    case "offline":
      return new UserError(
        `${name} is offline. Unplug it and plug it back in. If it stays offline, run \`adb kill-server\` and try again.`,
      );
    case "no permissions":
      return new UserError(
        `This computer isn't allowed to open ${d.serial} over USB (Linux needs a udev rule for Android phones).` +
          ` Install your distribution's android-udev rules (for example \`sudo apt install android-sdk-platform-tools-common\`),` +
          ` then unplug and plug the phone back in.`,
      );
    default:
      return new UserError(`${name} is in "${d.state}" mode, not ready for commands. Restart it normally and try again.`);
  }
}

/**
 * The device to use: the one asked for; else ANDROID_SERIAL; else the only ready one;
 * else the one used last in this session. Errors say what to do.
 */
export function chooseDevice(devices: DeviceInfo[], requested?: string, remembered?: string): DeviceInfo {
  const wanted = requested?.trim() || process.env.ANDROID_SERIAL?.trim();
  if (wanted) {
    const d = devices.find((x) => x.serial === wanted);
    if (!d) {
      const list = devices.length ? devices.map(describeDevice).join(", ") : "none";
      throw new UserError(`No device "${wanted}" is connected. Connected: ${list}. Call the devices tool to see them.`);
    }
    if (d.state !== "device") throw stateError(d);
    return d;
  }
  const ready = devices.filter((d) => d.state === "device");
  if (ready.length === 1) return ready[0];
  if (ready.length === 0) {
    const stuck = devices.find((d) => d.state !== "device");
    throw stuck ? stateError(stuck) : new UserError(NO_DEVICE);
  }
  const last = ready.find((d) => d.serial === remembered);
  if (last) return last;
  throw new UserError(
    `Several devices are connected: ${ready.map(describeDevice).join(", ")}. ` +
      `Pass "device" with one of these serials (the choice is remembered for the rest of the session).`,
  );
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Where adb usually is, in the order we look. */
export function adbCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const exe = platform() === "win32" ? "adb.exe" : "adb";
  const out: string[] = [];
  for (const v of [env.ADB_PATH, env.MODE_ADB]) if (v) out.push(v);
  for (const dir of (env.PATH ?? "").split(delimiter)) if (dir) out.push(join(dir, exe));
  for (const sdk of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT]) if (sdk) out.push(join(sdk, "platform-tools", exe));
  const home = homedir();
  out.push(
    join(home, "Library", "Android", "sdk", "platform-tools", exe),
    join(home, "Android", "Sdk", "platform-tools", exe),
    "/opt/homebrew/bin/adb",
    "/usr/local/bin/adb",
    "/usr/bin/adb",
  );
  if (env.LOCALAPPDATA) out.push(join(env.LOCALAPPDATA, "Android", "Sdk", "platform-tools", exe));
  return out;
}

let adbPath: string | null = null;

export function findAdb(): string {
  if (adbPath) return adbPath;
  const found = adbCandidates().find(executable);
  if (!found) throw new UserError(ADB_MISSING);
  adbPath = found;
  return found;
}

export interface RunResult {
  stdout: Buffer;
  stderr: string;
  code: number;
}

/** Runs adb with [args] (no host shell involved). Rejects only when adb can't run or hangs. */
export function runAdb(args: string[], timeoutMs = 20_000): Promise<RunResult> {
  const adb = findAdb();
  return new Promise((resolve, reject) => {
    execFile(
      adb,
      args,
      { encoding: "buffer", timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const err = error as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
        if (err && err.code === "ENOENT") {
          adbPath = null;
          reject(new UserError(ADB_MISSING));
          return;
        }
        if (err && err.killed) {
          reject(new UserError(`adb didn't answer within ${Math.round(timeoutMs / 1000)} s (adb ${args.slice(0, 4).join(" ")}…). ` +
            `Check the phone is unlocked and still connected; if adb is stuck, run \`adb kill-server\`.`));
          return;
        }
        resolve({
          stdout: stdout as Buffer,
          stderr: (stderr as Buffer).toString("utf8"),
          code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
        });
      },
    );
  });
}

export async function listDevices(): Promise<DeviceInfo[]> {
  const r = await runAdb(["devices", "-l"], 15_000);
  if (r.code !== 0) throw new UserError(`adb couldn't list devices: ${r.stderr.trim() || "unknown error"}. Try \`adb kill-server\`.`);
  return parseDevices(r.stdout.toString("utf8"));
}

/** Turns adb's own complaints about a device into something to do. */
export function deviceFailure(serial: string, stderr: string): UserError | null {
  const s = stderr.toLowerCase();
  if (s.includes("not found") && s.includes("device")) {
    return new UserError(`${serial} isn't connected any more. Plug it back in (or restart the emulator), then call devices.`);
  }
  if (s.includes("offline")) return stateError({ serial, state: "offline" });
  if (s.includes("unauthorized")) return stateError({ serial, state: "unauthorized" });
  if (s.includes("no devices/emulators found")) return new UserError(NO_DEVICE);
  return null;
}
