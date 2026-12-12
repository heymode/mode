import { PNG } from "pngjs";
import { afterEach, describe, expect, it } from "vitest";
import { UserError, chooseDevice, deviceFailure, parseDevices } from "../src/adb.js";
import { parseFocus, parsePowerState, parseWmSize } from "../src/device.js";
import { scaleFor, shrinkPng } from "../src/image.js";

describe("adb devices -l", () => {
  const out = `List of devices attached
emulator-5554          device product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 device:emu64a transport_id:1
R5CT12345AB            unauthorized usb:1-1 transport_id:3
192.168.1.20:37755     offline transport_id:4
0123456789ABCDEF       no permissions (missing udev rules? user is in the plugdev group); see [http://developer.android.com/tools/device.html] usb:1-2 transport_id:5

`;
  const devices = parseDevices(out);

  it("reads serial, state and model", () => {
    expect(devices.map((d) => [d.serial, d.state])).toEqual([
      ["emulator-5554", "device"],
      ["R5CT12345AB", "unauthorized"],
      ["192.168.1.20:37755", "offline"],
      ["0123456789ABCDEF", "no permissions"],
    ]);
    expect(devices[0].model).toBe("sdk gphone64 arm64");
  });

  it("skips the daemon's start-up lines", () => {
    expect(parseDevices("* daemon not running; starting now at tcp:5037\n* daemon started successfully\nList of devices attached\n")).toEqual([]);
  });
});

describe("choosing a device", () => {
  const ready = (serial: string) => ({ serial, state: "device" });
  afterEach(() => {
    delete process.env.ANDROID_SERIAL;
  });

  it("uses the only ready device", () => {
    expect(chooseDevice([ready("a"), { serial: "b", state: "offline" }]).serial).toBe("a");
  });

  it("explains how to connect when there's none", () => {
    expect(() => chooseDevice([])).toThrow(/USB debugging/);
  });

  it("explains the Allow prompt for an unauthorised phone", () => {
    expect(() => chooseDevice([{ serial: "p", state: "unauthorized" }])).toThrow(/tap Allow/);
  });

  it("asks which one when several are ready, and remembers the choice", () => {
    expect(() => chooseDevice([ready("a"), ready("b")])).toThrow(/Several devices.*Pass "device"/);
    expect(chooseDevice([ready("a"), ready("b")], undefined, "b").serial).toBe("b");
    expect(chooseDevice([ready("a"), ready("b")], "a", "b").serial).toBe("a");
  });

  it("honours ANDROID_SERIAL, and says when it isn't connected", () => {
    process.env.ANDROID_SERIAL = "b";
    expect(chooseDevice([ready("a"), ready("b")]).serial).toBe("b");
    process.env.ANDROID_SERIAL = "zzz";
    expect(() => chooseDevice([ready("a")])).toThrow(/No device "zzz"/);
  });

  it("errors are UserErrors, so the agent sees the message as is", () => {
    try {
      chooseDevice([]);
    } catch (e) {
      expect(e).toBeInstanceOf(UserError);
    }
  });

  it("turns adb's complaints into something to do", () => {
    expect(deviceFailure("x", "adb: device 'x' not found")?.message).toMatch(/isn't connected/);
    expect(deviceFailure("x", "error: device offline")?.message).toMatch(/offline/);
    expect(deviceFailure("x", "error: device unauthorized.")?.message).toMatch(/Allow/);
    expect(deviceFailure("x", "some other error")).toBeNull();
  });
});

describe("reading the device's state", () => {
  it("knows asleep and locked from dumpsys", () => {
    expect(parsePowerState("  mWakefulness=Awake\n    isKeyguardShowing=false\n")).toEqual({ asleep: false, locked: false });
    expect(parsePowerState("  mWakefulness=Asleep\n mShowingDream=false mDreamingLockscreen=true\n    isKeyguardShowing=true\n")).toEqual({
      asleep: true,
      locked: true,
    });
    expect(parsePowerState("mWakefulness=Dozing\nmShowingLockscreen=true")).toEqual({ asleep: true, locked: true });
  });

  it("reads the screen size, preferring an override", () => {
    expect(parseWmSize("Physical size: 1440x3120\n")).toEqual({ width: 1440, height: 3120 });
    expect(parseWmSize("Physical size: 1440x3120\nOverride size: 1080x2340\n")).toEqual({ width: 1080, height: 2340 });
    expect(parseWmSize("")).toBeNull();
  });

  it("finds the app in front", () => {
    expect(parseFocus("    topResumedActivity=ActivityRecord{39738173 u0 com.android.settings/.Settings t165}\n")).toEqual({
      pkg: "com.android.settings",
      activity: "com.android.settings.Settings",
    });
    expect(
      parseFocus("  mCurrentFocus=Window{c3f1dab u0 com.google.android.apps.nexuslauncher/com.google.android.apps.nexuslauncher.NexusLauncherActivity}"),
    ).toEqual({ pkg: "com.google.android.apps.nexuslauncher", activity: "com.google.android.apps.nexuslauncher.NexusLauncherActivity" });
    expect(parseFocus("  mCurrentFocus=Window{1dce7c5 u0 NotificationShade}")).toBeNull();
  });
});

describe("shrinking screenshots", () => {
  function png(w: number, h: number, fill: (x: number, y: number) => [number, number, number]) {
    const p = new PNG({ width: w, height: h });
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const [r, g, b] = fill(x, y);
        const i = (y * w + x) * 4;
        p.data[i] = r;
        p.data[i + 1] = g;
        p.data[i + 2] = b;
        p.data[i + 3] = 255;
      }
    return PNG.sync.write(p);
  }

  it("fits the long side and never enlarges", () => {
    expect(scaleFor(3120, 1024)).toBeCloseTo(0.3282, 3);
    expect(scaleFor(800, 1024)).toBe(1);
  });

  it("averages pixels and keeps the aspect ratio", () => {
    const stripes = png(400, 800, (x) => (x % 2 ? [255, 255, 255] : [0, 0, 0]));
    const out = shrinkPng(stripes, 0.5);
    expect([out.width, out.height, out.sourceWidth, out.sourceHeight]).toEqual([200, 400, 400, 800]);
    const decoded = PNG.sync.read(out.png);
    expect(decoded.data[0]).toBeGreaterThan(100); // grey, not black or white
    expect(decoded.data[0]).toBeLessThan(155);
    expect(out.blank).toBe(false);
  });

  it("notices a black screen", () => {
    expect(shrinkPng(png(100, 200, () => [0, 0, 0]), 0.5).blank).toBe(true);
  });
});
