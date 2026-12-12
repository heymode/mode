/**
 * The MCP server: thirteen tools over one Android device at a time, chosen per call.
 * Descriptions are written for the model that calls them: what it does, when to use it,
 * and what the answer looks like.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { NO_DEVICE, UserError, chooseDevice, describeDevice, listDevices } from "./adb.js";
import { type App, formatApps, looksLikePackage, resolveApp } from "./apps.js";
import { Device, KEYS, type KeyName, sleep } from "./device.js";
import { type UiElement, findElements, formatElement } from "./uitree.js";

export const VERSION = "0.1.0";

export const INSTRUCTIONS = `Mode MCP drives a real Android phone or emulator over adb.

A good loop: call screen to read what's showing as numbered elements, act (tap, type, scroll, press, open_app), then call screen again to check what happened. Use screenshot when you need to see the layout, or when screen finds little (games, maps, video, camera, some web views).

Coordinates in every tool are the screenshot's pixels, so a point read off the screenshot can be tapped as is. Element numbers come from the last screen and only hold until the screen changes.

This is someone's real phone. Don't send messages, post, buy, delete or change settings unless the user asked for it. Never type passwords, PINs or card numbers: ask the user to do those steps themselves.`;

const deviceArg = z
  .string()
  .optional()
  .describe("Serial of the device to use, from the devices tool. Only needed when several are connected; the last one chosen is remembered.");

const elementArg = z.number().int().min(1).optional().describe("An element number from the last screen call.");
const textTargetArg = z
  .string()
  .min(1)
  .optional()
  .describe("Visible text, description or id to find on the screen now (case ignored); the best match is used.");
const xArg = z.number().min(0).optional().describe("x in screenshot pixels (with y).");
const yArg = z.number().min(0).optional().describe("y in screenshot pixels (with x).");

type Args<T extends z.ZodRawShape> = z.infer<z.ZodObject<T>>;

export function createServer(): McpServer {
  const server = new McpServer({ name: "mode", title: "Mode: your Android phone", version: VERSION }, { instructions: INSTRUCTIONS });
  const devices = new Map<string, Device>();
  let remembered: string | undefined;

  async function use(requested?: string): Promise<Device> {
    const info = chooseDevice(await listDevices(), requested, remembered);
    if (requested) remembered = info.serial;
    let d = devices.get(info.serial);
    if (!d) {
      d = new Device(info.serial);
      devices.set(info.serial, d);
    }
    return d;
  }

  /** Runs a tool on its device, one call at a time per device, turning errors into a readable answer. */
  function tool<T extends z.ZodRawShape>(
    name: string,
    config: { title: string; description: string; input: T; readOnly?: boolean },
    fn: (args: Args<T>, device: Device) => Promise<CallToolResult | string>,
    needsDevice = true,
  ) {
    server.registerTool(
      name,
      {
        title: config.title,
        description: config.description,
        inputSchema: config.input,
        annotations: { title: config.title, readOnlyHint: config.readOnly ?? false, openWorldHint: false },
      },
      (async (args: Args<T>) => {
        try {
          const run = async (device: Device) => {
            const out = await fn(args, device);
            return typeof out === "string" ? text(out) : out;
          };
          if (!needsDevice) return await run(null as unknown as Device);
          const device = await use((args as { device?: string }).device);
          return await device.exclusive(() => run(device));
        } catch (e) {
          return failure(e);
        }
      }) as never,
    );
  }

  // ---- devices --------------------------------------------------------------------------------

  tool(
    "devices",
    {
      title: "List devices",
      description:
        "List the Android phones and emulators adb can see, and whether each is ready. Call this first if a tool says no device is connected, the phone isn't authorised, or several devices are connected. Pass a serial as `device` to other tools to pick one.",
      input: {},
      readOnly: true,
    },
    async () => {
      const list = await listDevices();
      if (list.length === 0) throw new UserError(NO_DEVICE);
      const lines = list.map((d) => {
        const state =
          d.state === "device"
            ? "ready"
            : d.state === "unauthorized"
              ? "waiting for you to tap Allow on the phone"
              : d.state;
        return `${describeDevice(d)}: ${state}${d.serial === remembered ? " (in use)" : ""}`;
      });
      const ready = list.filter((d) => d.state === "device").length;
      if (ready > 1 && !remembered) lines.push("", "Several are ready: pass device with a serial to choose one.");
      return lines.join("\n");
    },
    false,
  );

  // ---- looking --------------------------------------------------------------------------------

  tool(
    "screenshot",
    {
      title: "Screenshot",
      description:
        "Take a screenshot of the phone, shrunk to about 1024 pixels on its long side so it's cheap to look at. Points you read off this image can be passed straight to tap, long_press and swipe as x and y. Prefer screen for reading text and finding things to tap; use this to see layout, pictures, icons without labels, or apps where screen finds little (games, maps, camera, video). Wakes the screen if it's off and says if the phone is locked.",
      input: { device: deviceArg },
      readOnly: true,
    },
    async (_args, device) => {
      const shot = await device.screenshot();
      const caption = [`Screenshot ${shot.width}×${shot.height} px (tap coordinates use these pixels).`, ...shot.notes].join("\n");
      return {
        content: [
          { type: "image", data: shot.png.toString("base64"), mimeType: "image/png" },
          { type: "text", text: caption },
        ],
      };
    },
  );

  tool(
    "screen",
    {
      title: "Read the screen",
      description:
        "Read what's on the screen as a numbered list of elements, from Android's UI tree: each one's kind (button, field, switch, text...), its text and description, its resource id, its state (on/off, focused, selected, disabled, scrollable) and its centre as @x,y in screenshot pixels. Tap one with tap {element: n}. Faster and more exact than a screenshot for reading text and finding buttons. Numbers hold until the screen changes, so call screen again after acting. If it finds little (games, maps, video, camera, some web views), use screenshot.",
      input: { device: deviceArg },
      readOnly: true,
    },
    async (_args, device) => {
      const { screen, scale, notes } = await device.screen();
      return describeScreen(device, screen.elements, screen, scale, notes);
    },
  );

  // ---- touching -------------------------------------------------------------------------------

  async function target(
    device: Device,
    args: { element?: number; text?: string; x?: number; y?: number },
  ): Promise<{ x: number; y: number; what: string }> {
    const given = [args.element !== undefined, args.text !== undefined, args.x !== undefined || args.y !== undefined].filter(Boolean).length;
    if (given !== 1) throw new UserError("Give exactly one target: element (a number from screen), text, or x and y.");
    if (args.element !== undefined) {
      const e = device.element(args.element);
      return { x: e.x, y: e.y, what: name(e) };
    }
    if (args.text !== undefined) {
      const { screen, scale } = await device.screen();
      const hits = findElements(screen.elements, args.text);
      if (hits.length === 0) {
        const seen = screen.elements.filter((e) => e.label && !e.label.startsWith("(no label")).slice(0, 25).map((e) => JSON.stringify(e.label));
        throw new UserError(
          `Nothing on the screen matches "${args.text}".` +
            (seen.length ? ` It shows: ${seen.join(", ")}.` : " The screen has no readable text: try screenshot.") +
            " Scroll to find it, or tap by element or x and y.",
        );
      }
      const e = hits[0];
      const others = hits.length > 1 ? ` (${hits.length - 1} other match${hits.length > 2 ? "es" : ""}: ${hits.slice(1, 4).map((h) => formatElement(h, scale)).join("; ")})` : "";
      return { x: e.x, y: e.y, what: name(e) + others };
    }
    if (args.x === undefined || args.y === undefined) throw new UserError("Give both x and y.");
    const p = await device.toDevice(args.x, args.y);
    return { ...p, what: `(${args.x}, ${args.y})` };
  }

  const scaled = async (device: Device, x: number, y: number) => {
    const s = await device.scale();
    return `${Math.round(x * s)},${Math.round(y * s)}`;
  };

  tool(
    "tap",
    {
      title: "Tap",
      description:
        "Tap the screen once. Give exactly one of: element (a number from the last screen), text (finds the best match for visible text, a description or an id on the screen now, then taps it), or x and y (screenshot pixels). Call screen afterwards to see what changed.",
      input: { element: elementArg, text: textTargetArg, x: xArg, y: yArg, device: deviceArg },
    },
    async (args, device) => {
      const t = await target(device, args);
      await device.tapDevice(t.x, t.y);
      return `Tapped ${t.what} at ${await scaled(device, t.x, t.y)}.`;
    },
  );

  tool(
    "long_press",
    {
      title: "Long press",
      description:
        "Touch and hold, for menus, selecting text, or moving icons. Same targets as tap: element, text, or x and y. duration_ms defaults to 800.",
      input: {
        element: elementArg,
        text: textTargetArg,
        x: xArg,
        y: yArg,
        duration_ms: z.number().int().min(300).max(10_000).optional().describe("How long to hold, in milliseconds (default 800)."),
        device: deviceArg,
      },
    },
    async (args, device) => {
      const t = await target(device, args);
      await device.longPressDevice(t.x, t.y, args.duration_ms ?? 800);
      return `Long-pressed ${t.what} at ${await scaled(device, t.x, t.y)}.`;
    },
  );

  const direction = z.enum(["up", "down", "left", "right"]);

  /** The area to swipe or scroll in, in device pixels: an element's box, or the screen minus its bars. */
  async function area(device: Device, element?: number) {
    if (element !== undefined) {
      const e = device.element(element);
      return e.bounds;
    }
    const size = await device.screenSize();
    const last = device.lastScreen();
    // The last screen's size knows the orientation; wm size is always the natural one.
    const w = last?.screen.width || size.width;
    const h = last?.screen.height || size.height;
    return { left: 0, top: Math.round(h * 0.12), right: w, bottom: Math.round(h * 0.88) };
  }

  /** A finger path across [box] in [dir], covering [fraction] of it. */
  function stroke(box: { left: number; top: number; right: number; bottom: number }, dir: z.infer<typeof direction>, fraction: number) {
    const cx = Math.round((box.left + box.right) / 2);
    const cy = Math.round((box.top + box.bottom) / 2);
    const dx = Math.round(((box.right - box.left) * fraction) / 2);
    const dy = Math.round(((box.bottom - box.top) * fraction) / 2);
    switch (dir) {
      case "up":
        return [cx, cy + dy, cx, cy - dy];
      case "down":
        return [cx, cy - dy, cx, cy + dy];
      case "left":
        return [cx + dx, cy, cx - dx, cy];
      case "right":
        return [cx - dx, cy, cx + dx, cy];
    }
  }

  tool(
    "swipe",
    {
      title: "Swipe",
      description:
        "Move a finger across the screen: change pages, open a drawer, dismiss a card, unlock a lock screen that has no PIN (direction up). Give direction (the way the finger moves) to swipe across the middle of the screen, or of an element, or give x1, y1, x2, y2 in screenshot pixels. To move through a list, use scroll instead: its direction is the way the content goes.",
      input: {
        direction: direction.optional().describe("The way the finger moves."),
        element: elementArg,
        x1: z.number().min(0).optional(),
        y1: z.number().min(0).optional(),
        x2: z.number().min(0).optional(),
        y2: z.number().min(0).optional(),
        duration_ms: z.number().int().min(50).max(5000).optional().describe("How long the swipe takes (default 300 ms)."),
        device: deviceArg,
      },
    },
    async (args, device) => {
      const ms = args.duration_ms ?? 300;
      const coords = [args.x1, args.y1, args.x2, args.y2];
      if (coords.every((c) => c !== undefined)) {
        if (args.direction) throw new UserError("Give either direction or x1, y1, x2, y2, not both.");
        const a = await device.toDevice(args.x1!, args.y1!);
        const b = await device.toDevice(args.x2!, args.y2!);
        await device.swipeDevice(a.x, a.y, b.x, b.y, ms);
        return `Swiped from (${args.x1}, ${args.y1}) to (${args.x2}, ${args.y2}).`;
      }
      if (coords.some((c) => c !== undefined)) throw new UserError("Give all four of x1, y1, x2, y2 (or a direction).");
      if (!args.direction) throw new UserError("Give a direction (up, down, left, right) or x1, y1, x2, y2.");
      const box = await area(device, args.element);
      const [x1, y1, x2, y2] = stroke(box, args.direction, 0.7);
      await device.swipeDevice(x1, y1, x2, y2, ms);
      return `Swiped ${args.direction}${args.element ? ` across [${args.element}]` : ""}.`;
    },
  );

  tool(
    "scroll",
    {
      title: "Scroll",
      description:
        'Scroll to see more. direction is where you want to go: "down" shows what\'s further down (the finger moves up), "up" goes back toward the top, "left" and "right" for side-scrolling lists and carousels. Scrolls the middle of the screen, or a scrollable element from screen. distance is the share of the area to move, 0.1 to 1 (default 0.6). Call screen afterwards to read what came into view.',
      input: {
        direction: direction.describe("Where to go: down shows more below."),
        element: elementArg,
        distance: z.number().min(0.1).max(1).optional(),
        device: deviceArg,
      },
    },
    async (args, device) => {
      const box = await area(device, args.element);
      const finger = ({ down: "up", up: "down", left: "right", right: "left" } as const)[args.direction];
      const [x1, y1, x2, y2] = stroke(box, finger, args.distance ?? 0.6);
      // Slow enough that the list stops where the finger stops, as Mode does on the phone (no fling).
      const px = Math.hypot(x2 - x1, y2 - y1);
      await device.swipeDevice(x1, y1, x2, y2, Math.round(Math.min(1500, Math.max(350, px / 2.5))));
      return `Scrolled ${args.direction}${args.element ? ` in [${args.element}]` : ""}. Call screen to see what's there now.`;
    },
  );

  // ---- keys and text --------------------------------------------------------------------------

  tool(
    "type",
    {
      title: "Type text",
      description:
        "Type text into the field that has focus. Tap the field first, or pass element to have it tapped for you. Spaces, quotes and symbols are typed exactly; a newline presses Enter and a tab presses Tab. Text with accents, other scripts or emoji is pasted through the phone's clipboard (replacing whatever the user had copied). clear empties the field first; submit presses Enter afterwards (to search or send). Never type passwords, PINs or card numbers for the user.",
      input: {
        text: z.string().describe("What to type."),
        element: elementArg.describe("A field's number from the last screen: tapped before typing."),
        clear: z.boolean().optional().describe("Empty the field first."),
        submit: z.boolean().optional().describe("Press Enter after typing."),
        device: deviceArg,
      },
    },
    async (args, device) => {
      let where = "the focused field";
      if (args.element !== undefined) {
        const e = device.element(args.element);
        await device.tapDevice(e.x, e.y);
        await sleep(400); // let the keyboard come up and the field take focus
        where = name(e);
      }
      if (args.clear) await device.clearField();
      const how = args.text ? await device.type(args.text) : "keys";
      if (args.submit) await device.press("enter");
      const parts = [`Typed ${JSON.stringify(args.text)} into ${where}`];
      if (args.clear) parts[0] = `Cleared ${where}, then typed ${JSON.stringify(args.text)}`;
      if (how === "clipboard") parts.push("through the clipboard");
      if (args.submit) parts.push("and pressed Enter");
      return parts.join(" ") + ".";
    },
  );

  const keyNames = Object.keys(KEYS) as [KeyName, ...KeyName[]];
  tool(
    "press",
    {
      title: "Press a key",
      description:
        "Press a button or key: back, home, enter (also submits searches and forms), recents (the app switcher), delete (backspace: removes the character before the cursor; use times for more), tab, escape, wakeup (turns the screen on), notifications (opens the notification shade), quick_settings.",
      input: {
        key: z.enum(keyNames),
        times: z.number().int().min(1).max(100).optional().describe("Press it this many times (default 1)."),
        device: deviceArg,
      },
    },
    async (args, device) => {
      await device.press(args.key, args.times ?? 1);
      return `Pressed ${args.key}${(args.times ?? 1) > 1 ? ` ${args.times} times` : ""}.`;
    },
  );

  // ---- apps -----------------------------------------------------------------------------------

  tool(
    "open_app",
    {
      title: "Open an app",
      description:
        'Open an app by the name the phone shows ("Settings", "Play Store", "YouTube") or by package name (com.android.settings). If the name could be several apps you get the choices back. fresh closes the app first, so it starts from its main screen. Call screen afterwards to see it.',
      input: {
        app: z.string().min(1).describe("The app's name or package name."),
        fresh: z.boolean().optional().describe("Close the app first, so it opens on its main screen."),
        device: deviceArg,
      },
    },
    async (args, device) => {
      let apps = await device.listApps();
      let found = resolveApp(args.app, apps);
      if (found.kind === "none") {
        apps = await device.listApps(true); // maybe it was just installed
        found = resolveApp(args.app, apps);
      }
      let app: App;
      let how = "";
      if (found.kind === "found") {
        app = found.app;
        how = found.how;
      } else if (found.kind === "ambiguous") {
        throw new UserError(
          `"${args.app}" could be ${found.candidates.length} apps: ${found.candidates.map((a) => `${a.label} (${a.pkg})`).join(", ")}. ` +
            "Call open_app again with the package name.",
        );
      } else if (looksLikePackage(args.app) && (await device.isInstalled(args.app.trim()))) {
        app = { pkg: args.app.trim(), label: args.app.trim(), labelSource: "package" };
      } else {
        const hint = found.suggestions.length ? ` Did you mean ${found.suggestions.map((a) => `${a.label} (${a.pkg})`).join(", ")}?` : "";
        throw new UserError(`No app called "${args.app}" is on this phone.${hint} Call list_apps to see what's installed.`);
      }
      await device.launch(app, args.fresh ?? false);
      device.forgetScreen();
      const notes = await device.wakeAndCheck();
      const front = await device.currentApp();
      const lines = [`Opened ${app.label} (${app.pkg})${how && how !== "name" && how !== "package name" ? `, matched by ${how}` : ""}.`];
      if (front && front.pkg !== app.pkg) lines.push(`In front now: ${device.nameOf(front.pkg) ?? front.pkg} (${front.pkg}). It may still be starting, or showing a dialog.`);
      return [...lines, ...notes].join("\n");
    },
  );

  tool(
    "list_apps",
    {
      title: "List apps",
      description:
        'List the apps on the phone\'s launcher, one per line as "Name — package". filter narrows by name or package. The first call on a phone reads each app\'s name from its APK, which can take a few seconds; after that it\'s cached.',
      input: {
        filter: z.string().optional().describe("Only apps whose name or package contains this."),
        device: deviceArg,
      },
      readOnly: true,
    },
    async (args, device) => {
      let apps = await device.listApps(true);
      if (args.filter?.trim()) {
        const f = args.filter.trim().toLowerCase();
        apps = apps.filter((a) => a.label.toLowerCase().includes(f) || a.pkg.toLowerCase().includes(f));
        if (apps.length === 0) return `No app on the launcher matches "${args.filter}".`;
      }
      return `${apps.length} apps:\n${formatApps(apps)}`;
    },
  );

  tool(
    "current_app",
    {
      title: "Current app",
      description: "Say which app is in front (name, package and activity), and whether the screen is off or locked.",
      input: { device: deviceArg },
      readOnly: true,
    },
    async (_args, device) => {
      const [front, power] = [await device.currentApp(), await device.power()];
      const lines = [front ? `${device.nameOf(front.pkg) ?? front.pkg} (${front.pkg}), activity ${front.activity}` : "Couldn't tell which app is in front."];
      if (power.asleep) lines.push("The screen is off (press wakeup to turn it on).");
      if (power.locked) lines.push("The phone is locked.");
      return lines.join("\n");
    },
  );

  tool(
    "wait_for",
    {
      title: "Wait for text",
      description:
        "Wait until text shows up on the screen, or goes away with gone: true. Checks the screen repeatedly for up to timeout_s seconds (default 10, at most 60). Matches visible text, descriptions, hints and ids, ignoring case. Returns the matching elements, numbered so you can tap them. Use it after something that loads: opening an app, searching, sending.",
      input: {
        text: z.string().min(1),
        timeout_s: z.number().min(1).max(60).optional(),
        gone: z.boolean().optional().describe("Wait for the text to disappear instead."),
        device: deviceArg,
      },
      readOnly: true,
    },
    async (args, device) => {
      const deadline = Date.now() + (args.timeout_s ?? 10) * 1000;
      const notes = await device.wakeAndCheck();
      let tries = 0;
      for (;;) {
        tries++;
        let hits: UiElement[] = [];
        let scale = 1;
        let read = false;
        try {
          const r = await device.screen();
          scale = r.scale;
          hits = findElements(r.screen.elements, args.text);
          read = true;
        } catch (e) {
          if (Date.now() > deadline) throw e; // the screen couldn't be read: keep trying until time's up
        }
        // A screen we couldn't read says nothing either way: it doesn't mean the text is gone.
        const done = read && (args.gone ? hits.length === 0 : hits.length > 0);
        if (done) {
          if (args.gone) return `"${args.text}" is gone from the screen.`;
          return [`Found "${args.text}":`, ...hits.slice(0, 10).map((h) => formatElement(h, scale)), ...notes].join("\n");
        }
        if (Date.now() > deadline) {
          const secs = args.timeout_s ?? 10;
          throw new UserError(
            args.gone
              ? `"${args.text}" is still on the screen after ${secs} s.`
              : `"${args.text}" didn't appear within ${secs} s (checked ${tries} times). Call screen or screenshot to see what's there.` +
                  (notes.length ? ` ${notes.join(" ")}` : ""),
          );
        }
        await sleep(400);
      }
    },
  );

  return server;
}

