#!/usr/bin/env node
// End-to-end check of every tool through a real MCP client over stdio, on a device.
// Run it on an EMULATOR: it presses Home, opens Settings, types into Settings' search, and
// long-presses an icon on the home screen. It never sends, buys or deletes anything.
//
//   npm run build && ANDROID_SERIAL=emulator-5554 node scripts/smoke.mjs [out-dir]
//
// Prints PASS or FAIL per step with its time; screenshots go to out-dir (default ./smoke-out).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const serial = process.env.ANDROID_SERIAL;
if (!serial) {
  console.error("Set ANDROID_SERIAL to the emulator's serial (see `adb devices`). This script won't guess.");
  process.exit(2);
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(process.argv[2] ?? "smoke-out");
mkdirSync(out, { recursive: true });

const client = new Client({ name: "mode-mcp-smoke", version: "0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, "dist", "index.js")], env: { ...process.env } }));

let failed = 0;
const textOf = (r) => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
async function call(name, args = {}) {
  return client.callTool({ name, arguments: { device: serial, ...args } });
}
async function step(title, fn) {
  const t = Date.now();
  try {
    const note = await fn();
    console.log(`PASS ${title} (${Date.now() - t} ms)${note ? `: ${note}` : ""}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${title} (${Date.now() - t} ms): ${e.message}`);
  }
}
function check(ok, message) {
  if (!ok) throw new Error(message);
}
async function ok(name, args) {
  const r = await call(name, args);
  check(!r.isError, `${name} failed: ${textOf(r)}`);
  return r;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The focused field's text, from screen. */
async function fieldText() {
  const s = textOf(await ok("screen"));
  return s.split("\n").find((l) => / field /.test(l) && l.includes("(focused"));
}

await step("lists thirteen tools", async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  check(tools.length === 13, `got ${names.join(", ")}`);
  return names.join(", ");
});

await step("devices shows the emulator as ready", async () => {
  const t = textOf(await client.callTool({ name: "devices", arguments: {} }));
  check(t.includes(serial) && t.includes("ready"), t);
  return t.split("\n").find((l) => l.includes(serial));
});

await step("press home", async () => textOf(await ok("press", { key: "home" })));

await step("screenshot is a small PNG", async () => {
  const r = await ok("screenshot");
  const img = r.content.find((c) => c.type === "image");
  check(img?.mimeType === "image/png", "no PNG");
  const bytes = Buffer.from(img.data, "base64");
  writeFileSync(join(out, "home.png"), bytes);
  check(bytes.length < 600_000, `${bytes.length} bytes`);
  return `${textOf(r).split("\n")[0]} ${Math.round(bytes.length / 1024)} KB`;
});

await step("screen reads the home screen", async () => {
  const t = textOf(await ok("screen"));
  check(/\[1\]/.test(t), t);
  return t.split("\n")[0];
});

await step("list_apps names apps from their APKs", async () => {
  const t = textOf(await ok("list_apps"));
  check(/^Settings — com\.android\.settings$/m.test(t), t);
  check(/^Chrome — com\.android\.chrome$/m.test(t), t);
  return t.split("\n")[0];
});

await step("list_apps filter", async () => {
  const t = textOf(await ok("list_apps", { filter: "set" }));
  check(t.includes("com.android.settings"), t);
  return t.replace(/\n/g, " | ");
});

await step("open_app Settings (fresh)", async () => textOf(await ok("open_app", { app: "settings", fresh: true })));

await step("current_app is Settings", async () => {
  const t = textOf(await ok("current_app"));
  check(t.includes("com.android.settings"), t);
  return t;
});

await step("wait_for Network", async () => {
  const t = textOf(await ok("wait_for", { text: "Network", timeout_s: 15 }));
  return t.split("\n")[1];
});

await step("tap by text opens Network & internet", async () => {
  const t = textOf(await ok("tap", { text: "Network & internet" }));
  await ok("wait_for", { text: "Internet", timeout_s: 10 });
  return t;
});

await step("wait_for gone", async () => {
  const t = textOf(await ok("wait_for", { text: "zzzz-not-on-screen", gone: true, timeout_s: 3 }));
  check(/is gone/.test(t), t);
  return t;
});

await step("press back returns to Settings' first page", async () => {
  await ok("press", { key: "back" });
  await ok("wait_for", { text: "Search Settings", timeout_s: 10 });
});

await step("scroll down reveals more of Settings, scroll up goes back", async () => {
  const before = textOf(await ok("screen"));
  await ok("scroll", { direction: "down" });
  await sleep(500);
  const after = textOf(await ok("screen"));
  check(after !== before, "nothing changed");
  const newRows = after.split("\n").filter((l) => !before.includes(l.replace(/^\[\d+\] /, ""))).length;
  await ok("scroll", { direction: "up", distance: 1 });
  await ok("scroll", { direction: "up", distance: 1 });
  return `${newRows} new lines after scrolling down`;
});

await step("screen reads About, whose up-time clock never lets the screen settle", async () => {
  for (let i = 0; i < 6; i++) {
    const t = textOf(await ok("screen"));
    if (/"About (emulated device|phone|device)"/.test(t)) break;
    await ok("scroll", { direction: "down", distance: 0.9 });
  }
  await ok("tap", { text: "About" });
  const t = textOf(await ok("wait_for", { text: "Android version", timeout_s: 10 }));
  await ok("press", { key: "back" });
  await ok("open_app", { app: "Settings", fresh: true });
  return t.split("\n")[1];
});

await step("tap by element number opens search", async () => {
  const t = textOf(await ok("screen"));
  const line = t.split("\n").find((l) => l.includes('"Search Settings"'));
  check(line, t);
  const n = Number(/^\[(\d+)\]/.exec(line)[1]);
  const r = textOf(await ok("tap", { element: n }));
  await ok("wait_for", { text: "Search settings", timeout_s: 10 });
  return r;
});

const ascii = `it's "quoted" $HOME & 100%s; done`;
await step("type ASCII with quotes and shell characters", async () => {
  const r = textOf(await ok("type", { text: ascii }));
  await sleep(500);
  const field = await fieldText();
  check(field?.includes(JSON.stringify(ascii)), `field: ${field}`);
  return r;
});

const unicode = "héllo इंडिया 😀";
await step("type non-ASCII through the clipboard, clearing first", async () => {
  const r = textOf(await ok("type", { text: unicode, clear: true }));
  check(r.includes("clipboard"), r);
  await sleep(500);
  const field = await fieldText();
  check(field?.includes(JSON.stringify(unicode)), `field: ${field}`);
  return r;
});

await step("press delete 3 times", async () => {
  await ok("press", { key: "delete", times: 3 });
  await sleep(300);
  const field = await fieldText();
  // The emoji is two UTF-16 units but one key press removes it whole.
  check(field && !field.includes("😀"), `field: ${field}`);
  return field;
});

await step("type into an element with submit", async () => {
  const t = textOf(await ok("screen"));
  const line = t.split("\n").find((l) => / field /.test(l));
  const n = Number(/^\[(\d+)\]/.exec(line)[1]);
  return textOf(await ok("type", { element: n, text: "wifi", clear: true, submit: true }));
});

await step("screenshot of a typed search", async () => {
  const r = await ok("screenshot");
  writeFileSync(join(out, "search.png"), Buffer.from(r.content.find((c) => c.type === "image").data, "base64"));
});

await step("swipe by direction and by points moves Settings' list", async () => {
  await ok("open_app", { app: "Settings", fresh: true });
  await ok("wait_for", { text: "Network", timeout_s: 10 });
  const before = textOf(await ok("screen"));
  await ok("swipe", { direction: "up", duration_ms: 600 }); // finger up: the list moves up
  await sleep(500);
  const after = textOf(await ok("screen"));
  check(after !== before, "swipe up changed nothing");
  await ok("swipe", { x1: 236, y1: 300, x2: 236, y2: 900, duration_ms: 600 }); // finger down: back toward the top
  await sleep(500);
  const back = textOf(await ok("screen"));
  check(back.includes("Network & internet"), "swipe down didn't go back to the top");
  await ok("press", { key: "home" });
});

await step("long_press an icon shows its menu", async () => {
  await ok("press", { key: "home" });
  await sleep(800);
  const t = textOf(await ok("screen"));
  const line = t.split("\n").find((l) => /"Chrome"|"Photos"|"YouTube"|"Gmail"/.test(l));
  check(line, t);
  const n = Number(/^\[(\d+)\]/.exec(line)[1]);
  await ok("long_press", { element: n });
  const menu = textOf(await ok("wait_for", { text: "App info", timeout_s: 5 }));
  await ok("press", { key: "back" });
  return `${line.split(" @")[0]} -> ${menu.split("\n")[1]}`;
});

await step("notifications and back", async () => {
  await ok("press", { key: "notifications" });
  await sleep(700);
  const t = textOf(await ok("screen"));
  await ok("press", { key: "back" });
  return t.split("\n")[0];
});

await step("open_app by package and by a well-known name", async () => {
  const a = textOf(await ok("open_app", { app: "com.android.chrome" }));
  await ok("press", { key: "home" });
  const b = textOf(await ok("open_app", { app: "Play Store" }));
  await ok("press", { key: "home" });
  return `${a.split("\n")[0]} / ${b.split("\n")[0]}`;
});

await step("errors say what to do", async () => {
  const bad = [
    ["open_app", { app: "Definitely Not An App" }, /No app called/],
    ["tap", { element: 999 }, /no element \[999\]|no element numbers/i],
    ["tap", {}, /exactly one target/],
    ["tap", { x: 99999, y: 5 }, /off the screen/],
    ["tap", { text: "zzzz-not-on-screen" }, /Nothing on the screen matches/],
    ["swipe", { x1: 1 }, /all four/],
    ["wait_for", { text: "zzzz-never", timeout_s: 2 }, /didn't appear within 2 s/],
  ];
  for (const [name, args, pattern] of bad) {
    const r = await call(name, args);
    check(r.isError && pattern.test(textOf(r)), `${name} ${JSON.stringify(args)} -> ${textOf(r)}`);
  }
  const wrong = await client.callTool({ name: "screen", arguments: { device: "no-such-serial" } });
  check(wrong.isError && /No device "no-such-serial"/.test(textOf(wrong)), textOf(wrong));
  return `${bad.length + 1} errors checked`;
});

await ok("press", { key: "home" }).catch(() => {});
await client.close();
console.log(failed ? `\n${failed} step(s) failed` : "\nAll steps passed");
process.exit(failed ? 1 : 0);