function name(e: UiElement): string {
  return `[${e.n}]${e.label ? ` ${JSON.stringify(e.label)}` : ` ${e.kind}`}`;
}

function describeScreen(
  device: Device,
  elements: UiElement[],
  screen: { width: number; height: number; omitted: number; packages: string[] },
  scale: number,
  notes: string[],
): string {
  const pkg = screen.packages[0];
  const app = pkg ? `${device.nameOf(pkg) ?? pkg}${device.nameOf(pkg) ? ` (${pkg})` : ""}` : "unknown";
  const w = Math.round(screen.width * scale);
  const h = Math.round(screen.height * scale);
  const lines = [`App: ${app} · screen ${w}×${h} (screenshot pixels) · ${elements.length} elements`];
  for (const e of elements) lines.push(formatElement(e, scale));
  if (screen.omitted > 0) lines.push(`…and ${screen.omitted} more. Scroll or take a screenshot to see the rest.`);
  if (elements.length < 3) {
    lines.push("Little to read here: this app may draw its own UI (a game, map, video or web view). Use screenshot to see it.");
  }
  return [...lines, ...notes].join("\n");
}

function text(s: string): CallToolResult {
  return { content: [{ type: "text", text: s }] };
}

function failure(e: unknown): CallToolResult {
  const message =
    e instanceof UserError
      ? e.message
      : `Something went wrong: ${e instanceof Error ? e.message : String(e)}. If it keeps happening, call devices to check the connection.`;
  return { content: [{ type: "text", text: message }], isError: true };
}
